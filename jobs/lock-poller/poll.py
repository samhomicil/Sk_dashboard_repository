"""LOCK POLLER: one run, every 5 minutes (Azure Container Apps job "lock-poller").

Reads each store's Schlage Wi-Fi lock (Pines: a Schlage Arrive BE459WB) and the lock's own
history into Azure SQL (schema.sql). Pulse's /api/lock and the pulse_lock tool read those
tables; nothing in Pulse talks to Schlage directly.

READ ONLY. This file may ask Schlage for exactly three things: the account's locks
(Schlage.locks), a lock's history (Lock.logs) and the NAMES of its keypad codes (a GET of
the lock's access-code list). Never lock(), unlock(), a set_* call, add/save/delete of a
code or notification, send_command, put_lock_attributes or change_lock_state: the sign-in
can do anything Sam's Schlage Home account can, and Pulse only watches.
`npm run check` in the app repo fails if any of those names appears in this folder.

The access-code list also carries each code's digits. They never leave code_names(): only
the code's id and its name are kept, and nothing here reads the digits' field.

pyschlage is unofficial (Schlage's partner API doesn't cover the Arrive). It signs in with
the account's email and password (AWS Cognito). The Cognito tokens are saved between runs
so a run normally refreshes a token instead of signing in again; the password is used only
when the refresh token stops working. If Schlage rejects the password the poller pauses
itself (lock_auth.auth_failed_at) instead of retrying, so it can never lock the account out
with repeated failed sign-ins. Re-running setup.sh resumes it.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pymssql
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pyschlage import Auth, Schlage
from pyschlage.exceptions import NotAuthorizedError, UnknownError
from pyschlage.lock import access_code_limit

ET = ZoneInfo("America/New_York")
STORES = ("pines", "miramar", "margate")
LOG_PAGE = 100        # entries read per poll, newest first; a busy day is ~40
TOKEN_FIELDS = ("access_token", "id_token", "refresh_token")

# Schlage event code -> (event_type, method). Codes and wording are pyschlage's
# LOG_EVENT_TYPES (pyschlage/log.py, 2026.11.2). Anything not listed is stored as "other"
# with Schlage's own message, so nothing is lost if a new code shows up.
EVENTS: dict[int, tuple[str, str | None]] = {
    1: ("locked", "keypad"), 2: ("unlocked", "keypad"),
    3: ("locked", "thumbturn"), 4: ("unlocked", "thumbturn"),
    5: ("locked", "one_touch"),
    6: ("locked", "app"), 7: ("unlocked", "app"),
    8: ("locked", "auto"), 9: ("unlocked", "schedule"),
    10: ("jammed", None), 54: ("jammed", None), 55: ("jammed", None), 56: ("jammed", None),
    11: ("keypad_disabled", "keypad"),
    12: ("forced_entry", None),
    21: ("battery_low", None), 29: ("battery_low", None), 22: ("battery_replaced", None),
    25: ("locked", "remote"), 26: ("unlocked", "remote"),
    47: ("locked", "schedule"),
    52: ("unlocked", "apple"), 53: ("locked", "apple"),
    59: ("locked", "apple"), 60: ("unlocked", "apple"),
    64: ("locked", "keypad"), 65: ("locked", "app"), 66: ("locked", "fob"), 67: ("locked", "keypad"),
    68: ("unlocked", "button"), 69: ("locked", "button"), 70: ("unlocked", "lever"),
    71: ("door_opened", None), 72: ("door_closed", None),
    74: ("locked", "fob"), 75: ("unlocked", "fob"),
    76: ("unlocked", "key"),
    81: ("locked", "linked"), 82: ("unlocked", "linked"), 83: ("locked", "linked"),
}


def env(k: str, required: bool = True) -> str | None:
    v = os.environ.get(k)
    if required and not v:
        raise RuntimeError(f"{k} is not set")
    return v


def short(e: BaseException) -> str:
    return f"{type(e).__name__}: {e}"[:1000]


class AuthRejected(Exception):
    """Schlage refused the sign-in itself (wrong password, reset required, 2-step code)."""


# ── tokens at rest: AES-256-GCM, key from the LOCK_TOKEN_KEY secret (32 bytes, base64) ──
def _key() -> bytes:
    k = base64.b64decode(env("LOCK_TOKEN_KEY"))
    if len(k) != 32:
        raise RuntimeError("LOCK_TOKEN_KEY must be 32 bytes, base64")
    return k


def seal(tokens: dict) -> str:
    iv = os.urandom(12)
    return base64.b64encode(iv + AESGCM(_key()).encrypt(iv, json.dumps(tokens).encode(), None)).decode()


def unseal(b64: str) -> dict:
    raw = base64.b64decode(b64)
    return json.loads(AESGCM(_key()).decrypt(raw[:12], raw[12:], None))


def tokens_of(auth: Auth) -> dict:
    return {f: getattr(auth.cognito, f, None) for f in TOKEN_FIELDS}


# ── time: Schlage and SQL in UTC, Pulse in America/New_York minutes ─────────────────────
def utc(dt: datetime) -> datetime:
    # pyschlage documents created_at as UTC; treat a naive value as UTC too
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def et_parts(dt: datetime) -> tuple[str, int]:
    local = utc(dt).astimezone(ET)
    return local.date().isoformat(), local.hour * 60 + local.minute


def sql_utc(dt: datetime) -> datetime:
    return utc(dt).replace(tzinfo=None, microsecond=0)


# ── what one history entry becomes ───────────────────────────────────────────────────
def log_key(device_id: str, log) -> str:
    parts = [device_id, utc(log.created_at).isoformat(), str(log.event_code), str(log.action),
             log.access_code_id or "", log.accessor_id or ""]
    return hashlib.sha256("|".join(parts).encode()).hexdigest()


def classify(event_code: int) -> tuple[str, str | None]:
    return EVENTS.get(event_code, ("other", None))


def actor_for(log, code_name_by_id: dict[str, str | None], users: dict) -> str | None:
    if log.access_code_id and code_name_by_id.get(log.access_code_id):
        return code_name_by_id[log.access_code_id]
    if log.accessor_id and (u := users.get(log.accessor_id)) is not None and u.name:
        return u.name
    return None


def code_names(auth: Auth, lock) -> dict[str, str | None]:
    """Keypad code id -> the name it was given in the app. Read only (a GET); the response
    also holds each code's digits, which are dropped here and never stored or logged."""
    limit = access_code_limit(lock.device_type, lock.max_user_codes)
    rows = auth.request("get", f"devices/{lock.device_id}/storage/accesscode", params={"limit": limit}).json()
    return {r["accesscodeId"]: r.get("friendlyName") for r in rows if isinstance(r, dict) and r.get("accesscodeId")}


