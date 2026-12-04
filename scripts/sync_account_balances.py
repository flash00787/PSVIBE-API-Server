#!/usr/bin/env python3
"""sync_account_balances.py — keep the LEGACY accounts.balance column in step
with the computed live balances (2026-11-24, owner request).

Why: /api/opex/add and the VIBE-Group opex endpoints used to increment/decrement
accounts.balance directly on top of a column that had stopped tracking reality
(Cash stuck at 172,100, MMQR-Wave at 0.00). Those writers are frozen now, and the
column is only a mirror of get_finance_balances() (+ the custody override file),
refreshed by this script.

Usage:
  python3 scripts/sync_account_balances.py [--dry-run]
"""
import os
import sys
import json
import asyncio
import datetime
import pathlib

sys.path.insert(0, '/opt/psvibe/api')
for line in open('/etc/psvibe/secrets.env'):
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        k, v = line.split('=', 1)
        os.environ[k.strip()] = v.strip().strip('"').strip("'")

from routes.account_routes import _balances_by_name  # noqa: E402
from mysql_db import query as _q, execute as _exec  # noqa: E402

# computed label -> accounts.account_name (the table still calls WavePay "Wave")
LABEL_TO_DB = {
    "Cash": "Cash",
    "WavePay": "Wave",
    "AYA Pay": "AYA Pay",
    "KPay": "KPay",
    "MMQR-Wave": "MMQR-Wave",
    "KBZ Bank": "KBZ Bank",
    "Main (ACM)": "Main (ACM)",
    "MMQR - CB": "MMQR - CB",
}


def main() -> int:
    dry = "--dry-run" in sys.argv
    bals = asyncio.run(_balances_by_name())
    rows = _q("SELECT id, account_name, balance FROM accounts ORDER BY id")
    ts = datetime.datetime.now(datetime.UTC).strftime('%Y%m%dT%H%M%SZ')
    out_dir = pathlib.Path('/root/backups/psvibe_accounts_sync_' + ts)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'accounts_before.json').write_text(json.dumps(
        [{"id": r["id"], "account_name": r["account_name"], "balance": str(r["balance"])} for r in rows],
        ensure_ascii=False, indent=2))

    changed = []
    for r in rows:
        name = r["account_name"]
        label = None
        for lb, db in LABEL_TO_DB.items():
            if db == name:
                label = lb
                break
        if label is None or label not in bals:
            print(f"SKIP  {name}: no computed balance")
            continue
        old = float(r["balance"] or 0)
        new = round(float(bals[label]), 2)
        if abs(new - old) < 0.01:
            print(f"OK    {name}: {old:,.0f}")
            continue
        print(f"SYNC  {name}: {old:,.0f} -> {new:,.0f}")
        changed.append((name, old, new))
        if not dry:
            _exec("UPDATE accounts SET balance = %s, updated_at = NOW() WHERE id = %s", (new, r["id"]))

    print(json.dumps({"dry_run": dry, "changed": len(changed), "backup_dir": str(out_dir)}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
