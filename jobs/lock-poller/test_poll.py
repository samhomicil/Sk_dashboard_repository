"""Offline tests for poll.py: no Schlage, no SQL. Run from this folder with the setup venv:

  .venv/bin/python -m unittest test_poll -v
"""

from __future__ import annotations

import base64
import json
import os
import re
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest import mock

os.environ.setdefault("LOCK_TOKEN_KEY", base64.b64encode(b"k" * 32).decode())

import poll  # noqa: E402
from pyschlage.exceptions import NotAuthorizedError  # noqa: E402
from pyschlage.log import LockLog  # noqa: E402


def entry(when: str, code: int, keypad: str | None = None, accessor: str | None = None) -> LockLog:
    """A history entry the way pyschlage parses Schlage's JSON."""
    msg = {"eventCode": code, "action": 1}
    if keypad:
        msg["keypadUuid"] = keypad
    if accessor:
        msg["accessorUuid"] = accessor
    return LockLog.from_json({"createdAt": when, "message": msg})


class FakeCursor:
    """Records every statement; answers the few SELECTs poll.py makes."""

    def __init__(self, auth_row=None, existing=()):
        self.calls: list[tuple[str, tuple]] = []
        self.auth_row = auth_row
        self.existing = set(existing)
        self._rows: list[dict] = []

    def execute(self, sql, params=()):
        n = len(re.findall(r"%s", sql))
        assert n == len(params), f"{n} placeholders, {len(params)} params in: {sql[:80]}"
        self.calls.append((" ".join(sql.split()), tuple(params)))
        if "FROM smoothieking.lock_auth" in sql:
            self._rows = [self.auth_row] if self.auth_row else []
        elif sql.lstrip().startswith("SELECT log_key"):
            self._rows = [{"log_key": k} for k in params if k in self.existing]
        else:
            self._rows = []

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return self._rows

    def of(self, table_verb: str):
        return [p for s, p in self.calls if table_verb in s]


class FakeConn:
    def __init__(self, cur):
        self.cur = cur

    def cursor(self, as_dict=False):
        return self.cur

    def close(self):
        pass


def fake_lock(logs, device_id="dev-pines", locked=True):
    lk = SimpleNamespace(
        device_id=device_id, name="Back Door", device_type="be459wifi", model_name="be459wb",
        max_user_codes=None, is_locked=locked, is_jammed=False, battery_level=81, connected=True,
        users={"u-1": SimpleNamespace(name="Sam Homicil")})
    lk.logs = mock.Mock(return_value=logs)
    return lk


ENV = {"AZURE_SQL_SERVER": "s", "AZURE_SQL_USER": "u", "AZURE_SQL_PASSWORD": "p",
       "SCHLAGE_USERNAME": "e@x", "SCHLAGE_PASSWORD": "pw",
       "LOCK_DEVICE_STORES": json.dumps({"dev-pines": "pines"})}


class Pure(unittest.TestCase):
    def test_classify(self):
        self.assertEqual(poll.classify(2), ("unlocked", "keypad"))
        self.assertEqual(poll.classify(3), ("locked", "thumbturn"))
        self.assertEqual(poll.classify(76), ("unlocked", "key"))
        self.assertEqual(poll.classify(999), ("other", None))
        self.assertTrue(all(len(t) <= 16 for t, _ in poll.EVENTS.values()))   # event_type varchar(16)

    def test_et_parts_follow_daylight_saving(self):
        # 2026-12-19 11:24 UTC = 6:24 AM EST; 2026-07-01 10:24 UTC = 6:24 AM EDT
        self.assertEqual(poll.et_parts(datetime(2026, 12, 19, 11, 24, tzinfo=timezone.utc)), ("2026-12-19", 384))
        self.assertEqual(poll.et_parts(datetime(2026, 7, 1, 10, 24, tzinfo=timezone.utc)), ("2026-07-01", 384))
        # 2:10 AM UTC on the 20th is 9:10 PM on the 19th in New York
        self.assertEqual(poll.et_parts(datetime(2026, 12, 20, 2, 10, tzinfo=timezone.utc)), ("2026-12-19", 1270))

    def test_log_key_is_stable_and_distinct(self):
        a = entry("2026-12-19T11:24:05Z", 2, keypad="k-1")
        self.assertEqual(poll.log_key("d", a), poll.log_key("d", entry("2026-12-19T11:24:05Z", 2, keypad="k-1")))
        self.assertNotEqual(poll.log_key("d", a), poll.log_key("d", entry("2026-12-19T11:24:05Z", 1, keypad="k-1")))

    def test_seal_round_trip(self):
        t = {"access_token": "a", "id_token": "i", "refresh_token": "r"}
        self.assertEqual(poll.unseal(poll.seal(t)), t)

    def test_code_names_keep_names_only(self):
        auth = mock.Mock()
        auth.request.return_value.json.return_value = [
            {"accesscodeId": "k-1", "friendlyName": "Maria", "accessCode": 4821},
            {"accesscodeId": "k-2", "friendlyName": "Isaac", "accessCode": 1934}]
        names = poll.code_names(auth, fake_lock([]))
        self.assertEqual(names, {"k-1": "Maria", "k-2": "Isaac"})
        self.assertNotIn("4821", json.dumps(names))
        method, path = auth.request.call_args.args
        self.assertEqual((method, path), ("get", "devices/dev-pines/storage/accesscode"))

    def test_actor(self):
        lk = fake_lock([])
        self.assertEqual(poll.actor_for(entry("2026-12-19T11:24:05Z", 2, keypad="k-1"), {"k-1": "Maria"}, lk.users), "Maria")
        self.assertEqual(poll.actor_for(entry("2026-12-19T11:24:05Z", 7, accessor="u-1"), {}, lk.users), "Sam Homicil")
        self.assertIsNone(poll.actor_for(entry("2026-12-19T11:24:05Z", 4), {}, lk.users))


