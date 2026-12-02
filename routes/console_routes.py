"""PS VIBE API — Console & Settings Routes."""
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
import mysql.connector as _mc
from mysql_db import query as _mysql_query, query_one as _mysql_query_one, execute as _mysql_exec
from helpers import _mysql_get_setting, ok, error_response, insert_cash_movement_if_absent
from field_utils import normalize_list
from deps import verify_api_key
from models import GenericResponse
import staff_audit
from session_timer import schedule_session_timer, _active_timers
from booking_reminder import add_booking_reminder
import json
from console_status import sync_console_status as _sync_console_status
import logging, os, json
from datetime import datetime, timezone, timedelta
import asyncio

# ── Session Reminder Bridge (API → Bot) ─────────────────────────────────────
_BOT_REMINDER_FILE = "/opt/psvibe/sales-bot/data/session_reminders.json"

def _persist_session_for_bot(console_id: str, member_id: str, duration_mins: int,
                               start_dt, chat_id: int = 0, message_thread_id: int = 0):
    """Write session info to the bot's session_reminders.json so the bot can
    pick up API-started sessions and spawn _remind_loop tasks."""
    if not duration_mins or duration_mins <= 0 or not console_id:
        return
    try:
        # Use bot's target chat as default (STAFF_NOTIFY_CHAT)
        if not chat_id:
            # Try to read from env — fall back to 0 (bot will use default)
            chat_id = 0
        end_dt = start_dt + timedelta(minutes=duration_mins) if start_dt else datetime.now(timezone(timedelta(hours=6, minutes=30))) + timedelta(minutes=duration_mins)
        end_t = end_dt.strftime("%H:%M")
        end_dt_iso = end_dt.isoformat()
        key = f"{console_id}|{abs(chat_id)}"
        
        store = {}
        if os.path.isfile(_BOT_REMINDER_FILE):
            try:
                with open(_BOT_REMINDER_FILE, "r") as f:
                    store = json.load(f)
                if not isinstance(store, dict):
                    store = {}
            except (json.JSONDecodeError, OSError):
                store = {}
        
        store[key] = {
            "cid": console_id,
            "chat_id": chat_id,
            "member_id": member_id or "Guest",
            "planned_mins": duration_mins,
            "end_t": end_t,
            "end_dt_iso": end_dt_iso,
            "message_thread_id": message_thread_id,
            "total_plan_mins": duration_mins,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        
        tmp = _BOT_REMINDER_FILE + ".tmp"
        with open(tmp, "w") as f:
            json.dump(store, f, indent=2)
        os.replace(tmp, _BOT_REMINDER_FILE)
        logger.info(f"session_reminder_bridge: wrote {key} (dur={duration_mins}min)")
    except Exception as e:
        logger.warning(f"session_reminder_bridge: write failed for {console_id}: {e}")


def now_mmt():
    """Return current datetime in MMT (UTC+6:30)"""
    from datetime import datetime, timezone, timedelta
    return datetime.now(timezone(timedelta(hours=6, minutes=30)))
logger = logging.getLogger(__name__)


def _log_bk_event(booking_id, event_type, field, old_value, new_value, actor, source="api", note=None):
    """Structured booking audit trail (2026-10-20) — mirrors booking_routes._log_booking_event."""
    try:
        _mysql_exec(
            "INSERT INTO booking_events (booking_id, event_type, field, old_value, new_value, actor, source, note) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            (int(booking_id), str(event_type)[:40], (str(field)[:48] if field else None),
             (str(old_value)[:160] if old_value is not None else None),
             (str(new_value)[:160] if new_value is not None else None),
             (str(actor)[:80] if actor else None), str(source)[:24], (str(note)[:2000] if note else None))
        )
    except Exception as _e:
        logger.warning("booking_event log failed BK#%s: %s", booking_id, _e)

router = APIRouter(prefix="/api", tags=['Consoles'])