def store_map() -> dict[str, str]:
    """LOCK_DEVICE_STORES='{"<schlage device id>":"pines"}', written by setup.sh. Required:
    the account may also hold locks that aren't a store's (a home lock), and those are never
    read past their id."""
    raw = os.environ.get("LOCK_DEVICE_STORES") or "{}"
    m = json.loads(raw)
    bad = {d: s for d, s in m.items() if s not in STORES}
    if bad:
        raise RuntimeError(f"LOCK_DEVICE_STORES names unknown stores: {sorted(set(bad.values()))}")
    return m


def sign_in_and_list(user: str, password: str, saved: dict | None):
    """The account's locks, signing in as gently as possible: the saved tokens first (a
    refresh, not a sign-in), and the password only if Schlage no longer takes them."""
    if saved and saved.get("refresh_token"):
        auth = Auth(user, password)
        for f in TOKEN_FIELDS:
            setattr(auth.cognito, f, saved.get(f))
        try:
            return auth, Schlage(auth).locks()
        except NotAuthorizedError:
            pass                                    # refresh token expired or revoked
        except UnknownError as e:
            if e.status_code not in (401, 403):
                raise
    auth = Auth(user, password)
    try:
        return auth, Schlage(auth).locks()
    except NotAuthorizedError as e:
        raise AuthRejected(str(e)) from e
    except Exception as e:                          # pycognito raises its own MFA challenge types
        if "mfa" in type(e).__name__.lower() or "challenge" in type(e).__name__.lower():
            raise AuthRejected(f"Schlage asked for a 2-step code ({type(e).__name__}); the poller can't answer one") from e
        raise


