"""Console availability (admin control panel) — PS VIBE.

Owner 2026-11-09: staff asked for a control panel on the Timeline console sheet
to switch a console on/off, admin-only, with a scheduled window (days + hours).

Storage: one row per console in `console_availability`.

    is_enabled    1/0   manual switch (admin)
    weekday_mask  bit0=Mon … bit6=Sun  (127 = every day)
    open_min      minutes from midnight when the console becomes bookable
    close_min     minutes from midnight when it stops being bookable (1440 = EOD)

The EFFECTIVE state is computed at read time:

    enabled = is_enabled AND weekday_bit_set AND open_min <= now < close_min

so no cron is needed — the console simply stops accepting new sessions outside
its window and switches back on by itself.
"""
from fastapi import APIRouter, Depends, HTTPException, Request
from datetime import datetime, timezone, timedelta
import logging

from mysql_db import query as _query, query_one as _query_one, execute as _execute
from helpers import ok
from typing import Optional
from fastapi.security import HTTPAuthorizationCredentials
from auth import get_staff_or_dashboard_user, security
from deps import verify_api_key
from config import API_KEY
from models import GenericResponse

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["Console Availability"])

MMT = timezone(timedelta(hours=6, minutes=30))

DDL = """
CREATE TABLE IF NOT EXISTS console_availability (
  console_id   VARCHAR(16) NOT NULL PRIMARY KEY,
  is_enabled   TINYINT(1)  NOT NULL DEFAULT 1,
  weekday_mask INT         NOT NULL DEFAULT 127,
  open_min     INT         NOT NULL DEFAULT 0,
  close_min    INT         NOT NULL DEFAULT 1440,
  updated_by   VARCHAR(64) NOT NULL DEFAULT '',
  updated_at   TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
"""

BLOCK_DDL = """
CREATE TABLE IF NOT EXISTS console_blocks (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  console_id  VARCHAR(16) NOT NULL,
  start_at    DATETIME NOT NULL,
  end_at      DATETIME NOT NULL,
  reason      VARCHAR(160) NOT NULL DEFAULT '',
  created_by  VARCHAR(64) NOT NULL DEFAULT '',
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_blocks_console (console_id, start_at, end_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
"""

_table_ready = False


def _ensure_table() -> None:
    """Creates both tables: the weekly window and the period blocks."""
    global _table_ready
    if _table_ready:
        return
    _execute(DDL)
    _execute(BLOCK_DDL)
    _table_ready = True


def _naive_now() -> datetime:
    return datetime.now(MMT).replace(tzinfo=None)


def active_block(console_id: str):
    """The block covering *now* for this console, or None."""
    cid = str(console_id or "").strip()
    if not cid:
        return None
    try:
        now = _naive_now()
        return _query_one(
            "SELECT * FROM console_blocks WHERE console_id=%s AND start_at<=%s AND end_at>%s "
            "ORDER BY start_at LIMIT 1", (cid, now, now))
    except Exception as e:  # noqa: BLE001
        logger.warning("active_block(%s) failed: %s", cid, e)
        return None


def _is_admin(user: dict) -> bool:
    return str((user or {}).get("role") or "").strip().lower() == "admin"


def _now_mmt() -> datetime:
    return datetime.now(MMT)


def _effective(row: dict, now: datetime, blocked: bool = False) -> dict:
    mask = int(row.get("weekday_mask") or 0)
    minute = now.hour * 60 + now.minute
    weekday_bit = 1 << now.weekday()          # Mon=0 … Sun=6
    day_ok = bool(mask & weekday_bit)
    time_ok = int(row.get("open_min") or 0) <= minute < int(row.get("close_min") or 1440)
    manual = bool(row.get("is_enabled"))
    return {
        "enabled": manual and day_ok and time_ok and not blocked,
        "blocked": blocked,
        "manual_enabled": manual,
        "day_ok": day_ok,
        "time_ok": time_ok,
    }