# ═══════════════════════════════════════
@router.get("/fetch_console_status", response_model=GenericResponse, tags=["Consoles"], summary="Fetch console statuses [MySQL]")
async def api_fetch_console_status(auth=Depends(verify_api_key)) -> JSONResponse:
    """Fetch live console statuses from MySQL console_status table."""
    try:
        rows = _mysql_query(
            "SELECT cs.console_id, cs.status, cs.console_type, cs.current_game, cs.current_member, DATE_FORMAT(cs.start_time, '%%H:%%i') as start_time, DATE_FORMAT(cs.start_time, '%%Y-%%m-%%d %%H:%%i:%%s') as start_time_dt, cb.id as booking_id, cb.session_id, cb.staff_name, cb.customer_name, cobk.member_id as booking_member_id, COALESCE(cb.actual_duration_mins, cobk.planned_duration_mins) as duration_mins, cobk.planned_duration_mins as planned_duration_mins FROM console_status cs LEFT JOIN (    SELECT cbsn1.booking_id as id, cbsn1.id AS session_id, cbsn1.console_id, cbsn1.staff_name, cbsn1.customer_name, cbsn1.actual_duration_mins, cbsn1.extra_ctrls     FROM console_sessions cbsn1     INNER JOIN (        SELECT console_id, MAX(id) as max_id         FROM console_sessions WHERE status = 'active' GROUP BY console_id    ) cbsn2 ON cbsn1.id = cbsn2.max_id) cb ON REPLACE(cb.console_id, ' ', '') LIKE CONCAT(REPLACE(cs.console_id, ' ', ''), '%%') LEFT JOIN console_bookings cobk ON cobk.id=cb.id ORDER BY cs.console_id")
        # Add id alias for backward compat — bot code uses c["id"] everywhere
        for r in rows:
            if "id" not in r:
                r["id"] = r.get("console_id", "")
        # Plan end time + elapsed minutes for Active consoles (computed from start_time_dt + duration_mins)
        _now_mmt = now_mmt()
        for r in rows:
            # 2026-12-02 (Osmo): show Played time for any occupied console, not just
            # Active ones. A paused/maintenance console keeps its session running,
            # and hiding the elapsed time made the card look like nothing was billed.
            if r.get("status") == "Free" or not r.get("start_time_dt"):
                continue
            try:
                _st = r.get("start_time_dt")
                if _st:
                    _st_dt = datetime.strptime(str(_st), "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone(timedelta(hours=6, minutes=30)))
                    _dur = int(r.get("duration_mins") or 0)
                    # 2026-11-30 (Osmo): a no-timer session has NO planned end.
                    # Emitting start+0 made plan_end == start, so the app showed
                    # "1:22 PM-1:22 PM" instead of an open end (∞).
                    if _dur > 0:
                        _end = _st_dt + timedelta(minutes=_dur)
                        r["plan_end"] = _end.strftime("%H:%M")
                        r["plan_end_dt"] = _end.strftime("%Y-%m-%d %H:%M:%S")
                    _el = int((_now_mmt - _st_dt).total_seconds() // 60)
                    r["elapsed_mins"] = max(0, _el)

            except Exception:
                pass
            # 🎮 rented controllers (owner 2026-10-25: show it on the console card)
            # open_qty = controllers still out; ctrl_amount = accrued so far
            # (closed rentals use stored minutes/amount, open ones accrue live).
            try:
                _sid_c = r.get("session_id")
                if _sid_c:
                    _cr = _mysql_query_one(
                        "SELECT COALESCE(SUM(CASE WHEN ended_at IS NULL THEN qty ELSE 0 END),0) AS open_qty, "
                        "COALESCE(SUM(qty * (CASE WHEN ended_at IS NULL "
                        "  THEN TIMESTAMPDIFF(MINUTE, started_at, NOW() + INTERVAL 390 MINUTE) "
                        "  ELSE minutes END) / 60.0 * rate),0) AS amt "
                        "FROM session_controller_rentals WHERE session_id=%s", (_sid_c,)) or {}
                    r["ctrl_qty"] = int(_cr.get("open_qty") or 0)
                    r["ctrl_amount"] = round(float(_cr.get("amt") or 0))
            except Exception:
                pass
        # Display-only Reserved: show Free consoles as "Reserved" if a confirmed
        # booking starts within 120 minutes. Does NOT change console_status table —
        # consoles remain Free for walk-ins. This is display-only indication.
        # Also attach upcoming booking info to Active consoles for dual-status display.
        try:
            _now_ref = now_mmt()
            _window_end = _now_ref + timedelta(minutes=30)
            upcoming = _mysql_query(
                "SELECT cb.console_id, cb.planned_start AS start_time, cb.staff_name, cb.customer_name, cb.planned_duration_mins AS duration_mins FROM console_bookings cb "
                "WHERE cb.status IN ('confirmed', 'pending_check_in') "
                "AND cb.planned_start <= %s AND cb.planned_end > %s "
                "AND cb.id = (SELECT MAX(cb2.id) FROM console_bookings cb2 WHERE cb2.console_id = cb.console_id AND cb2.status IN ('confirmed', 'pending_check_in') AND cb2.planned_start <= %s AND cb2.planned_end > %s)",
                (_window_end, _now_ref, _window_end, _now_ref)
            )
            reserved_ids = {r["console_id"].strip() for r in upcoming}
            reserved_info = {}
            for u in upcoming:
                cid = u["console_id"].strip()
                st = u.get("start_time")
                reserved_info[cid] = {
                    "reserved_for": u.get("customer_name") or u.get("staff_name") or "",
                    "reserved_at": st.strftime("%I:%M %p") if st else "",
                    "reserved_duration": u.get("duration_mins") if u.get("duration_mins") else 0,
                }
        except Exception:
            reserved_ids = set()
            reserved_info = {}
        for r in rows:
            cid = r["console_id"].strip()
            if r.get("status") == "Free" and cid in reserved_ids:
                r["status"] = "Reserved"
            elif r.get("status") == "Reserved" and cid not in reserved_ids:
                r["status"] = "Free"
            # For Active consoles: attach upcoming reservation info for dual display
            if r.get("status") == "Active" and cid in reserved_info:
                r.update(reserved_info[cid])
        return ok({"consoles": normalize_list(rows)})
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ═══════════════════════════════════════
#  extend_booking_duration
# ═══════════════════════════════════════

# ═══════════════════════════════════════
@router.get("/fetch_base_rate", response_model=GenericResponse, tags=["Settings"], summary="Fetch hourly base rate [MySQL]")
async def api_fetch_base_rate(auth=Depends(verify_api_key)):
    """Fetch hourly base rate from MySQL settings_config."""
    try:
        return ok(_mysql_get_setting("base_rate", 0))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ═══════════════════════════════════════
#  fetch_console_multiplier
# ═══════════════════════════════════════
@router.get("/fetch_console_multiplier/{console_id}", response_model=GenericResponse, tags=["Settings"], summary="Fetch console multiplier [MySQL]")
async def api_fetch_console_multiplier(console_id: str, auth=Depends(verify_api_key)):
    """Fetch multiplier for a console from MySQL settings JSON blob."""
    try:
        mults = _mysql_get_setting("console_multipliers", None)
        if isinstance(mults, dict):
            cid = console_id.replace(" ", "").upper()
            norm = {k.replace(" ", "").upper(): v for k, v in mults.items()}
            if cid in norm:
                return ok(float(norm[cid]))
        return ok(1.0)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ═══════════════════════════════════════
#  fetch_new_member_defaults
# ═══════════════════════════════════════
@router.get("/fetch_new_member_defaults", response_model=GenericResponse, tags=["Settings"], summary="Fetch new member defaults [MySQL]")
async def api_fetch_new_member_defaults(auth=Depends(verify_api_key)):
    """Fetch default card price and base mins from MySQL settings."""
    try:
        return ok({
            "card_price": int(_mysql_get_setting("new_member_card_price", "90000")),
            "base_mins": int(_mysql_get_setting("new_member_base_mins", "600")),
        })
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ═══════════════════════════════════════
#  fetch_rank_thresholds
# ═══════════════════════════════════════
@router.get("/fetch_rank_thresholds", response_model=GenericResponse, tags=["Settings"], summary="Fetch rank thresholds [MySQL]")
async def api_fetch_rank_thresholds(auth=Depends(verify_api_key)):
    """Fetch Master and Immortal thresholds from MySQL settings."""
    try:
        return ok({
            "master_threshold": int(_mysql_get_setting("master_threshold", "300000")),
            "immortal_threshold": int(_mysql_get_setting("immortal_threshold", "1000000")),
        })
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ═══════════════════════════════════════
#  fetch_bonus_table
# ═══════════════════════════════════════
@router.get("/fetch_bonus_table", response_model=GenericResponse, tags=["Settings"], summary="Fetch bonus table [MySQL]")
async def api_fetch_bonus_table(auth=Depends(verify_api_key)):
    """Fetch bonus table from MySQL settings (list-of-dicts format)."""
    try:
        val = _mysql_get_setting("bonus_table", [])
        if not isinstance(val, list):
            return ok([])
        result = []
        for row in val:
            if isinstance(row, list) and len(row) >= 4:
                result.append({
                    "threshold": int(row[0] or 0),
                    "warrior_bonus": int(row[1] or 0),
                    "master_bonus": int(row[2] or 0),
                    "immortal_bonus": int(row[3] or 0),
                })
            elif isinstance(row, dict):
                result.append(row)
        return ok(result)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ═══════════════════════════════════════
#  fetch_rank_table_display
# ═══════════════════════════════════════
@router.get("/fetch_rank_table_display", response_model=GenericResponse, tags=["Settings"], summary="Fetch rank display table [MySQL]")
async def api_fetch_rank_table_display(auth=Depends(verify_api_key)):
    """Fetch formatted rank bonus table string from MySQL bonus_table setting."""
    try:
        val = _mysql_get_setting("bonus_table", [])
        if not isinstance(val, list) or not val:
            return ok("_(data not available)_")
        lines = [
            "%-14s %9s %9s %10s" % ("Amount (Ks)", "Warrior", "Master", "Immortal"),
            "-" * 48,
        ]
        for row in val:
            if isinstance(row, list) and len(row) >= 4:
                amt = int(row[0] or 0)
                if amt == 0:
                    continue
                lines.append("%14s  %8s  %8s  %9s" % (f"{amt:,}", f"{int(row[1] or 0):,}", f"{int(row[2] or 0):,}", f"{int(row[3] or 0):,}"))
            elif isinstance(row, dict):
                amt = int(row.get("threshold", 0))
                if amt == 0:
                    continue
                lines.append("%14s  %8s  %8s  %9s" % (f"{amt:,}", f"{row.get('warrior_bonus',0):,}", f"{row.get('master_bonus',0):,}", f"{row.get('immortal_bonus',0):,}"))
        return ok("\n".join(lines))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ═══════════════════════════════════════
#  fetch_alltime_effective_rate
# ═══════════════════════════════════════



# ═══════════════════════════════════════



@router.post("/consoles/start-session", response_model=GenericResponse, tags=["Consoles"], summary="Start session, auto-checkin confirmed booking [MySQL]")
async def api_start_console_session(req: dict, auth=Depends(verify_api_key)):
    """Start a session on a console. If there is a Confirmed booking, auto-checkin and link it."""
    try:
        console_id = (req.get('console_id') or '').strip()
        member_id = req.get('member_id') or req.get('memberId') or 'Guest'
        game_name = req.get('game_name') or req.get('gameName') or ''
        duration_mins = req.get('duration_mins') if req.get('duration_mins') is not None else (req.get('durationMins') if req.get('durationMins') is not None else 60)
        # 🎮 Extra controllers (owner 2026-10-25): count of controllers BEYOND the
        # 2 included ones. Stored on the session so staff can see it while playing.
        _extra_ctrls = int(req.get('extra_ctrls') or req.get('extraCtrls') or 0)
        _extra_ctrls = max(0, min(6, _extra_ctrls))
        if duration_mins < 1 or duration_mins > 1440:
            return error_response(message="durationMins must be between 1 and 1440")
        if not console_id:
            return error_response(message='console_id required')

        # HI-2: Only auto-checkin if booking time is within ±30 minutes
        today = now_mmt().strftime('%Y-%m-%d')
        _now_mmt = now_mmt()
        _bk_cols = ("SELECT id, member_id, game_name, planned_duration_mins AS duration_mins, "
                    "telegram_chat_id, staff_name, customer_name, phone FROM console_bookings ")
        # Owner 2026-11-08: the caller may name the booking it is starting. A
        # checked-in guest whose slot is outside the ±30 min window previously fell
        # through to a walk-in session, so the booking never linked and its deposit
        # could not redeem at sale time.
        _req_bid = req.get('booking_id') or req.get('bookingId') or req.get('linked_booking_id')
        bk = None
        if _req_bid not in (None, "", 0, "0"):
            try:
                bk = _mysql_query_one(
                    _bk_cols + "WHERE id=%s AND status IN ('confirmed','checked_in') AND console_id=%s",
                    (int(_req_bid), console_id))
            except Exception:
                bk = None
            if not bk:
                logger.warning("start-session: booking %s not linkable (status or console mismatch)", _req_bid)
        if not bk:
            bk = _mysql_query_one(
                _bk_cols +
                "WHERE console_id=%s AND status IN ('confirmed','checked_in') AND DATE(booking_date)=%s "
                "AND planned_start <= DATE_ADD(%s, INTERVAL 30 MINUTE) "
                "AND planned_end >= %s "
                "ORDER BY created_at DESC LIMIT 1",
                (console_id, today, _now_mmt, _now_mmt)
            )
        if not bk:
            # Fallback: any booking already CHECKED IN on this console today links,
            # even when its planned slot has passed.
            bk = _mysql_query_one(
                _bk_cols +
                "WHERE console_id=%s AND status='checked_in' AND DATE(booking_date)=%s "
                "ORDER BY planned_start DESC LIMIT 1",
                (console_id, today)
            )
            if bk:
                logger.info("start-session: linked checked-in booking %s outside the time window", bk.get("id"))

        # CI-3: Wrap conflict check + console_status update in transaction with row locking
        _now_ref = now_mmt()
        # No Timer (duration=0): hold console with 6hr window to prevent overbooking
        _hold_window = 360 if duration_mins == 0 else duration_mins
        booking_id = None
        _start_conn = _mc.connect(host=os.environ.get("MYSQL_HOST","localhost"),user=os.environ.get("MYSQL_USER","root"),password=os.environ.get("MYSQL_PASSWORD",""),database=os.environ.get("MYSQL_DATABASE","psvibe"),port=int(os.environ.get("MYSQL_PORT","3306")),charset="utf8mb4")
        _start_conn.start_transaction()
        _start_cur = _start_conn.cursor(dictionary=True)
        try:
            # C1: Lock console_status row — prevent double-start race
            _start_cur.execute(
                "SELECT status FROM console_status WHERE console_id=%s FOR UPDATE",
                (console_id,)
            )
            _cs_locked = _start_cur.fetchone()
            if _cs_locked and _cs_locked['status'] == 'Active':
                _start_conn.rollback()
                _start_conn.close()
                return error_response(message=f"Console {console_id} is already Active")

            # C2: Overlap check — only block if overlap > 30 min (grace period)
            if bk:
                _start_cur.execute(
                    "SELECT id, status FROM console_bookings WHERE console_id=%s"
                    " AND id != %s"
                    " AND (status IN ('confirmed','pending_check_in','checked_in','Active') OR (status = 'pending' AND (deposit_status = 'paid' OR (member_id IS NOT NULL AND member_id != '') OR created_at >= DATE_SUB(DATE_ADD(NOW(), INTERVAL 390 MINUTE), INTERVAL 15 MINUTE))))"
                    " AND planned_start < DATE_SUB(DATE_ADD(%s, INTERVAL %s MINUTE), INTERVAL 30 MINUTE)"
                    " AND planned_end > DATE_ADD(%s, INTERVAL 30 MINUTE)"
                    " LIMIT 1 FOR UPDATE",
                    (console_id, bk["id"], _now_ref, _hold_window, _now_ref)
                )
            else:
                _start_cur.execute(
                    "SELECT id, status FROM console_bookings WHERE console_id=%s"
                    " AND (status IN ('confirmed','pending_check_in','checked_in','Active') OR (status = 'pending' AND (deposit_status = 'paid' OR (member_id IS NOT NULL AND member_id != '') OR created_at >= DATE_SUB(DATE_ADD(NOW(), INTERVAL 390 MINUTE), INTERVAL 15 MINUTE))))"
                    " AND planned_start < DATE_SUB(DATE_ADD(%s, INTERVAL %s MINUTE), INTERVAL 30 MINUTE)"
                    " AND planned_end > DATE_ADD(%s, INTERVAL 30 MINUTE)"
                    " LIMIT 1 FOR UPDATE",
                    (console_id, _now_ref, _hold_window, _now_ref)
                )
            _overlap = _start_cur.fetchone()
            if _overlap:
                _start_conn.rollback()
                _start_conn.close()
                return JSONResponse(content={
                    "success": False,
                    "error": f"\u23f0 Console {console_id} has a {_overlap['status']} booking (BK#{_overlap['id']}) at this time slot",
                    "conflict_id": _overlap["id"]
                }, status_code=409)
            if bk:
                # Use booking data (autofill)
                if bk['member_id']:
                    member_id = bk['member_id']
                else:
                    # Try to resolve member_id from booking's phone
                    bk_phone = bk.get("phone", "")
                    if bk_phone:
                        _start_cur.execute("SELECT member_id FROM member_wallets WHERE phone=%s AND member_id IS NOT NULL AND member_id != ''", (bk_phone,))
                        _pm = _start_cur.fetchone()
                        if _pm:
                            member_id = _pm["member_id"]
                game_name = bk['game_name'] or game_name
                # 🐛 Fix: Respect staff's chosen duration. If staff picked a different
                # duration than the booking (e.g., booking=60min but launch=180min),
                # use the staff's choice and update the booking.
                _bk_dur = bk['duration_mins'] or 0
                if duration_mins and abs(duration_mins - _bk_dur) > 5:
                    # Staff chose a different duration — use theirs
                    pass  # keep duration_mins from request
                else:
                    duration_mins = _bk_dur if _bk_dur > 0 else duration_mins
                booking_id = bk['id']
                _dur_end2 = 360 if duration_mins == 0 else duration_mins
                # If staff_name provided, use it (overrides customer name from booking's staff_name)
                if req.get("staff_name", "") or req.get("staff", ""):
                    _start_staff = req.get("staff_name", "") or req.get("staff", "")
                    _start_cur.execute("UPDATE console_sessions SET status='active', actual_duration_mins=%s, actual_start=%s, actual_end=DATE_ADD(%s, INTERVAL %s MINUTE), staff_name=%s, customer_name=COALESCE(NULLIF(customer_name,''), staff_name), extra_ctrls=%s WHERE booking_id=%s AND status='checked_in'", (duration_mins, _now_ref, _now_ref, _dur_end2, _start_staff, _extra_ctrls, booking_id))
                else:
                    _start_cur.execute("UPDATE console_sessions SET status='active', actual_duration_mins=%s, actual_start=%s, actual_end=DATE_ADD(%s, INTERVAL %s MINUTE), customer_name=COALESCE(NULLIF(customer_name,''), staff_name), extra_ctrls=%s WHERE booking_id=%s AND status='checked_in'", (duration_mins, _now_ref, _now_ref, _dur_end2, _extra_ctrls, booking_id))
                logger.info(f"Auto-checkin booking #{booking_id} for console {console_id}")
                if duration_mins and duration_mins > 0:
                    try: schedule_session_timer(booking_id, console_id, member_id, _now_ref, duration_mins)
                    except Exception: pass
                    try: _persist_session_for_bot(console_id, member_id, duration_mins, _now_ref)
                    except Exception: pass
            else:
                _dur_end5 = 360 if duration_mins == 0 else duration_mins
                # Walk-in: create booking row in console_bookings
                _start_cur.execute(
                    "INSERT INTO console_bookings (console_id, member_id, status, booking_date, planned_start, planned_duration_mins, planned_end, game_name, staff_name, customer_name, source) VALUES (%s,%s,'active',%s,%s,%s,DATE_ADD(%s, INTERVAL %s MINUTE),%s,%s,%s,'walkin')",
                    (console_id, member_id, today, _now_ref, duration_mins, _now_ref, _dur_end5, game_name, member_id, member_id)
                )
                booking_id = _start_cur.lastrowid
                # Walk-in: create session row in console_sessions
                _start_cur.execute(
                    "INSERT INTO console_sessions (booking_id, console_id, member_id, status, actual_start, actual_duration_mins, actual_end, game_name, staff_name, customer_name, created_at, source, extra_ctrls) VALUES (%s,%s,%s,'active',%s,%s,DATE_ADD(%s, INTERVAL %s MINUTE),%s,%s,%s,NOW(),'walkin',%s)",
                    (booking_id, console_id, member_id, _now_ref, duration_mins, _now_ref, _dur_end5, game_name, member_id, member_id, _extra_ctrls)
                )
                if duration_mins and duration_mins > 0:
                    try: schedule_session_timer(booking_id, console_id, member_id, _now_ref, duration_mins)
                    except Exception: pass
                    try: _persist_session_for_bot(console_id, member_id, duration_mins, _now_ref)
                    except Exception: pass

            _start_cur.execute(
                "UPDATE console_status SET status='Active', current_member=%s, current_game=%s, start_time=%s WHERE console_id=%s",
                (member_id, game_name, _now_ref, console_id)
            )
            _start_conn.commit()

            # Restore deposit if previously forfeited (auto-cancel then reactivate) — 🐛 2026-07-28
            if bk:
                _dep_row = _mysql_query_one(
                    "SELECT deposit_status, deposit_amount, deposit_method FROM console_bookings WHERE id=%s",
                    (booking_id,)
                )
                if _dep_row and _dep_row.get('deposit_status') == 'forfeited' and int(_dep_row.get('deposit_amount', 0) or 0) > 0:
                    _mysql_exec(
                        "UPDATE console_bookings SET deposit_status='verified', cancelled_at=NULL WHERE id=%s AND deposit_status='forfeited' AND deposit_amount > 0",
                        (booking_id,)
                    )
                    # Reverse forfeit cash_movement — insert eject entry
                    _dep_amt = int(_dep_row.get('deposit_amount', 0) or 0)
                    _dep_meth = (_dep_row.get('deposit_method', '') or 'kpay').lower()
                    # 2026-09-28: add MMQR + Cash and never silently fall back to KPay
                    # (an mmqr_cb deposit used to be labelled KPay here too).
                    _meth_label = {"kpay": "KPay", "wavepay": "WavePay", "aya_pay": "AYA Pay",
                                   "cash": "Cash", "mmqr_cb": "MMQR - CB"}.get(_dep_meth) or str(_dep_meth or "KPay")
                    if _dep_amt > 0:
                        insert_cash_movement_if_absent(
                            "eject", _meth_label, _dep_amt,
                            f"Refund forfeit BK#{booking_id}%",
                            f"Refund forfeit BK#{booking_id} (deposit reverse - reactivated) via {_meth_label}", "system", "deposit_refund")
                        logger.info(f"Console start BK#{booking_id}: deposit forfeit {_dep_amt}Ks reversed (eject)")

            # Safety: sync console_status to ensure no drift
            try:
                _sync_console_status(console_id)
            except Exception:
                pass
        except Exception:
            _start_conn.rollback()
            raise
        finally:
            try:
                _start_conn.close()
            except Exception:
                pass  # non-critical: connection close

        return ok({
            "booking_id": booking_id,
            "console_id": console_id,
            "member_id": member_id,
            "status": "Active",
            "linked_booking": True if bk else False,
        })
    except Exception as e:
        logger.exception(f"start-session error: {e}")
        return error_response(message=str(e))


@router.post("/sessions/start", response_model=GenericResponse, tags=["Sessions"], summary="Start a walk-in session (staff only) [MySQL]")
async def api_sessions_start(req: dict, auth=Depends(verify_api_key)):
    """Start a walk-in session on a console. Staff-only endpoint.
    
    Accepts: {console_id, member_id, member_name, duration_mins, booking_date?, linked_booking_id?}
    - If linked_booking_id provided: find checked_in booking, transition to Active with timer
    - console_status check (already Active?)
    - Conflict check (any overlapping Active booking on same console)
    - Create booking row + sync console_status
    - ALL inside a transaction with FOR UPDATE
    """
    try:
        console_id = (req.get("console_id") or "").strip()
        # 🚫 2026-11-09 (owner): a console switched OFF / outside its scheduled
        # window must not accept a NEW session. Booking a console is unaffected —
        # only starting play is blocked. Fails open if the lookup errors.
        try:
            from routes.console_availability_routes import is_available as _avail_ok
            _allowed, _why = _avail_ok(console_id)
            if not _allowed:
                return JSONResponse(content={"success": False, "error": _why}, status_code=409)
        except Exception as _av_e:
            logger.warning("sessions/start availability check skipped: %s", _av_e)
        member_id = req.get("member_id") or req.get("memberId") or "Guest"
        member_name = req.get("member_name") or req.get("memberName") or member_id
        req_staff_name = req.get("staff_name", "") or req.get("staff", "")
        game_name = req.get("game_name") or req.get("gameName") or ""
        duration_mins = req.get("duration_mins")
        if duration_mins is None:
            duration_mins = req.get("durationMins", 60)
        try:
            duration_mins = int(duration_mins)
        except (ValueError, TypeError):
            return JSONResponse(content={"success": False, "error": "duration_mins must be a number"}, status_code=400)
        
        # 🎮 extra controllers beyond the 2 included (owner 2026-10-25)
        _extra_ctrls = int(req.get("extra_ctrls") or req.get("extraCtrls") or 0)
        _extra_ctrls = max(0, min(6, _extra_ctrls))
        MAX_SESSION_MINS = 1440
        if duration_mins < 0 or duration_mins > MAX_SESSION_MINS:
            return JSONResponse(content={"success": False, "error": f"duration_mins must be 0-{MAX_SESSION_MINS} (0=no timer)"}, status_code=400)
        
        if not console_id:
            return JSONResponse(content={"success": False, "error": "console_id required"}, status_code=400)
        
        # Optional: link a checked-in booking to this session
        linked_booking_id = req.get("linked_booking_id")
        linked_booking = None
        if linked_booking_id:
            try:
                linked_booking_id = int(linked_booking_id)
            except (ValueError, TypeError):
                return JSONResponse(content={"success": False, "error": "linked_booking_id must be an integer"}, status_code=400)
            linked_booking = _mysql_query_one(
                "SELECT id, console_id, branch_id, member_id, booking_date, "
                "planned_start AS start_time, planned_end AS end_time, "
                "planned_duration_mins AS duration_mins, "
                "status, staff_name, notes, telegram_chat_id, phone, "
                "game_name, admin_notify_msg_id, created_at, cancelled_at "
                "FROM console_bookings WHERE id=%s "
                "AND EXISTS (SELECT 1 FROM console_sessions WHERE booking_id=%s AND status='checked_in')",
                (linked_booking_id, linked_booking_id)
            )
            if not linked_booking:
                return JSONResponse(content={"success": False, "error": f"Booking #{linked_booking_id} not found or not in checked_in status"}, status_code=400)
            # Autofill from linked booking
            if not member_id or member_id == "Guest":
                member_id = linked_booking.get("member_id", "") or member_id
            if not game_name:
                game_name = linked_booking.get("game_name", "") or game_name
            if duration_mins <= 0:
                _lk_dur = linked_booking.get("duration_mins") or 0
                duration_mins = _lk_dur if _lk_dur > 0 else 0  # keep 0=No Timer if linked booking also has no duration
        
        # Owner 2026-11-08: starting from the console board (no linked_booking_id)
        # must still adopt a booking the guest already checked in — otherwise the
        # session is billed as a walk-in and the deposit never redeems at sale time.
        if not linked_booking:
            _ci = _mysql_query_one(
                "SELECT id, console_id, branch_id, member_id, booking_date, "
                "planned_start AS start_time, planned_end AS end_time, "
                "planned_duration_mins AS duration_mins, status, staff_name, notes, "
                "telegram_chat_id, phone, game_name, admin_notify_msg_id, created_at, cancelled_at "
                "FROM console_bookings WHERE console_id=%s AND status='checked_in' "
                "AND DATE(booking_date)=%s ORDER BY planned_start DESC LIMIT 1",
                (console_id, now_mmt().strftime("%Y-%m-%d")))
            if _ci:
                linked_booking = _ci
                linked_booking_id = _ci.get("id")
                if not member_id or member_id == "Guest":
                    member_id = _ci.get("member_id", "") or member_id
                if not game_name:
                    game_name = _ci.get("game_name", "") or game_name
                if duration_mins <= 0:
                    _d = _ci.get("duration_mins") or 0
                    duration_mins = _d if _d > 0 else duration_mins
                logger.info("sessions/start: auto-linked checked-in booking %s on %s",
                            linked_booking_id, console_id)

        booking_date = req.get("booking_date") or now_mmt().strftime("%Y-%m-%d")
        
        # Check if console already Active
        cs = _mysql_query_one("SELECT status FROM console_status WHERE console_id=%s", (console_id,))
        if cs and cs["status"] == "Active":
            return JSONResponse(content={"success": False, "error": f"Console {console_id} is already Active"}, status_code=409)
        
        _now_ref = now_mmt()
        
        # CI-3: ALL inside transaction with FOR UPDATE
        conn = _mc.connect(host=os.environ.get("MYSQL_HOST","localhost"),user=os.environ.get("MYSQL_USER","root"),password=os.environ.get("MYSQL_PASSWORD",""),database=os.environ.get("MYSQL_DATABASE","psvibe"),port=int(os.environ.get("MYSQL_PORT","3306")),charset="utf8mb4")
        conn.start_transaction()
        cur = conn.cursor(dictionary=True)
        try:
            # FOR UPDATE: lock the console_status row to prevent race conditions
            cur.execute("SELECT status FROM console_status WHERE console_id=%s FOR UPDATE", (console_id,))
            cs_locked = cur.fetchone()
            if cs_locked and cs_locked["status"] == "Active":
                conn.rollback()
                conn.close()
                return JSONResponse(content={"success": False, "error": f"Console {console_id} is already Active"}, status_code=409)
            
            # Conflict check: only block if another Active booking exists AND hasn't ended yet
            cur.execute(
                "SELECT id FROM console_bookings WHERE console_id=%s AND status='Active' AND (planned_end IS NULL OR planned_end > %s) LIMIT 1 FOR UPDATE",
                (console_id, _now_ref)
            )
            active_conflict = cur.fetchone()
            if active_conflict:
                conn.rollback()
                conn.close()
                return JSONResponse(content={"success": False, "error": f"Console {console_id} already has active session (BK#{active_conflict['id']})"}, status_code=409)

            # H2: Check for pending/confirmed/checked_in bookings — block only if overlap > 30 min (grace period)
            # No Timer (duration=0): use 480 min (8 hr max session) as conflict window
            # Exclude linked_booking itself (we're transitioning IT to Active)
            _conflict_dur = duration_mins if duration_mins > 0 else 480
            if linked_booking:
                cur.execute(
                    "SELECT id, status FROM console_bookings WHERE console_id=%s"
                    " AND id != %s"
                    " AND (status IN ('confirmed','pending_check_in','checked_in') OR (status = 'pending' AND (deposit_status = 'paid' OR (member_id IS NOT NULL AND member_id != '') OR created_at >= DATE_SUB(DATE_ADD(NOW(), INTERVAL 390 MINUTE), INTERVAL 15 MINUTE))))"
                    " AND planned_start < DATE_SUB(DATE_ADD(%s, INTERVAL %s MINUTE), INTERVAL 30 MINUTE)"
                    " AND planned_end > DATE_ADD(%s, INTERVAL 30 MINUTE)"
                    " LIMIT 1 FOR UPDATE",
                    (console_id, linked_booking_id, _now_ref, _conflict_dur, _now_ref)
                )
            else:
                cur.execute(
                    "SELECT id, status FROM console_bookings WHERE console_id=%s"
                    " AND (status IN ('confirmed','pending_check_in','checked_in') OR (status = 'pending' AND (deposit_status = 'paid' OR (member_id IS NOT NULL AND member_id != '') OR created_at >= DATE_SUB(DATE_ADD(NOW(), INTERVAL 390 MINUTE), INTERVAL 15 MINUTE))))"
                    " AND planned_start < DATE_SUB(DATE_ADD(%s, INTERVAL %s MINUTE), INTERVAL 30 MINUTE)"
                    " AND planned_end > DATE_ADD(%s, INTERVAL 30 MINUTE)"
                    " LIMIT 1 FOR UPDATE",
                    (console_id, _now_ref, _conflict_dur, _now_ref)
                )
            _warn_bk = cur.fetchone()
            if _warn_bk:
                conn.rollback()
                conn.close()
                return JSONResponse(content={
                    "success": False,
                    "error": f"Cannot start session on {console_id} — {_warn_bk['status']} booking BK#{_warn_bk['id']} exists at this time"
                }, status_code=409)
            
            telegram_chat_id = ""
            if linked_booking:
                # Transition linked booking from checked_in → Active with timer
                telegram_chat_id = linked_booking.get("telegram_chat_id", "") or ""
                _dur_end3 = 360 if duration_mins == 0 else duration_mins
                # Update console_bookings with session info
                cur.execute(
                    "UPDATE console_bookings SET status='Active', planned_start=%s, planned_end=DATE_ADD(%s, INTERVAL %s MINUTE), planned_duration_mins=%s, game_name=COALESCE(NULLIF(%s, ''), game_name), console_id=%s, telegram_chat_id=COALESCE(NULLIF(%s, ''), telegram_chat_id) WHERE id=%s",
                    (_now_ref, _now_ref, _dur_end3, duration_mins, game_name, console_id, telegram_chat_id, linked_booking_id)
                )
                # Update console_sessions to 'active'
                # If staff_name provided, use it (overrides customer name from booking)
                if req_staff_name:
                    cur.execute(
                        "UPDATE console_sessions SET status='active', actual_start=%s, actual_end=DATE_ADD(%s, INTERVAL %s MINUTE), actual_duration_mins=%s, game_name=COALESCE(NULLIF(%s, ''), game_name), staff_name=%s, customer_name=COALESCE(NULLIF(customer_name,''), staff_name), console_id=%s, extra_ctrls=%s WHERE booking_id=%s AND status='checked_in'",
                        (_now_ref, _now_ref, _dur_end3, duration_mins, game_name, req_staff_name, console_id, _extra_ctrls, linked_booking_id)
                    )
                else:
                    cur.execute(
                        "UPDATE console_sessions SET status='active', actual_start=%s, actual_end=DATE_ADD(%s, INTERVAL %s MINUTE), actual_duration_mins=%s, game_name=COALESCE(NULLIF(%s, ''), game_name), customer_name=COALESCE(NULLIF(customer_name,''), staff_name), console_id=%s, extra_ctrls=%s WHERE booking_id=%s AND status='checked_in'",
                        (_now_ref, _now_ref, _dur_end3, duration_mins, game_name, console_id, _extra_ctrls, linked_booking_id)
                    )
                booking_id = linked_booking_id
                if duration_mins and duration_mins > 0:
                    try: schedule_session_timer(booking_id, console_id, member_id, _now_ref, duration_mins)
                    except Exception: pass
                    try: _persist_session_for_bot(console_id, member_id, duration_mins, _now_ref)
                    except Exception: pass
            else:
                # Create booking + session rows for walk-in
                _dur_end4 = 360 if duration_mins == 0 else duration_mins
                cur.execute(
                    "INSERT INTO console_bookings (console_id, member_id, status, booking_date, planned_start, planned_end, planned_duration_mins, game_name, staff_name, customer_name, source) VALUES (%s, %s, 'Active', %s, %s, DATE_ADD(%s, INTERVAL %s MINUTE), %s, %s, %s, %s, 'walkin')",
                    (console_id, member_id, booking_date, _now_ref, _now_ref, _dur_end4, duration_mins, game_name, member_id, member_id)
                )
                booking_id = cur.lastrowid
                # Use req_staff_name if provided (actual staff), else member_name defaults
                _ses_staff = req_staff_name if req_staff_name else member_name
                cur.execute(
                    "INSERT INTO console_sessions (booking_id, console_id, member_id, status, actual_start, actual_end, actual_duration_mins, game_name, staff_name, customer_name, created_at, source, extra_ctrls) VALUES (%s, %s, %s, 'active', %s, DATE_ADD(%s, INTERVAL %s MINUTE), %s, %s, %s, %s, NOW(), 'walkin', %s)",
                    (booking_id, console_id, member_id, _now_ref, _now_ref, _dur_end4, duration_mins, game_name, _ses_staff, member_name, _extra_ctrls)
                )
                if duration_mins and duration_mins > 0:
                    try: schedule_session_timer(booking_id, console_id, member_id, _now_ref, duration_mins)
                    except Exception: pass
                    try: _persist_session_for_bot(console_id, member_id, duration_mins, _now_ref)
                    except Exception: pass
            
            # Sync console_status

            # 🎮 controllers bound at session start → one OPEN ledger event, so the
            # card/voucher count and charge everything from a single source
            # (owner: "session စတုန်းက ၁ ခု bind၊ နောက် ၁ ခု ငှား → ၁ ခုတည်း ပြ").
            if _extra_ctrls and booking_id:
                try:
                    _rate0 = 3000
                    try:
                        _rate0 = int(float(_mysql_get_setting("extra_controller_rate", 3000) or 3000))
                    except Exception:
                        pass
                    _mysql_exec(
                        "INSERT INTO session_controller_rentals "
                        "(session_id, booking_id, console_id, qty, rate, started_at, staff_name) "
                        "SELECT id, booking_id, console_id, %s, %s, %s, %s FROM console_sessions "
                        "WHERE booking_id=%s ORDER BY id DESC LIMIT 1",
                        (_extra_ctrls, _rate0, _now_ref.strftime("%Y-%m-%d %H:%M:%S"),
                         req_staff_name or member_name, booking_id))
                    logger.info("controller bind at start: booking %s +%s", booking_id, _extra_ctrls)
                except Exception as _cbe:
                    logger.warning("controller bind at start failed (booking %s): %s", booking_id, _cbe)
            cur.execute(
                "UPDATE console_status SET status='Active', current_member=%s, current_game=%s, start_time=%s WHERE console_id=%s",
                (member_id, game_name, _now_ref, console_id)
            )
            
            conn.commit()

            # Restore deposit if previously forfeited (auto-cancel then reactivate) — 🐛 2026-07-28
            if linked_booking:
                _dep_row = _mysql_query_one(
                    "SELECT deposit_status, deposit_amount, deposit_method FROM console_bookings WHERE id=%s",
                    (linked_booking_id,)
                )
                if _dep_row and _dep_row.get('deposit_status') == 'forfeited' and int(_dep_row.get('deposit_amount', 0) or 0) > 0:
                    _mysql_exec(
                        "UPDATE console_bookings SET deposit_status='verified', cancelled_at=NULL WHERE id=%s AND deposit_status='forfeited' AND deposit_amount > 0",
                        (linked_booking_id,)
                    )
                    # Reverse forfeit cash_movement — insert eject entry
                    _dep_amt = int(_dep_row.get('deposit_amount', 0) or 0)
                    _dep_meth = (_dep_row.get('deposit_method', '') or 'kpay').lower()
                    # 2026-09-28: add MMQR + Cash and never silently fall back to KPay
                    # (an mmqr_cb deposit used to be labelled KPay here too).
                    _meth_label = {"kpay": "KPay", "wavepay": "WavePay", "aya_pay": "AYA Pay",
                                   "cash": "Cash", "mmqr_cb": "MMQR - CB"}.get(_dep_meth) or str(_dep_meth or "KPay")
                    if _dep_amt > 0:
                        insert_cash_movement_if_absent(
                            "eject", _meth_label, _dep_amt,
                            f"Refund forfeit BK#{linked_booking_id}%",
                            f"Refund forfeit BK#{linked_booking_id} (deposit reverse - reactivated) via {_meth_label}", "system", "deposit_refund")
                        logger.info(f"Session start BK#{linked_booking_id}: deposit forfeit {_dep_amt}Ks reversed (eject)")

            # Safety: sync console_status to ensure no drift
            try:
                _sync_console_status(console_id)
            except Exception:
                pass
        except Exception:
            conn.rollback()
            raise
        finally:
            try:
                conn.close()
            except Exception:
                pass  # non-critical: connection close
        
        return ok({
            "booking_id": booking_id,
            "console_id": console_id,
            "member_id": member_id,
            "member_name": member_name,
            "status": "Active",
            "duration_mins": duration_mins,
            "linked_booking": bool(linked_booking),
            "telegram_chat_id": telegram_chat_id if linked_booking else "",
            "warning": None,  # H2: conflict now blocks instead of warning
        })
    except Exception as e:
        logger.exception(f"sessions/start error: {e}")
        raise HTTPException(status_code=500, detail=str(e))

# ═══════════════════════════════════════
#  MUTATION — move active session to another console
# ═══════════════════════════════════════
# ════════════════════════════════════════════════════════════════════
# 🎮 Controller rentals — per-rental ledger (owner Osmo 2026-10-25)
#   · every rental is its own event: started_at → ended_at
#   · charge = qty × (minutes ÷ 60) × rate   (prorated PER MINUTE)
#   · mid-session rentals: staff rents more while the session runs
#   · controllers can be returned before the session ends → charge stops then
#   · the 2 included controllers are never recorded here (only extras)
# ════════════════════════════════════════════════════════════════════

def _ctrl_aware(dt, ref):
    """MySQL DATETIMEs come back naive (MMT wall clock) while now_mmt() is
    tz-aware — subtracting them raises TypeError (that was the 500 on
    /api/sessions/{id}/controllers). Attach the same tz as `ref`."""
    try:
        if dt is not None and getattr(dt, "tzinfo", None) is None and getattr(ref, "tzinfo", None) is not None:
            return dt.replace(tzinfo=ref.tzinfo)
    except Exception:
        pass
    return dt


def _ctrl_rate():
    try:
        return int(float(_mysql_get_setting("extra_controller_rate", 3000) or 3000))
    except Exception:
        return 3000


def _ctrl_settle_open(session_id, when=None):
    """Close every OPEN rental of a session at `when` (default: now, MMT) and
    return (total_qty, total_minutes, total_amount)."""
    when = when or now_mmt()
    rows = _mysql_query(
        "SELECT id, qty, rate, started_at FROM session_controller_rentals "
        "WHERE session_id=%s AND ended_at IS NULL", (session_id,))
    qty_t = mins_t = 0
    amt_t = 0.0
    for r in rows:
        st = _ctrl_aware(r.get("started_at"), when)
        if not st:
            continue
        mins = max(0, int((when - st).total_seconds() // 60))
        amt = round(int(r.get("qty") or 0) * (mins / 60.0) * int(r.get("rate") or 0))
        _mysql_exec(
            "UPDATE session_controller_rentals SET ended_at=%s, minutes=%s, amount=%s WHERE id=%s",
            (when.strftime("%Y-%m-%d %H:%M:%S"), mins, amt, r["id"]))
        qty_t += int(r.get("qty") or 0)
        mins_t += mins
        amt_t += amt
    return qty_t, mins_t, amt_t


def _controllers_payload(session_id: int):
    """Ledger rows + running totals for one session (shared by the endpoints)."""
    if True:
        rows = _mysql_query(
            "SELECT id, qty, rate, started_at, ended_at, minutes, amount, staff_name, closed_by "
            "FROM session_controller_rentals WHERE session_id=%s ORDER BY id", (session_id,))
        now = now_mmt()
        # A finished session must price open rentals at its END time, not at "now".
        # Owner 2026-11-07: the preview kept ticking after the console closed, so the
        # amount shown grew past what the sale actually settled.
        try:
            _srow = _mysql_query_one(
                "SELECT status, actual_end FROM console_sessions WHERE id=%s", (session_id,))
            if _srow and str(_srow.get("status") or "") != "active" and _srow.get("actual_end"):
                now = _ctrl_aware(_srow["actual_end"], now)
        except Exception:
            pass
        open_qty = 0
        settled = 0.0
        running = 0.0
        items = []
        for r in rows:
            o = dict(r)
            amt = float(r.get("amount") or 0)
            if r.get("ended_at"):
                running += amt
                settled += amt
            else:
                open_qty += int(r.get("qty") or 0)
                st = _ctrl_aware(r.get("started_at"), now)
                mins = max(0, int((now - st).total_seconds() // 60)) if st else 0
                live = round(int(r.get("qty") or 0) * (mins / 60.0) * int(r.get("rate") or 0))
                o["live_minutes"] = mins
                o["live_amount"] = live
                running += live
            for k in ("started_at", "ended_at"):
                if o.get(k) is not None:
                    o[k] = str(o[k])
            items.append(o)
        return {"items": items, "open_qty": open_qty, "settled": round(settled),
                "running_total": round(running), "rate": _ctrl_rate()}


@router.get("/sessions/{session_id}/controllers", response_model=GenericResponse, tags=["Sessions"], summary="Controller rentals for a session [MySQL]")
async def api_session_controllers(session_id: int, auth=Depends(verify_api_key)):
    try:
        body = _controllers_payload(session_id)
        body["session_id"] = session_id
        return ok(body)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/sessions/{session_id}/end", response_model=GenericResponse, tags=["Sessions"], summary="End a session by id: settle controllers, free the console [MySQL]")
async def api_end_session_by_id(session_id: int, auth=Depends(verify_api_key)):
    """Close a session without needing its booking id.

    Owner 2026-11-07: the app ended sessions through PUT /api/end_booking/{id},
    which needs a booking, so a session could stay 'active' for hours and its
    controller rentals kept ticking (129 minutes on a 30-minute booking).
    """
    try:
        row = _mysql_query_one(
            "SELECT id, booking_id, console_id, status, member_id, customer_name, game_name, actual_start "
            "FROM console_sessions WHERE id=%s",
            (session_id,))
        if not row:
            raise HTTPException(status_code=404, detail="Session not found")
        # Never touch an already-finished session: doing so used to free the
        # console row even though a NEWER session was live on it.
        if str(row.get("status") or "").lower() != "active":
            return ok({"session_id": session_id, "already_done": True, "ctrl_amount": 0})
        when = now_mmt()
        _q, _m, _a = _ctrl_settle_open(session_id, when)
        _mysql_exec(
            "UPDATE console_sessions SET status='done', actual_end=%s, "
            "actual_duration_mins=GREATEST(0, TIMESTAMPDIFF(MINUTE, actual_start, %s)), "
            "extra_ctrls=%s, extra_ctrl_mins=%s, extra_ctrl_amount=%s WHERE id=%s",
            (when, when, _q, _m, _a, session_id))
        # Only free the console when no OTHER session is still running on it,
        # otherwise re-point it at the remaining session (owner 2026-11-07).
        _other = _mysql_query_one(
            "SELECT id, member_id, customer_name, game_name, actual_start FROM console_sessions "
            "WHERE console_id=%s AND status='active' AND id<>%s ORDER BY id DESC LIMIT 1",
            (row.get("console_id"), session_id))
        if _other:
            _mysql_exec(
                "UPDATE console_status SET status='Active', current_member=%s, current_game=%s, start_time=%s "
                "WHERE console_id=%s",
                (_other.get("customer_name") or _other.get("member_id") or "Guest",
                 _other.get("game_name"), _other.get("actual_start"), row.get("console_id")))
        else:
            _mysql_exec(
                "UPDATE console_status SET status='Free', current_member=NULL, current_game=NULL, start_time=NULL "
                "WHERE console_id=%s", (row.get("console_id"),))
        _bid = row.get("booking_id")
        if _bid:
            _mysql_exec("UPDATE console_bookings SET status='done' WHERE id=%s", (_bid,))
        logger.info("session %s ended via API: controllers qty=%s mins=%s amount=%s",
                    session_id, _q, _m, _a)
        # Hand the app everything it needs to build the voucher form, so it does
        # not have to guess the played minutes from a stale console row.
        _played = 0
        if row.get("actual_start"):
            try:
                _d = _mysql_query_one(
                    "SELECT GREATEST(0, TIMESTAMPDIFF(MINUTE, %s, %s)) AS m",
                    (row.get("actual_start"), when)) or {}
                _played = int(_d.get("m") or 0)
            except Exception:
                _played = 0
        return ok({"session_id": session_id, "ctrl_qty": _q, "ctrl_mins": _m,
                   "ctrl_amount": _a, "ended_at": str(when),
                   "duration_mins": _played,
                   "console_id": row.get("console_id"),
                   "member_id": row.get("member_id"),
                   "customer_name": row.get("customer_name"),
                   "game_name": row.get("game_name")})
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/consoles/{console_id}/controllers", response_model=GenericResponse, tags=["Consoles"], summary="Controller rentals for a console's live (or just-ended) session [MySQL]")
async def api_console_controllers(console_id: str, auth=Depends(verify_api_key)):
    """Same resolution as /api/sales/record: the console's active session, else the
    most recent session that ended within the last 2h and has no sales_daily row.

    Owner 2026-11-07: the sale form showed "Count 0" whenever staff closed the
    console before filling the voucher, because the ledger was only fetched for a
    LIVE session id.
    """
    try:
        row = _mysql_query_one(
            "SELECT cs.id FROM console_sessions cs "
            "WHERE cs.console_id=%s "
            "  AND (cs.status='active' OR cs.actual_end >= (NOW() + INTERVAL 390 MINUTE) - INTERVAL 120 MINUTE) "
            "  AND NOT EXISTS (SELECT 1 FROM sales_daily sd WHERE sd.session_id=cs.id) "
            "ORDER BY cs.id DESC LIMIT 1", (console_id,))
        if not row:
            return ok({"items": [], "open_qty": 0, "settled": 0, "running_total": 0,
                       "rate": _ctrl_rate(), "session_id": None})
        sid = int(row.get("id"))
        body = _controllers_payload(sid)
        body["session_id"] = sid
        # Owner 2026-11-07: staff may fill the voucher AFTER the console was closed,
        # and the app used to drop the member selected at session start — so the
        # wallet was never applied. Return the session identity with the ledger.
        try:
            _sr = _mysql_query_one(
                "SELECT id, booking_id, console_id, member_id, customer_name, game_name, status, "
                "actual_start, actual_end, actual_duration_mins "
                "FROM console_sessions WHERE id=%s", (sid,))
            if _sr:
                body["session"] = {k: (str(v) if v is not None else None) for k, v in _sr.items()}
        except Exception as _se:
            logger.warning("console controllers session info failed (session %s): %s", sid, _se)
        return ok(body)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/sessions/{session_id}/controllers/rent", response_model=GenericResponse, tags=["Sessions"], summary="Rent extra controller(s) on a live session [MySQL]")
async def api_rent_controllers(session_id: int, req: dict, auth=Depends(verify_api_key)):
    """Add an OPEN rental event. Only extras are recorded (the 2 included are free)."""
    try:
        qty = int(req.get("qty") or req.get("controllers") or 1)
        qty = max(1, min(4, qty))
        staff = str(req.get("staff_name") or req.get("staff") or "")[:64]
        sess = _mysql_query_one(
            "SELECT id, booking_id, console_id, status FROM console_sessions WHERE id=%s", (session_id,))
        if not sess:
            return error_response(message="session not found")
        if str(sess.get("status") or "").lower() not in ("active", "checked_in"):
            return error_response(message="session is not running")
        rate = _ctrl_rate()
        _mysql_exec(
            "INSERT INTO session_controller_rentals "
            "(session_id, booking_id, console_id, qty, rate, started_at, staff_name) "
            "VALUES (%s,%s,%s,%s,%s,DATE_ADD(NOW(), INTERVAL 390 MINUTE),%s)",
            (session_id, sess.get("booking_id"), sess.get("console_id"), qty, rate, staff))
        # keep the session's rolled-up counter in sync (open qty)
        open_qty = _mysql_query_one(
            "SELECT COALESCE(SUM(qty),0) AS q FROM session_controller_rentals "
            "WHERE session_id=%s AND ended_at IS NULL", (session_id,)) or {}
        _mysql_exec("UPDATE console_sessions SET extra_ctrls=%s WHERE id=%s",
                    (int(open_qty.get("q") or 0), session_id))
        logger.info("controller rent: session %s +%s (open=%s) by %s", session_id, qty, open_qty.get("q"), staff)
        return ok({"rented": qty, "open_qty": int(open_qty.get("q") or 0), "rate": rate})
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/sessions/{session_id}/controllers/return", response_model=GenericResponse, tags=["Sessions"], summary="Return rented controller(s) before session end [MySQL]")
async def api_return_controllers(session_id: int, req: dict, auth=Depends(verify_api_key)):
    """Close rented controllers (FIFO). The charge stops at the return moment."""
    try:
        want = int(req.get("qty") or req.get("controllers") or 1)
        want = max(1, want)
        staff = str(req.get("staff_name") or req.get("staff") or "")[:64]
        rows = _mysql_query(
            "SELECT id, qty, rate, started_at FROM session_controller_rentals "
            "WHERE session_id=%s AND ended_at IS NULL ORDER BY id", (session_id,))
        now = now_mmt()
        remaining = want
        closed = 0
        amount_closed = 0.0
        for r in rows:
            if remaining <= 0:
                break
            rq = int(r.get("qty") or 0)
            take = min(rq, remaining)
            mins = max(0, int((now - _ctrl_aware(r["started_at"], now)).total_seconds() // 60))
            amt = round(take * (mins / 60.0) * int(r.get("rate") or 0))
            if take == rq:
                _mysql_exec(
                    "UPDATE session_controller_rentals SET ended_at=%s, minutes=%s, amount=%s, closed_by=%s WHERE id=%s",
                    (now.strftime("%Y-%m-%d %H:%M:%S"), mins, amt, staff, r["id"]))
            else:
                # partial return: shrink the open row, add a closed row for the returned ones
                _mysql_exec("UPDATE session_controller_rentals SET qty=qty-%s WHERE id=%s", (take, r["id"]))
                _mysql_exec(
                    "INSERT INTO session_controller_rentals "
                    "(session_id, booking_id, console_id, qty, rate, started_at, ended_at, minutes, amount, staff_name, closed_by) "
                    "SELECT session_id, booking_id, console_id, %s, rate, started_at, %s, %s, %s, staff_name, %s "
                    "FROM session_controller_rentals WHERE id=%s",
                    (take, now.strftime("%Y-%m-%d %H:%M:%S"), mins, amt, staff, r["id"]))
            remaining -= take
            closed += take
            amount_closed += amt
        open_qty = _mysql_query_one(
            "SELECT COALESCE(SUM(qty),0) AS q FROM session_controller_rentals "
            "WHERE session_id=%s AND ended_at IS NULL", (session_id,)) or {}
        _mysql_exec("UPDATE console_sessions SET extra_ctrls=%s WHERE id=%s",
                    (int(open_qty.get("q") or 0), session_id))
        logger.info("controller return: session %s -%s (open=%s) charged=%s",
                    session_id, closed, open_qty.get("q"), amount_closed)
        return ok({"returned": closed, "open_qty": int(open_qty.get("q") or 0),
                   "charged": round(amount_closed)})
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ── Console-keyed controller rentals (owner 2026-10-25) ──────────────────
# The Staff App's console objects do not always carry session_id, which made the
# session-keyed endpoints fail with "session မရပါ". These wrappers resolve the
# console's LIVE session server-side so the client only needs the console id.

def _active_session_for_console(console_id):
    try:
        return _mysql_query_one(
            "SELECT id, booking_id, console_id, status FROM console_sessions "
            "WHERE REPLACE(console_id,' ','')=%s AND status IN ('active','checked_in') "
            "ORDER BY id DESC LIMIT 1", (str(console_id or '').replace(' ', ''),))
    except Exception:
        return None


@router.get("/consoles/{console_id}/controllers", response_model=GenericResponse, tags=["Consoles"], summary="Controller rentals for a console's live session [MySQL]")
async def api_console_controllers(console_id: str, auth=Depends(verify_api_key)):
    sess = _active_session_for_console(console_id)
    if not sess:
        return error_response(message="no active session on this console")
    return await api_session_controllers(int(sess["id"]), auth)


@router.post("/consoles/{console_id}/controllers/rent", response_model=GenericResponse, tags=["Consoles"], summary="Rent extra controller(s) on a live console [MySQL]")
async def api_console_rent(console_id: str, req: dict, auth=Depends(verify_api_key)):
    sess = _active_session_for_console(console_id)
    if not sess:
        return error_response(message="no active session on this console")
    return await api_rent_controllers(int(sess["id"]), req, auth)


@router.post("/consoles/{console_id}/controllers/return", response_model=GenericResponse, tags=["Consoles"], summary="Return rented controller(s) on a live console [MySQL]")
async def api_console_return(console_id: str, req: dict, auth=Depends(verify_api_key)):
    sess = _active_session_for_console(console_id)
    if not sess:
        return error_response(message="no active session on this console")
    return await api_return_controllers(int(sess["id"]), req, auth)


@router.post("/sessions/move", response_model=GenericResponse, tags=["Sessions"], summary="Move a booking (Active/confirmed/checked_in) to another console [MySQL]")
async def api_sessions_move(req: dict, request: Request, auth=Depends(verify_api_key)):
    """Move a booking to another console.
    
    Request: { "booking_id": int, "to_console_id": str }
    
    - Supports Active, confirmed, and checked_in bookings
    - Active: full swap (console_status + timers)
    - Confirmed/checked_in: just updates console_id (no console_status)
    """
    try:
        booking_id = req.get("booking_id")
        to_console_id = (req.get("to_console_id") or "").strip()
        
        if not booking_id or not to_console_id:
            logger.warning("sessions/move refused: missing params booking_id=%r to=%r", booking_id, to_console_id)
            return error_response(message="booking_id and to_console_id are required")
        
        _actor = staff_audit.identity_from_request(request, req)
        _now = now_mmt()
        _conn = _mc.connect(host=os.environ.get("MYSQL_HOST","localhost"),user=os.environ.get("MYSQL_USER","root"),password=os.environ.get("MYSQL_PASSWORD",""),database=os.environ.get("MYSQL_DATABASE","psvibe"),port=int(os.environ.get("MYSQL_PORT","3306")),charset="utf8mb4")
        _conn.start_transaction()
        _cur = _conn.cursor(dictionary=True)
        try:
            # C1: Lock source booking row (Active, confirmed, or checked_in)
            _cur.execute(
                "SELECT id, console_id, member_id, planned_start AS start_time, planned_end AS end_time, planned_duration_mins AS duration_mins, game_name, status FROM console_bookings WHERE id=%s AND status IN ('Active','confirmed','checked_in') FOR UPDATE",
                (booking_id,)
            )
            _bk = _cur.fetchone()
            if not _bk:
                _conn.rollback()
                logger.warning("sessions/move refused: BK#%s not movable (need Active/confirmed/checked_in) -> %s", booking_id, to_console_id)
                return error_response(message=f"Booking {booking_id} not found or cannot be moved (must be Active, confirmed, or checked_in)")
            
            _is_active = _bk["status"] == "Active"
            _from_cid = _bk["console_id"]
            if _from_cid == to_console_id:
                _conn.rollback()
                logger.warning("sessions/move refused: BK#%s already on %s", booking_id, to_console_id)
                return error_response(message=f"Booking is already on {to_console_id}")
            
            if _is_active:
                # C2-Active: Lock target console_status — must exist and be Free
                _cur.execute(
                    "SELECT status FROM console_status WHERE console_id=%s FOR UPDATE",
                    (to_console_id,)
                )
                _tgt = _cur.fetchone()
                if not _tgt:
                    _conn.rollback()
                    logger.warning("sessions/move refused: BK#%s target %s does not exist", booking_id, to_console_id)
                    return error_response(message=f"Console {to_console_id} does not exist")
                if _tgt["status"] != "Free":
                    _conn.rollback()
                    logger.warning("sessions/move refused: BK#%s target %s is %s (needs Free)", booking_id, to_console_id, _tgt["status"])
                    return error_response(message=f"Console {to_console_id} is not Free (currently: {_tgt['status']})")
                
                # ── Execute swap ──
                # 1. Update booking: change console_id
                _cur.execute(
                    "UPDATE console_bookings SET console_id=%s WHERE id=%s",
                    (to_console_id, booking_id)
                )
                # Also update console_sessions
                _cur.execute(
                    "UPDATE console_sessions SET console_id=%s WHERE booking_id=%s AND status IN ('active','checked_in')",
                    (to_console_id, booking_id)
                )
                # 2. Free up old console
                _cur.execute(
                    "UPDATE console_status SET status='Free', current_member=NULL, current_game=NULL, start_time=NULL WHERE console_id=%s",
                    (_from_cid,)
                )
                # 3. Activate new console
                _cur.execute(
                    "UPDATE console_status SET status='Active', current_member=%s, current_game=%s, start_time=%s WHERE console_id=%s",
                    (_bk["member_id"], _bk["game_name"], _bk["start_time"], to_console_id)
                )
                
                # Cancel old API timer and schedule new one
                if _bk["duration_mins"] and _bk["duration_mins"] > 0:
                    try:
                        _old_timer = _active_timers.pop(booking_id, None)
                        if _old_timer:
                            _old_timer["task"].cancel()
                        # Normalize start_time to MMT-aware (DB returns naive)
                        _bk_st = _bk["start_time"]
                        if hasattr(_bk_st, 'tzinfo') and _bk_st.tzinfo is None:
                            from datetime import timezone as _tz, timedelta as _td
                            _bk_st = _bk_st.replace(tzinfo=_tz(_td(hours=6, minutes=30)))
                        schedule_session_timer(booking_id, to_console_id, _bk["member_id"], _bk_st, _bk["duration_mins"])
                    except Exception:
                        pass  # timer failure is non-critical
            else:
                # Non-active (confirmed/checked_in): update console_id — but first make sure the
                # move never leaves two bookings overlapping on the target console.
                if _bk.get("start_time") and _bk.get("end_time"):
                    _cur.execute(
                        "SELECT id FROM console_bookings WHERE console_id=%s AND id != %s "
                        "AND (status IN ('confirmed','pending_check_in','checked_in','Active') "
                        "OR (status='pending' AND (deposit_status='paid' OR (member_id IS NOT NULL AND member_id != '') OR created_at >= DATE_SUB(DATE_ADD(NOW(), INTERVAL 390 MINUTE), INTERVAL 15 MINUTE)))) "
                        "AND NOT (planned_end <= %s OR planned_start >= %s) LIMIT 1 FOR UPDATE",
                        (to_console_id, booking_id, _bk["start_time"], _bk["end_time"])
                    )
                    _conflict = _cur.fetchone()
                    if _conflict:
                        _conn.rollback()
                        logger.warning("sessions/move refused: BK#%s -> %s overlaps BK#%s", booking_id, to_console_id, _conflict["id"])
                        return error_response(
                            message=f"Console {to_console_id} already has a booking (BK#{_conflict['id']}) overlapping this slot")
                _cur.execute(
                    "UPDATE console_bookings SET console_id=%s WHERE id=%s",
                    (to_console_id, booking_id)
                )
            
            _conn.commit()
            
            _log_bk_event(booking_id, "move", "console_id", _from_cid, to_console_id, _actor, "api",
                          "sessions/move")
            logger.info(f"Session moved: BK#{booking_id} {_from_cid} -> {to_console_id} by {_actor or 'unknown'}")
            return ok({
                "booking_id": booking_id,
                "from_console": _from_cid,
                "to_console": to_console_id,
                "member_id": _bk["member_id"],
                "moved": True
            })
        except Exception:
            _conn.rollback()
            raise
        finally:
            try: _conn.close()
            except Exception: pass  # non-critical: connection close
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"sessions/move error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/sessions/swap", response_model=GenericResponse, tags=["Sessions"], summary="Swap two Active bookings between consoles")
async def api_sessions_swap(req: dict, request: Request, auth=Depends(verify_api_key)):
    """Swap two Active sessions between consoles.
    
    Request: { "booking_id_1": int, "booking_id_2": int }
    
    Both bookings must be Active. Swaps console_id, console_status, and timers.
    """
    try:
        _bid1 = req.get("booking_id_1")
        _bid2 = req.get("booking_id_2")
        
        if not _bid1 or not _bid2:
            return error_response(message="booking_id_1 and booking_id_2 are required")
        if _bid1 == _bid2:
            return error_response(message="Cannot swap the same booking")
        
        _conn = _mc.connect(host=os.environ.get("MYSQL_HOST","localhost"),user=os.environ.get("MYSQL_USER","root"),password=os.environ.get("MYSQL_PASSWORD",""),database=os.environ.get("MYSQL_DATABASE","psvibe"),port=int(os.environ.get("MYSQL_PORT","3306")),charset="utf8mb4")
        _conn.start_transaction()
        _cur = _conn.cursor(dictionary=True)
        try:
            # Lock both bookings
            _cur.execute(
                "SELECT id, console_id, member_id, planned_start AS start_time, planned_duration_mins AS duration_mins, game_name, status FROM console_bookings WHERE id=%s AND status='Active' FOR UPDATE",
                (_bid1,)
            )
            _bk1 = _cur.fetchone()
            if not _bk1:
                _conn.rollback()
                return error_response(message=f"Booking {_bid1} not found or not Active")
            
            _cur.execute(
                "SELECT id, console_id, member_id, planned_start AS start_time, planned_duration_mins AS duration_mins, game_name, status FROM console_bookings WHERE id=%s AND status='Active' FOR UPDATE",
                (_bid2,)
            )
            _bk2 = _cur.fetchone()
            if not _bk2:
                _conn.rollback()
                return error_response(message=f"Booking {_bid2} not found or not Active")
            
            _cid1 = _bk1["console_id"]
            _cid2 = _bk2["console_id"]
            
            if _cid1 == _cid2:
                _conn.rollback()
                return error_response(message="Both bookings are on the same console — nothing to swap")
            
            # Lock both console_status rows
            _cur.execute("SELECT status, current_member, current_game, start_time FROM console_status WHERE console_id=%s FOR UPDATE", (_cid1,))
            _cs1 = _cur.fetchone()
            _cur.execute("SELECT status, current_member, current_game, start_time FROM console_status WHERE console_id=%s FOR UPDATE", (_cid2,))
            _cs2 = _cur.fetchone()
            
            # ── Execute swap ──
            # 1. Swap console_id on bookings
            _cur.execute("UPDATE console_bookings SET console_id=%s WHERE id=%s", (_cid2, _bid1))
            _cur.execute("UPDATE console_bookings SET console_id=%s WHERE id=%s", (_cid1, _bid2))
            # Also swap in console_sessions
            # 2026-11-21 (Osmo): a checked-in session kept the OLD console after a swap,
            # so the checkout on the new console found no booking -> deposit missing.
            _cur.execute("UPDATE console_sessions SET console_id=%s WHERE booking_id=%s AND status IN ('active','checked_in')", (_cid2, _bid1))
            _cur.execute("UPDATE console_sessions SET console_id=%s WHERE booking_id=%s AND status IN ('active','checked_in')", (_cid1, _bid2))
            
            # 2. Swap console_status
            #   Use a temp sentinel console_id to avoid unique constraint collision
            _cur.execute("UPDATE console_status SET console_id='__SWAP_TMP__' WHERE console_id=%s", (_cid1,))
            _cur.execute("UPDATE console_status SET console_id=%s WHERE console_id=%s", (_cid1, _cid2))
            _cur.execute("UPDATE console_status SET console_id=%s WHERE console_id='__SWAP_TMP__'", (_cid2,))
            
            # 3. Refresh console_status with correct booking data
            _cur.execute(
                "UPDATE console_status cs SET cs.current_member=(SELECT COALESCE(cb.member_id,'') FROM console_bookings cb WHERE cb.console_id=cs.console_id AND cb.status='Active' LIMIT 1), cs.current_game=(SELECT COALESCE(cb.game_name,'') FROM console_bookings cb WHERE cb.console_id=cs.console_id AND cb.status='Active' LIMIT 1), cs.start_time=(SELECT cb.planned_start FROM console_bookings cb WHERE cb.console_id=cs.console_id AND cb.status='Active' LIMIT 1) WHERE cs.console_id IN (%s,%s)",
                (_cid1, _cid2)
            )
            
            # 4. Swap session timers
            try:
                _old1 = _active_timers.pop(_bid1, None)
                _old2 = _active_timers.pop(_bid2, None)
                if _old1:
                    _old1["task"].cancel()
                if _old2:
                    _old2["task"].cancel()
                
                # Normalize start_time (MySQL returns naive)
                for _b, _cid in [(_bk1, _cid2), (_bk2, _cid1)]:
                    if _b["duration_mins"] and _b["duration_mins"] > 0:
                        _st = _b["start_time"]
                        if hasattr(_st, 'tzinfo') and _st.tzinfo is None:
                            _st = _st.replace(tzinfo=timezone(timedelta(hours=6, minutes=30)))
                        schedule_session_timer(_b["id"], _cid, _b["member_id"], _st, _b["duration_mins"])
            except Exception:
                pass  # timer failure is non-critical
            
            _conn.commit()
            
            _actor2 = staff_audit.identity_from_request(request, req)
            _log_bk_event(_bid1, "swap", "console_id", _cid1, _cid2, _actor2, "api",
                          f"swapped with BK#{_bid2}")
            _log_bk_event(_bid2, "swap", "console_id", _cid2, _cid1, _actor2, "api",
                          f"swapped with BK#{_bid1}")
            logger.info(f"Sessions swapped: BK#{_bid1} ({_cid1}→{_cid2}) ↔ BK#{_bid2} ({_cid2}→{_cid1}) by {_actor2 or 'unknown'}")
            return ok({
                "swapped": True,
                "booking_1": {"id": _bid1, "from_console": _cid1, "to_console": _cid2},
                "booking_2": {"id": _bid2, "from_console": _cid2, "to_console": _cid1}
            })
        except Exception:
            _conn.rollback()
            raise
        finally:
            try: _conn.close()
            except Exception: pass  # non-critical: connection close
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"sessions/swap error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


        @router.get("/assets/FoodMenuRegister-{rest:path}", include_in_schema=False)
        async def serve_food_menu_js(rest: str):
            """Serve FoodMenuRegister JS with no-cache headers to bypass CDN/browser cache."""
            from starlette.responses import FileResponse
            import os
            fpath = os.path.join(dashboard_dir, "assets", f"FoodMenuRegister-{rest}")
            if os.path.isfile(fpath):
                resp = FileResponse(fpath, media_type="application/javascript")
                resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
                resp.headers["Pragma"] = "no-cache"
                resp.headers["Expires"] = "0"
                return resp
            return Response(status_code=404)

        
        
        class _NoCacheStaticFiles(StaticFiles):
            """StaticFiles subclass that adds no-cache headers."""
            async def get_response(self, path, scope):
                resp = await super().get_response(path, scope)
                if "Cache-Control" not in resp.headers:
                    resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
                    resp.headers["Pragma"] = "no-cache"
                    resp.headers["Expires"] = "0"
                return resp
        
        app.mount("/assets", _NoCacheStaticFiles(directory=os.path.join(dashboard_dir, "assets")), name="dashboard_assets")
        
        # Serve favicon
        @router.get("/favicon.svg")
        async def dashboard_favicon():
            return FileResponse(os.path.join(dashboard_dir, "favicon.svg"))
        
        # Serve Vue SPA at root - hash routing handles the rest client-side
        @router.get("/")
        async def serve_dashboard_root():
            idx = os.path.join(dashboard_dir, "index.html")
            if os.path.isfile(idx):
                resp = FileResponse(idx, media_type="text/html")
                resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
                resp.headers["Pragma"] = "no-cache"
                return resp
            return HTMLResponse("<h1>Dashboard not built</h1>", status_code=404)

        # ═══ SEL Currency Exchange Dashboard ═══
        _sel_dash_dir = "/opt/kora-projects/sel_exchange/dashboard"
        if os.path.isdir(_sel_dash_dir):
            # API proxy: forward /currency-exchange/api-proxy/* → SEL API on port 8001
            @app.api_route("/currency-exchange/api-proxy/{path:path}", methods=["GET","POST","PUT","PATCH","DELETE"])
            async def proxy_sel_api(path: str, request: Request):
                from starlette.responses import Response as _SResp
                import urllib.request as _ureq, urllib.parse as _uparse
                sel_base = "http://127.0.0.1:8001"
                # Build query string with API key
                qs_parts = dict(request.query_params)
                qs_parts["api_key"] = "sel-exchange-2026"
                qs_str = _uparse.urlencode(qs_parts)
                target = f"{sel_base}/api/{path}?{qs_str}"
                body = await request.body()
                headers = {"Content-Type": request.headers.get("Content-Type", "application/json")}
                auth_hdr = request.headers.get("Authorization")
                if auth_hdr:
                    headers["Authorization"] = auth_hdr
                req = _ureq.Request(target, data=body if body else None, method=request.method, headers=headers)
                try:
                    resp = _ureq.urlopen(req, timeout=15)
                    content = resp.read()
                    return _SResp(content=content, status_code=resp.status, media_type=resp.headers.get("Content-Type", "application/json"))
                except _ureq.HTTPError as e:
                    err_body = e.read()
                    return _SResp(content=err_body, status_code=e.code, media_type="application/json")

            @router.get("/currency-exchange")
            async def serve_sel_dashboard():
                idx = os.path.join(_sel_dash_dir, "index.html")
                if os.path.isfile(idx):
                    resp = FileResponse(idx, media_type="text/html")
                    resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
                    resp.headers["Pragma"] = "no-cache"
                    return resp
                return HTMLResponse("<h1>SEL Dashboard not found</h1>", status_code=404)

            @router.get("/currency-exchange/login")
            async def serve_sel_login():
                lp = os.path.join(_sel_dash_dir, "login.html")
                if os.path.isfile(lp):
                    resp = FileResponse(lp, media_type="text/html")
                    resp.headers["Cache-Control"] = "no-cache"
                    return resp
                return HTMLResponse("<h1>Login page not found</h1>", status_code=404)

            logger.info("SEL Currency Exchange dashboard mounted at /currency-exchange")

        import patch_routes

        # Catch-all: Serve SPA for all non-API paths (e.g., /login, /dashboard)
        @router.get("/{full_path:path}")
        async def serve_spa_fallback(full_path: str):
            # Skip API and static paths
            if full_path.startswith("api/") or full_path.startswith("static/") or full_path.startswith("uploads/"):
                return HTMLResponse(
                    content=json.dumps({"success": False, "error": "Not Found", "code": 404}),
                    status_code=404,
                    media_type="application/json"
                )
            idx = os.path.join(dashboard_dir, "index.html")
            if os.path.isfile(idx):
                resp = FileResponse(idx, media_type="text/html")
                resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
                resp.headers["Pragma"] = "no-cache"
                return resp
            return HTMLResponse("<h1>Dashboard not built</h1>", status_code=404)

# ═══════════════════════════════════════
#  CONSOLE SETTINGS — add/remove/update console multipliers
# ═══════════════════════════════════════
@router.post("/add_console_to_setting", tags=["Settings"], summary="Add console to settings [MySQL]")
async def api_add_console_to_setting(req: dict, auth=Depends(verify_api_key)):
    try:
        console_id = req.get("console_id", "").strip()
        multiplier = float(req.get("multiplier", 1.0))
        if not console_id:
            return error_response(message="console_id required")
        multipliers = _mysql_get_setting("console_multipliers", {})
        if not isinstance(multipliers, dict):
            multipliers = {}
        multipliers[console_id] = multiplier
        _mysql_exec(
            "INSERT INTO settings_config (config_key, config_value, config_type, category, description) "
            "VALUES ('console_multipliers', %s, 'json', 'console', 'Console multiplier mapping') "
            "ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)",
            (_json.dumps(multipliers),))
        return ok({"console_id": console_id, "multiplier": multiplier, "all_multipliers": multipliers})
    except Exception as e:
        return error_response(message=str(e))


@router.delete("/remove_console_from_setting/{console_id}", tags=["Settings"], summary="Remove console from settings [MySQL]")
async def api_remove_console_from_setting(console_id: str, auth=Depends(verify_api_key)):
    try:
        multipliers = _mysql_get_setting("console_multipliers", {})
        if not isinstance(multipliers, dict):
            multipliers = {}
        removed = multipliers.pop(console_id, None)
        _mysql_exec(
            "INSERT INTO settings_config (config_key, config_value, config_type, category, description) "
            "VALUES ('console_multipliers', %s, 'json', 'console', 'Console multiplier mapping') "
            "ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)",
            (_json.dumps(multipliers),))
        return ok({"removed": removed is not None, "console_id": console_id})
    except Exception as e:
        return error_response(message=str(e))


@router.put("/update_console_multiplier/{console_id}", tags=["Settings"], summary="Update console multiplier [MySQL]")
async def api_update_console_multiplier(console_id: str, req: dict, auth=Depends(verify_api_key)):
    try:
        multiplier = float(req.get("multiplier", 1.0))
        multipliers = _mysql_get_setting("console_multipliers", {})
        if not isinstance(multipliers, dict):
            multipliers = {}
        multipliers[console_id] = multiplier
        _mysql_exec(
            "INSERT INTO settings_config (config_key, config_value, config_type, category, description) "
            "VALUES ('console_multipliers', %s, 'json', 'console', 'Console multiplier mapping') "
            "ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)",
            (_json.dumps(multipliers),))
        return ok({"console_id": console_id, "multiplier": multiplier})
    except Exception as e:
        return error_response(message=str(e))


# ═══════════════════════════════════════
#  GAME LIBRARY CRUD
# ═══════════════════════════════════════



@router.post("/settings/console", response_model=GenericResponse, tags=["Settings"], summary="Add/update console in settings [MySQL]")
async def api_settings_console(req: dict, auth=Depends(verify_api_key)):
    """Add or update console settings (type and multiplier) in settings_config."""
    try:
        console_id = req.get("console_id", "").strip()
        console_type = req.get("console_type", "")
        multiplier = float(req.get("multiplier", 1.0))

        if not console_id:
            return error_response(message="console_id required")

        # Update multiplier mapping
        multipliers = _mysql_get_setting("console_multipliers", {})
        if not isinstance(multipliers, dict):
            multipliers = {}
        multipliers[console_id] = multiplier
        _mysql_exec(
            "INSERT INTO settings_config (config_key, config_value, config_type, category, description) "
            "VALUES ('console_multipliers', %s, 'json', 'console', 'Console multiplier mapping') "
            "ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)",
            (_json.dumps(multipliers),))

        # Update console type mapping if provided
        if console_type:
            types = _mysql_get_setting("console_types", {})
            if not isinstance(types, dict):
                types = {}
            types[console_id] = console_type
            _mysql_exec(
                "INSERT INTO settings_config (config_key, config_value, config_type, category, description) "
                "VALUES ('console_types', %s, 'json', 'console', 'Console type mapping') "
                "ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)",
                (_json.dumps(types),))

        logger.info("Console setting updated: id=%s type=%s multiplier=%s", console_id, console_type, multiplier)
        return ok({"console_id": console_id, "multiplier": multiplier, "console_type": console_type, "success": True})
    except Exception as e:
        logger.error(f"api_settings_console: {e}")
        return error_response(str(e))