class Run(unittest.TestCase):
    def run_main(self, cur, locks, sign_in=None):
        auth = SimpleNamespace(cognito=SimpleNamespace(access_token="A", id_token="I", refresh_token="R"))
        auth.request = mock.Mock()
        auth.request.return_value.json.return_value = [{"accesscodeId": "k-1", "friendlyName": "Maria", "accessCode": 4821}]
        with mock.patch.dict(os.environ, ENV), \
             mock.patch.object(poll.pymssql, "connect", return_value=FakeConn(cur)), \
             mock.patch.object(poll, "sign_in_and_list", sign_in or mock.Mock(return_value=(auth, locks))):
            return poll.main(), auth

    def test_new_entries_are_copied_with_names_and_times(self):
        logs = [entry("2026-12-19T11:24:05Z", 2, keypad="k-1"), entry("2026-12-19T11:30:00Z", 4)]
        cur = FakeCursor()
        rc, auth = self.run_main(cur, [fake_lock(logs), fake_lock([], device_id="home-lock")])
        self.assertEqual(rc, 0)
        inserts = cur.of("INSERT INTO smoothieking.lock_events")
        self.assertEqual(len(inserts), 2)
        first = inserts[0]
        self.assertEqual(first[2:4], ("pines", "dev-pines"))
        self.assertEqual(first[5:9], ("2026-12-19", 384, 2, "unlocked"))
        self.assertEqual(first[9:11], ("keypad", "Maria"))
        self.assertNotIn(4821, first)
        runs = cur.of("INSERT INTO smoothieking.lock_poll_runs")
        self.assertEqual(len(runs), 1)                      # the home lock is never touched
        self.assertEqual(runs[0][1:4], ("pines", "dev-pines", "Back Door"))
        self.assertEqual(runs[0][4], 1)                     # is_locked
        self.assertEqual(runs[0][8], 1)                     # ok
        self.assertTrue(cur.of("MERGE smoothieking.lock_auth"))   # first tokens saved

    def test_already_stored_entries_are_skipped_and_codes_not_read(self):
        logs = [entry("2026-12-19T11:24:05Z", 2, keypad="k-1")]
        cur = FakeCursor(existing={poll.log_key("dev-pines", logs[0])})
        _, auth = self.run_main(cur, [fake_lock(logs)])
        self.assertFalse(cur.of("INSERT INTO smoothieking.lock_events"))
        auth.request.assert_not_called()                   # no new keypad entry, so no code list read

    def test_paused_after_rejected_password(self):
        cur = FakeCursor(auth_row={"tokens_enc": None, "auth_failed_at": datetime(2026, 12, 19)})
        sign_in = mock.Mock()
        rc, _ = self.run_main(cur, [], sign_in=sign_in)
        self.assertEqual(rc, 0)
        sign_in.assert_not_called()
        self.assertIn("paused", cur.of("INSERT INTO smoothieking.lock_poll_runs")[0][-1])

    def test_rejected_password_pauses_the_poller(self):
        cur = FakeCursor()
        rc, _ = self.run_main(cur, [], sign_in=mock.Mock(side_effect=poll.AuthRejected("Incorrect username or password.")))
        self.assertEqual(rc, 1)
        merge = cur.of("MERGE smoothieking.lock_auth")[0]
        self.assertIsNone(merge[0])                         # tokens cleared
        self.assertIsNotNone(merge[2])                      # auth_failed_at set

    def test_one_lock_failing_is_logged_not_fatal(self):
        bad = fake_lock([])
        bad.logs.side_effect = RuntimeError("history unavailable")
        cur = FakeCursor()
        rc, _ = self.run_main(cur, [bad])
        self.assertEqual(rc, 0)
        run = cur.of("INSERT INTO smoothieking.lock_poll_runs")[0]
        self.assertEqual(run[8], 0)
        self.assertIn("history unavailable", run[9])


class SignIn(unittest.TestCase):
    def test_saved_tokens_first_then_password(self):
        calls = []

        class FakeSchlage:
            def __init__(self, auth):
                self.auth = auth

            def locks(self):
                calls.append(self.auth.cognito.refresh_token)
                if self.auth.cognito.refresh_token == "old":
                    raise NotAuthorizedError("Refresh Token has expired")
                return ["lock"]

        with mock.patch.object(poll, "Schlage", FakeSchlage):
            auth, locks = poll.sign_in_and_list("e@x", "pw", {"access_token": "a", "id_token": "i", "refresh_token": "old"})
        self.assertEqual(calls, ["old", None])              # refresh tried, then a fresh password sign-in
        self.assertEqual(locks, ["lock"])

    def test_wrong_password_is_auth_rejected(self):
        class FakeSchlage:
            def __init__(self, auth):
                pass

            def locks(self):
                raise NotAuthorizedError("Incorrect username or password.")

        with mock.patch.object(poll, "Schlage", FakeSchlage):
            with self.assertRaises(poll.AuthRejected):
                poll.sign_in_and_list("e@x", "pw", None)


if __name__ == "__main__":
    unittest.main()