def _rows() -> list:
    _ensure_table()
    rows = _query("SELECT * FROM console_availability ORDER BY console_id") or []
    consoles = _query(
        "SELECT console_id FROM console_status ORDER BY console_id") or []
    by_id = {str(r["console_id"]): r for r in rows}
    now = _now_mmt()
    out = []
    for c in consoles:
        cid = str(c["console_id"])
        row = by_id.get(cid) or {
            "console_id": cid, "is_enabled": 1, "weekday_mask": 127,
            "open_min": 0, "close_min": 1440, "updated_by": "", "updated_at": None,
        }
        eff = _effective(row, now, blocked=bool(active_block(cid)))
        out.append({
            "console_id": cid,
            "is_enabled": int(row.get("is_enabled") or 0),
            "weekday_mask": int(row.get("weekday_mask") or 0),
            "open_min": int(row.get("open_min") or 0),
            "close_min": int(row.get("close_min") or 1440),
            "updated_by": row.get("updated_by") or "",
            "updated_at": str(row.get("updated_at") or ""),
            **eff,
        })
    return out


def is_available(console_id: str) -> tuple:
    """(ok, reason) — True when the console may take a new session right now.

    Used by POST /api/sessions/start (owner 2026-11-09). A console with no row
    is treated as available (defaults). Never raises.
    """
    cid = str(console_id or "").strip()
    if not cid:
        return True, ""
    try:
        _ensure_table()
        blk = active_block(cid)
        if blk and blk.get("end_at"):
            return False, "Console %s is blocked until %s" % (
                cid, blk["end_at"].strftime("%d/%m %H:%M"))
        row = _query_one(
            "SELECT * FROM console_availability WHERE console_id=%s", (cid,))
        if not row:
            return True, ""
        eff = _effective(dict(row), _now_mmt())
        if eff["enabled"]:
            return True, ""
        if not eff["manual_enabled"]:
            return False, "Console %s is switched OFF by admin" % cid
        if not eff["day_ok"]:
            return False, "Console %s is not available today" % cid
        return False, "Console %s is outside its scheduled hours" % cid
    except Exception as e:  # noqa: BLE001
        logger.warning("is_available(%s) failed: %s", cid, e)
        return True, ""


@router.get("/console-availability", response_model=GenericResponse)
async def api_console_availability(
        request: Request,
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(security)):
    """Readable by staff sessions AND by the bots (X-API-Key).

    The Telegram customer bot filters its console list with this endpoint and
    authenticates with X-API-Key, so both paths must be accepted (2026-11-09).
    """
    _key = (request.headers.get("X-API-Key") or "").strip()
    if not (API_KEY and _key == API_KEY):
        await get_staff_or_dashboard_user(credentials)
    try:
        return ok({"items": _rows(), "now_mmt": _now_mmt().strftime("%Y-%m-%d %H:%M")})
    except Exception as e:  # noqa: BLE001
        logger.error("console-availability read failed: %s", e)
        raise HTTPException(500, "console availability unavailable") from e


@router.put("/console-availability/{console_id}", response_model=GenericResponse)
async def api_console_availability_update(console_id: str, request: Request,
                                          user: dict = Depends(get_staff_or_dashboard_user)):
    """ADMIN ONLY — switch a console on/off and set its weekly window."""
    if not _is_admin(user):
        raise HTTPException(403, "admin only")
    _ensure_table()
    body = await request.json()
    cid = console_id.strip()
    if not cid:
        raise HTTPException(400, "console_id required")

    fields = {}
    if "is_enabled" in body:
        fields["is_enabled"] = 1 if body.get("is_enabled") else 0
    if "weekday_mask" in body:
        try:
            mask = int(body.get("weekday_mask"))
        except (TypeError, ValueError):
            raise HTTPException(400, "weekday_mask must be an int")
        fields["weekday_mask"] = max(0, min(127, mask))
    for key, upper in (("open_min", 1439), ("close_min", 1440)):
        if key in body:
            try:
                v = int(body.get(key))
            except (TypeError, ValueError):
                raise HTTPException(400, "%s must be an int" % key)
            fields[key] = max(0, min(upper, v))
    if "open_min" in fields and "close_min" in fields and fields["open_min"] >= fields["close_min"]:
        raise HTTPException(400, "open_min must be < close_min")
    if not fields:
        raise HTTPException(400, "nothing to update")

    fields["updated_by"] = str(user.get("username") or user.get("name") or "")[:64]
    cols = ", ".join(fields.keys())
    placeholders = ", ".join(["%s"] * len(fields))
    updates = ", ".join("%s=%%s" % k for k in fields.keys())
    params = list(fields.values()) + [cid]
    _execute(
        "INSERT INTO console_availability (console_id, %s) VALUES (%%s, %s) "
        "ON DUPLICATE KEY UPDATE %s" % (cols, placeholders, updates),
        [cid] + list(fields.values()) + list(fields.values()),
    )
    row = next((r for r in _rows() if r["console_id"] == cid), None)
    return ok({"console": row})


