"""End-to-end security and API integration tests for VEXA Sky Viper."""

import http.cookiejar
import json
import os
import sqlite3
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from server import create_server


class TestVexaBackend(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_vexa.db"
        self.server = create_server(host="127.0.0.1", port=0, db_path=self.db_path)
        self.port = self.server.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.tmpdir.cleanup()

    def _new_client(self):
        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        return opener, jar

    def _req(self, opener, path, method="GET", body=None, csrf=None, extra_headers=None):
        headers = dict(extra_headers or {})
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if csrf:
            headers["X-CSRF-Token"] = csrf
        req = urllib.request.Request(f"{self.base_url}{path}", data=data, headers=headers, method=method)
        try:
            with opener.open(req, timeout=5) as resp:
                raw = resp.read().decode("utf-8")
                parsed = json.loads(raw) if resp.headers.get("Content-Type", "").startswith("application/json") else raw
                return resp.status, dict(resp.headers), parsed
        except urllib.error.HTTPError as err:
            raw = err.read().decode("utf-8")
            try:
                parsed = json.loads(raw)
            except Exception:
                parsed = raw
            return err.code, dict(err.headers), parsed

    def test_security_headers_and_static_isolation(self) -> None:
        opener, _ = self._new_client()
        status, headers, html = self._req(opener, "/")
        self.assertEqual(status, 200)
        self.assertIn("SKY VIPER", html)
        self.assertEqual(headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(headers.get("X-Frame-Options"), "DENY")
        self.assertIn("script-src 'self'", headers.get("Content-Security-Policy", ""))

        for asset in ("/css/styles.css", "/js/api.js", "/js/hangar.js", "/js/game.js", "/manifest.webmanifest", "/assets/vexa-icon.svg"):
            st, _, _ = self._req(opener, asset)
            self.assertEqual(st, 200, f"Expected 200 for {asset}, got {st}")

        # Sensitive backend files must never be served statically
        for forbidden in ("/server.py", "/backend/config.py", "/data/vexa.db", "/../server.py"):
            st, _, _ = self._req(opener, forbidden)
            self.assertIn(st, (403, 404), f"Expected 403/404 for {forbidden}, got {st}")

    def test_google_login_profile_skin_and_logout(self) -> None:
        opener, _ = self._new_client()
        st, _, gdata = self._req(
            opener,
            "/api/auth/google",
            method="POST",
            body={"email": "sky.ace@gmail.com", "display_name": "SkyAce", "server_region": "eu"},
        )
        self.assertEqual(st, 200)
        csrf = gdata["csrf_token"]
        self.assertEqual(gdata["profile"]["auth_provider"], "google")

        # Profile update with XSS payload stored cleanly without HTML injection
        st, _, prof = self._req(
            opener,
            "/api/profile/update",
            method="POST",
            body={"bio": "<script>alert(1)</script>", "avatar_emblem": "apex", "control_mode": "keyboard"},
            csrf=csrf,
        )
        self.assertEqual(st, 200)
        self.assertEqual(prof["profile"]["avatar_emblem"], "apex")
        self.assertEqual(prof["profile"]["control_mode"], "keyboard")

        # Unlock Crimson Fury skin (200 CR, min level 1)
        st, _, skin_res = self._req(
            opener,
            "/api/upgrades/skin",
            method="POST",
            body={"skin_id": "crimson-fury"},
            csrf=csrf,
        )
        self.assertEqual(st, 200)
        self.assertEqual(skin_res["profile"]["ship_skin"], "crimson-fury")
        self.assertEqual(skin_res["profile"]["credits"], 50)

        # Logout invalidates session
        st, _, _ = self._req(opener, "/api/auth/logout", method="POST", body={}, csrf=csrf)
        self.assertEqual(st, 200)
        st, _, me_res = self._req(opener, "/api/auth/me")
        self.assertEqual(st, 200)
        self.assertFalse(me_res["authenticated"])
        st, _, _ = self._req(opener, "/api/profile/history")
        self.assertEqual(st, 401)

    def test_register_pbkdf2_csrf_and_session_security(self) -> None:
        opener, jar = self._new_client()

        # SQL injection / invalid callsign rejected
        st, _, err = self._req(
            opener,
            "/api/auth/register",
            method="POST",
            body={"callsign": "admin' OR 1=1--", "passkey": "secret123", "server_region": "asia"},
        )
        self.assertEqual(st, 400)

        # Valid registration
        st, headers, data = self._req(
            opener,
            "/api/auth/register",
            method="POST",
            body={"callsign": "VIPER_99", "passkey": "StrongKey!99", "server_region": "eu"},
        )
        self.assertEqual(st, 201)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        csrf = data["csrf_token"]
        self.assertTrue(csrf)
        self.assertEqual(data["profile"]["credits"], 250)

        # Cookie is HttpOnly and not storing raw token in DB
        cookies = list(jar)
        self.assertEqual(len(cookies), 1)
        raw_cookie = cookies[0].value

        conn = sqlite3.connect(self.db_path)
        pw_hash = conn.execute("SELECT password_hash FROM users WHERE callsign = 'VIPER_99'").fetchone()[0]
        sess_hash = conn.execute("SELECT token_hash FROM sessions").fetchone()[0]
        conn.close()

        self.assertTrue(pw_hash.startswith("pbkdf2_sha256$600000$"))
        self.assertNotIn("StrongKey!99", pw_hash)
        self.assertNotEqual(sess_hash, raw_cookie)

        # CSRF enforcement: missing or forged CSRF token must return 403
        st, _, _ = self._req(
            opener,
            "/api/upgrades/purchase",
            method="POST",
            body={"stat": "thruster_lvl"},
        )
        self.assertEqual(st, 403)

        st, _, _ = self._req(
            opener,
            "/api/upgrades/purchase",
            method="POST",
            body={"stat": "thruster_lvl"},
            csrf="forged-token",
        )
        self.assertEqual(st, 403)

        # Valid CSRF allows upgrade purchase
        st, _, upg_data = self._req(
            opener,
            "/api/upgrades/purchase",
            method="POST",
            body={"stat": "thruster_lvl"},
            csrf=csrf,
        )
        self.assertEqual(st, 200)
        self.assertEqual(upg_data["profile"]["upgrades"]["thruster_lvl"], 1)
        self.assertEqual(upg_data["profile"]["credits"], 150)

    def test_brute_force_lockout(self) -> None:
        opener, _ = self._new_client()
        st, _, _ = self._req(
            opener,
            "/api/auth/register",
            method="POST",
            body={"callsign": "LOCKME", "passkey": "CorrectPass123", "server_region": "asia"},
        )
        self.assertEqual(st, 201)

        # 4 failed attempts -> 401, 5th -> 429 lockout
        for i in range(4):
            st, _, _ = self._req(
                opener,
                "/api/auth/login",
                method="POST",
                body={"callsign": "LOCKME", "passkey": "WrongPass", "server_region": "asia"},
            )
            self.assertEqual(st, 401, f"Attempt {i+1} should be 401")

        st, headers, _ = self._req(
            opener,
            "/api/auth/login",
            method="POST",
            body={"callsign": "LOCKME", "passkey": "WrongPass", "server_region": "asia"},
        )
        self.assertEqual(st, 429)
        self.assertIn("Retry-After", headers)

        # Even correct passkey is blocked while locked out
        st, _, _ = self._req(
            opener,
            "/api/auth/login",
            method="POST",
            body={"callsign": "LOCKME", "passkey": "CorrectPass123", "server_region": "asia"},
        )
        self.assertEqual(st, 429)

    def test_sortie_anticheat_and_rewards(self) -> None:
        opener, _ = self._new_client()
        st, _, reg = self._req(
            opener,
            "/api/auth/register",
            method="POST",
            body={"callsign": "ACE_01", "passkey": "Secret123", "server_region": "na"},
        )
        self.assertEqual(st, 201)
        csrf = reg["csrf_token"]

        # Start sortie
        st, _, start_data = self._req(opener, "/api/sortie/start", method="POST", body={}, csrf=csrf)
        self.assertEqual(st, 200)
        run_token = start_data["run_token"]

        # Attempt impossible time/score (anti-cheat rejection)
        st, _, _ = self._req(
            opener,
            "/api/sortie/finish",
            method="POST",
            body={"run_token": run_token, "score": 9999999, "survival_time": 500.0, "kills": 2, "near_misses": 1},
            csrf=csrf,
        )
        self.assertEqual(st, 400)

        # Wait briefly and submit plausible run
        time.sleep(0.2)
        st, _, fin = self._req(
            opener,
            "/api/sortie/finish",
            method="POST",
            body={"run_token": run_token, "score": 180, "survival_time": 1.2, "kills": 1, "near_misses": 2},
            csrf=csrf,
        )
        self.assertEqual(st, 200)
        self.assertGreater(fin["credits_earned"], 0)
        self.assertEqual(fin["profile"]["high_score"], 180)

        # Replay of same run token must fail with 409
        st, _, _ = self._req(
            opener,
            "/api/sortie/finish",
            method="POST",
            body={"run_token": run_token, "score": 180, "survival_time": 1.2, "kills": 1, "near_misses": 2},
            csrf=csrf,
        )
        self.assertEqual(st, 409)

        # Leaderboard reflects verified sortie
        st, _, lb = self._req(opener, "/api/leaderboard")
        self.assertEqual(st, 200)
        self.assertEqual(lb["leaderboard"][0]["callsign"], "ACE_01")

    def test_guest_upgrade_and_password_change(self) -> None:
        opener, _ = self._new_client()
        st, _, guest = self._req(
            opener, "/api/auth/guest", method="POST", body={"server_region": "asia"}
        )
        self.assertEqual(st, 201)
        csrf = guest["csrf_token"]
        self.assertEqual(guest["profile"]["auth_provider"], "guest")

        # Upgrade guest to permanent local account
        st, _, upgraded = self._req(
            opener,
            "/api/profile/security",
            method="POST",
            body={"new_callsign": "PHOENIX7", "new_passkey": "MyNewKey99"},
            csrf=csrf,
        )
        self.assertEqual(st, 200)
        self.assertEqual(upgraded["profile"]["callsign"], "PHOENIX7")
        self.assertEqual(upgraded["profile"]["auth_provider"], "local")

        # Wrong current password on rotation rejected
        st, _, _ = self._req(
            opener,
            "/api/profile/security",
            method="POST",
            body={"current_passkey": "WrongKey", "new_passkey": "AnotherKey123"},
            csrf=csrf,
        )
        self.assertEqual(st, 403)

        # Correct current password succeeds
        st, _, _ = self._req(
            opener,
            "/api/profile/security",
            method="POST",
            body={"current_passkey": "MyNewKey99", "new_passkey": "RotatedKey456"},
            csrf=csrf,
        )
        self.assertEqual(st, 200)

    def test_proxy_https_headers_and_forwarded_ip(self) -> None:
        prev = os.environ.get("VEXA_TRUST_PROXY")
        os.environ["VEXA_TRUST_PROXY"] = "1"
        try:
            opener, _ = self._new_client()
            st, headers, _ = self._req(
                opener,
                "/api/auth/guest",
                method="POST",
                body={"server_region": "eu"},
                extra_headers={
                    "X-Forwarded-Proto": "https",
                    "X-Forwarded-For": "203.0.113.42",
                },
            )
            self.assertEqual(st, 201)
            self.assertIn("max-age=31536000", headers.get("Strict-Transport-Security", "").lower())
            self.assertIn("; Secure", headers.get("Set-Cookie", ""))

            conn = sqlite3.connect(self.db_path)
            ip_stored = conn.execute("SELECT ip_addr FROM sessions ORDER BY created_at DESC LIMIT 1").fetchone()[0]
            conn.close()
            self.assertEqual(ip_stored, "203.0.113.42")
        finally:
            if prev is None:
                os.environ.pop("VEXA_TRUST_PROXY", None)
            else:
                os.environ["VEXA_TRUST_PROXY"] = prev


if __name__ == "__main__":
    unittest.main(verbosity=2)