def main() -> int:
    conn = pymssql.connect(
        server=env("AZURE_SQL_SERVER"), user=env("AZURE_SQL_USER"), password=env("AZURE_SQL_PASSWORD"),
        database=os.environ.get("AZURE_SQL_DATABASE", "master"),
        tds_version="7.4", autocommit=True, login_timeout=30, timeout=60)
    cur = conn.cursor(as_dict=True)
    now = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)

    def log_run(store=None, lock=None, ok=False, error=None):
        cur.execute(
            """INSERT INTO smoothieking.lock_poll_runs
                 (run_at, store, device_id, lock_name, is_locked, is_jammed, battery, connected, ok, error)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (now, store, getattr(lock, "device_id", None), getattr(lock, "name", None),
             None if lock is None or lock.is_locked is None else int(lock.is_locked),
             None if lock is None or lock.is_jammed is None else int(lock.is_jammed),
             getattr(lock, "battery_level", None),
             None if lock is None else int(bool(lock.connected)),
             int(ok), error))

    def save_auth(tokens: dict | None, failed_error: str | None = None):
        cur.execute(
            """MERGE smoothieking.lock_auth AS t USING (SELECT 1 AS id) AS s ON t.id = s.id
               WHEN MATCHED THEN UPDATE SET tokens_enc = %s, updated_at = %s,
                    auth_failed_at = %s, last_error = %s
               WHEN NOT MATCHED THEN INSERT (id, tokens_enc, updated_at, auth_failed_at, last_error)
                    VALUES (1, %s, %s, %s, %s);""",
            (seal(tokens) if tokens else None, now, now if failed_error else None, failed_error) * 2)

    try:
        # 1) the saved sign-in, unless Schlage rejected the password and nothing has changed since
        cur.execute("SELECT tokens_enc, auth_failed_at FROM smoothieking.lock_auth WHERE id = 1")
        row = cur.fetchone()
        if row and row["auth_failed_at"]:
            log_run(error="paused: Schlage rejected the sign-in. Run jobs/lock-poller/setup.sh to resume.")
            return 0
        saved = None
        if row and row["tokens_enc"]:
            try:
                saved = unseal(row["tokens_enc"])
            except Exception:  # noqa: BLE001 - sealed under an older LOCK_TOKEN_KEY: sign in afresh
                saved = None

        stores = store_map()
        if not stores:
            log_run(error="not set up: no lock is mapped to a store (LOCK_DEVICE_STORES). Run jobs/lock-poller/setup.sh.")
            return 0

        try:
            auth, locks = sign_in_and_list(env("SCHLAGE_USERNAME"), env("SCHLAGE_PASSWORD"), saved)
        except AuthRejected as e:
            save_auth(None, f"Schlage rejected the sign-in: {e}"[:1000])
            log_run(error=f"paused: Schlage rejected the sign-in ({e})"[:1000])
            return 1
        if tokens_of(auth) != saved:
            save_auth(tokens_of(auth))
            saved = tokens_of(auth)

        mine = [l for l in locks if l.device_id in stores]
        if not mine:
            log_run(error=f"none of the account's {len(locks)} locks is the one mapped in LOCK_DEVICE_STORES")
            return 1

        for lock in mine:
            store = stores[lock.device_id]
            try:
                # 2) the lock's own history, newest first; keep what isn't stored yet
                logs = lock.logs(limit=LOG_PAGE, sort_desc=True)
                keyed = {log_key(lock.device_id, lg): lg for lg in logs}
                have: set[str] = set()
                if keyed:
                    marks = ", ".join(["%s"] * len(keyed))
                    cur.execute(f"SELECT log_key FROM smoothieking.lock_events WHERE log_key IN ({marks})", tuple(keyed))
                    have = {r["log_key"] for r in cur.fetchall()}
                new = {k: lg for k, lg in keyed.items() if k not in have}

                names = code_names(auth, lock) if any(lg.access_code_id for lg in new.values()) else {}
                for k, lg in new.items():
                    event_type, method = classify(lg.event_code)
                    bdate, minute = et_parts(lg.created_at)
                    cur.execute(
                        """IF NOT EXISTS (SELECT 1 FROM smoothieking.lock_events WHERE log_key = %s)
                           INSERT INTO smoothieking.lock_events
                             (log_key, store, device_id, occurred_at, business_date, minute_of_day, event_code,
                              event_type, method, actor_name, message, access_code_id, accessor_id, first_seen)
                           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                        (k, k, store, lock.device_id, sql_utc(lg.created_at), bdate, minute, lg.event_code,
                         event_type, method, actor_for(lg, names, lock.users),
                         (lg.message or "Unknown")[:64], lg.access_code_id, lg.accessor_id, now))

                # 3) the state now, which is also this run's heartbeat
                log_run(store, lock, ok=True)
                print(f"{store}: {len(logs)} history entries read, {len(new)} new, "
                      f"locked={lock.is_locked} battery={lock.battery_level}")
            except (NotAuthorizedError, AuthRejected):
                raise
            except Exception as e:  # noqa: BLE001 - one lock's failure is logged, the run goes on
                log_run(store, lock, ok=False, error=short(e))

        # a token refreshed during the run is saved before we go
        if tokens_of(auth) != saved:
            save_auth(tokens_of(auth))
        return 0
    except Exception as e:  # noqa: BLE001 - the failure is the run's row; the job's log gets it too
        try:
            log_run(error=short(e))
        except Exception:  # noqa: BLE001
            pass
        print(short(e), file=sys.stderr)
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