# ── Period blocks (owner 2026-11-09): date:time → date:time ──────────────────

def _parse_dt(value):
    if not value:
        return None
    s = str(value).strip().replace("T", " ")[:19]
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    return None


@router.get("/console-blocks", response_model=GenericResponse)
async def api_console_blocks(console_id: str = "",
                             user: dict = Depends(get_staff_or_dashboard_user)):
    """Readable by staff — the app lists upcoming/active blocks."""
    _ensure_table()
    if console_id:
        rows = _query("SELECT * FROM console_blocks WHERE console_id=%s "
                      "ORDER BY start_at DESC LIMIT 50", (console_id,)) or []
    else:
        rows = _query("SELECT * FROM console_blocks ORDER BY start_at DESC LIMIT 100") or []
    now = _naive_now()
    items = []
    for r in rows:
        d = dict(r)
        start, end = d.get("start_at"), d.get("end_at")
        d["start_at"] = start.strftime("%Y-%m-%d %H:%M") if start else ""
        d["end_at"] = end.strftime("%Y-%m-%d %H:%M") if end else ""
        d["active"] = bool(start and end and start <= now < end)
        items.append(d)
    return ok({"items": items})


@router.get("/console-blocks/for-date", response_model=GenericResponse)
async def api_console_blocks_for_date(date: str = "", auth=Depends(verify_api_key)):
    """API-key readable block list for one date - used by the customer bot.

    2026-11-21 (Osmo): an "Any console" booking must skip period-blocked consoles.
    """
    _ensure_table()
    try:
        if date:
            rows = _query(
                "SELECT console_id, start_at, end_at, reason FROM console_blocks "
                "WHERE DATE(start_at) <= %s AND DATE(end_at) >= %s ORDER BY start_at",
                (date, date)) or []
        else:
            rows = _query(
                "SELECT console_id, start_at, end_at, reason FROM console_blocks "
                "WHERE end_at >= NOW() - INTERVAL 1 DAY ORDER BY start_at LIMIT 200") or []
    except Exception as e:
        logger.warning("console-blocks/for-date failed: %s", e)
        rows = []
    items = []
    for r in rows:
        d = dict(r)
        d["console_id"] = str(d.get("console_id") or "").strip()
        d["start_at"] = d["start_at"].strftime("%Y-%m-%d %H:%M") if d.get("start_at") else ""
        d["end_at"] = d["end_at"].strftime("%Y-%m-%d %H:%M") if d.get("end_at") else ""
        items.append(d)
    return ok({"items": items, "date": date})


@router.post("/console-blocks", response_model=GenericResponse)
async def api_console_block_create(request: Request,
                                   user: dict = Depends(get_staff_or_dashboard_user)):
    """ADMIN ONLY — close a console for a period (date:time → date:time)."""
    if not _is_admin(user):
        raise HTTPException(403, "admin only")
    _ensure_table()
    body = await request.json()
    cid = str(body.get("console_id") or "").strip()
    start = _parse_dt(body.get("start_at"))
    end = _parse_dt(body.get("end_at"))
    if not cid or not start or not end:
        raise HTTPException(400, "console_id, start_at and end_at are required")
    if end <= start:
        raise HTTPException(400, "end_at must be after start_at")
    cur = _execute(
        "INSERT INTO console_blocks (console_id, start_at, end_at, reason, created_by) "
        "VALUES (%s, %s, %s, %s, %s)",
        (cid, start, end, str(body.get("reason") or "")[:160],
         str(user.get("username") or user.get("name") or "")[:64]))
    return ok({"id": getattr(cur, "lastrowid", None),
               "console_id": cid,
               "start_at": start.strftime("%Y-%m-%d %H:%M"),
               "end_at": end.strftime("%Y-%m-%d %H:%M")})


@router.delete("/console-blocks/{block_id}", response_model=GenericResponse)
async def api_console_block_delete(block_id: int,
                                   user: dict = Depends(get_staff_or_dashboard_user)):
    """ADMIN ONLY — remove a period block."""
    if not _is_admin(user):
        raise HTTPException(403, "admin only")
    _ensure_table()
    _execute("DELETE FROM console_blocks WHERE id=%s", (block_id,))
    return ok({"deleted": block_id})
