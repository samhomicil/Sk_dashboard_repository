"""Setup helper for setup.sh (not part of the job). Run inside the setup venv:

  python setup_tool.py schema   creates the lock tables from schema.sql
  python setup_tool.py pick     signs in to Schlage Home, lists the account's locks, asks which
                                one is Pines and prints the LOCK_DEVICE_STORES JSON on stdout
  python setup_tool.py resume   clears the saved sign-in so the job signs in fresh (and
                                un-pauses it after a rejected password)
  python setup_tool.py status   the last polls and the last history entries copied

SQL connection from env SQL_SERVER, SQL_DB, SQL_USER, SQL_PW; Schlage from SCHLAGE_USERNAME
and SCHLAGE_PASSWORD. setup.sh reads the passwords at hidden prompts and passes them in the
environment only. Prompts go to stderr so `pick` can hand the mapping back on stdout.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def say(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def connect():
    import pymssql
    return pymssql.connect(
        server=os.environ["SQL_SERVER"], user=os.environ["SQL_USER"], password=os.environ["SQL_PW"],
        database=os.environ.get("SQL_DB", "master"), tds_version="7.4", autocommit=True, login_timeout=30)


def schema() -> None:
    src = "\n".join(l for l in (HERE / "schema.sql").read_text().splitlines() if not l.strip().startswith("--"))
    conn = connect()
    cur = conn.cursor()
    # one statement per "IF ..." block, so each CREATE INDEX runs after its table exists
    for chunk in [c.strip() for c in re.split(r"\n(?=IF )", src) if c.strip()]:
        cur.execute(chunk)
    cur.execute("SELECT name FROM sys.tables WHERE schema_id = SCHEMA_ID('smoothieking') AND name LIKE 'lock[_]%' ORDER BY name")
    say("   tables: " + ", ".join(r[0] for r in cur.fetchall()))
    conn.close()


def pick() -> None:
    from pyschlage import Auth, Schlage
    from pyschlage.exceptions import NotAuthorizedError

    try:
        locks = Schlage(Auth(os.environ["SCHLAGE_USERNAME"], os.environ["SCHLAGE_PASSWORD"])).locks()
    except NotAuthorizedError as e:
        say(f"   Schlage rejected the sign-in: {e}")
        sys.exit(2)
    except Exception as e:  # noqa: BLE001 - e.g. a 2-step code challenge pycognito can't answer
        say(f"   Sign-in failed: {type(e).__name__}: {e}")
        sys.exit(2)
    if not locks:
        say("   Signed in, but this account has no locks. Use the Schlage Home login that shows the Pines lock.")
        sys.exit(3)

    say(f"   Signed in. Locks on this account:")
    for i, l in enumerate(locks, 1):
        state = "locked" if l.is_locked else "unlocked" if l.is_locked is False else "state unknown"
        say(f"     {i}. {l.name}  ({l.model_name or l.device_type}, {'online' if l.connected else 'OFFLINE'}, "
            f"{state}, battery {l.battery_level if l.battery_level is not None else '?'}%)")
    say("   Which one is the Pines lock? Type its number (anything else cancels): ")
    ans = sys.stdin.readline().strip()
    if not ans.isdigit() or not 1 <= int(ans) <= len(locks):
        say("   Cancelled: no lock picked.")
        sys.exit(4)
    chosen = locks[int(ans) - 1]
    if not (chosen.device_type or "").startswith("be459"):
        say(f"   Note: that lock reports type {chosen.device_type}, not the Arrive (be459). Carrying on.")
    say(f"   Pines = {chosen.name}")
    print(json.dumps({chosen.device_id: "pines"}))


def resume() -> None:
    conn = connect()
    conn.cursor().execute("DELETE FROM smoothieking.lock_auth")
    conn.close()
    say("   saved sign-in cleared: the next run signs in with the password")


def status() -> None:
    conn = connect()
    cur = conn.cursor(as_dict=True)
    cur.execute("""SELECT TOP 5 run_at, store, lock_name, is_locked, battery, ok, error
                   FROM smoothieking.lock_poll_runs ORDER BY id DESC""")
    rows = cur.fetchall()
    if not rows:
        say("   no poll yet: check the job's execution log in the Azure portal")
    for r in rows:
        state = "" if r["is_locked"] is None else ("locked" if r["is_locked"] else "UNLOCKED")
        say(f"   {r['run_at']:%Y-%m-%d %H:%M} UTC  {r['store'] or '-'}  {r['lock_name'] or ''}  {state}  "
            f"{'' if r['battery'] is None else str(r['battery']) + '%'}  {'ok' if r['ok'] else 'FAILED'} {r['error'] or ''}")
    cur.execute("""SELECT TOP 8 business_date, minute_of_day, event_type, method, actor_name, message
                   FROM smoothieking.lock_events ORDER BY occurred_at DESC""")
    events = cur.fetchall()
    if events:
        say("   latest history entries (ET):")
    for e in events:
        h, m = divmod(e["minute_of_day"], 60)
        say(f"     {e['business_date']} {h % 12 or 12}:{m:02d} {'AM' if h < 12 else 'PM'}  {e['message']}"
            f"{'  by ' + e['actor_name'] if e['actor_name'] else ''}")
    conn.close()


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    {"schema": schema, "pick": pick, "resume": resume, "status": status}.get(
        cmd, lambda: say("usage: python setup_tool.py schema|pick|resume|status"))()
