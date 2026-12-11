"""SQLite persistence, atomic upgrade transactions, and anti-cheat sortie verification."""

import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from backend.config import (
    CONTROL_MODES,
    DATA_DIR,
    DB_PATH,
    EMBLEM_CATALOG,
    SERVER_REGIONS,
    SESSION_TTL_SECONDS,
    SKIN_CATALOG,
    STARTER_CREDITS,
    UPGRADE_SPECS,
    calculate_level,
    compute_combat_stats,
)
from backend.security import (
    generate_session_tokens,
    hash_password,
    hash_token,
    sanitize_bio,
    validate_callsign,
    validate_email,
    validate_passkey,
    verify_password,
)


class AppError(Exception):
    """Domain error mapped to clean HTTP status codes."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


class Database:
    """Thread-safe SQLite data access layer using per-operation connections in WAL mode."""

    def __init__(self, db_path: Path = DB_PATH) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @contextmanager
    def _conn(self, write: bool = False):
        conn = sqlite3.connect(self.db_path, timeout=10.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        try:
            if write:
                conn.execute("BEGIN IMMEDIATE;")
            yield conn
            if write and conn.in_transaction:
                conn.execute("COMMIT;")
        except Exception:
            if write and conn.in_transaction:
                try:
                    conn.execute("ROLLBACK;")
                except sqlite3.Error:
                    pass
            raise
        finally:
            conn.close()

    def _init_schema(self) -> None:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        with self._conn(write=False) as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    callsign TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    email TEXT UNIQUE COLLATE NOCASE,
                    auth_provider TEXT NOT NULL CHECK (auth_provider IN ('local', 'google', 'guest')),
                    password_hash TEXT,
                    role TEXT NOT NULL DEFAULT 'pilot' CHECK (role IN ('pilot', 'guest')),
                    bio TEXT NOT NULL DEFAULT 'Ready for intercept.',
                    avatar_emblem TEXT NOT NULL DEFAULT 'viper',
                    server_region TEXT NOT NULL DEFAULT 'asia',
                    credits INTEGER NOT NULL DEFAULT 250 CHECK (credits >= 0),
                    xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
                    high_score INTEGER NOT NULL DEFAULT 0 CHECK (high_score >= 0),
                    best_time REAL NOT NULL DEFAULT 0.0 CHECK (best_time >= 0.0),
                    total_sorties INTEGER NOT NULL DEFAULT 0 CHECK (total_sorties >= 0),
                    total_kills INTEGER NOT NULL DEFAULT 0 CHECK (total_kills >= 0),
                    total_near_misses INTEGER NOT NULL DEFAULT 0 CHECK (total_near_misses >= 0),
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS upgrades (
                    user_id INTEGER PRIMARY KEY,
                    thruster_lvl INTEGER NOT NULL DEFAULT 0 CHECK (thruster_lvl BETWEEN 0 AND 5),
                    flare_cooldown_lvl INTEGER NOT NULL DEFAULT 0 CHECK (flare_cooldown_lvl BETWEEN 0 AND 5),
                    aegis_lvl INTEGER NOT NULL DEFAULT 0 CHECK (aegis_lvl BETWEEN 0 AND 5),
                    emp_amp_lvl INTEGER NOT NULL DEFAULT 0 CHECK (emp_amp_lvl BETWEEN 0 AND 5),
                    bounty_lvl INTEGER NOT NULL DEFAULT 0 CHECK (bounty_lvl BETWEEN 0 AND 5),
                    ship_skin TEXT NOT NULL DEFAULT 'viper-cyan',
                    control_mode TEXT NOT NULL DEFAULT 'auto',
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS user_skins (
                    user_id INTEGER NOT NULL,
                    skin_id TEXT NOT NULL,
                    unlocked_at INTEGER NOT NULL,
                    PRIMARY KEY (user_id, skin_id),
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    csrf_token TEXT NOT NULL,
                    expires_at INTEGER NOT NULL,
                    ip_addr TEXT NOT NULL DEFAULT '',
                    user_agent TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS sortie_runs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    run_token_hash TEXT NOT NULL UNIQUE,
                    started_at REAL NOT NULL,
                    finished_at REAL,
                    score INTEGER NOT NULL DEFAULT 0,
                    survival_time REAL NOT NULL DEFAULT 0.0,
                    kills INTEGER NOT NULL DEFAULT 0,
                    near_misses INTEGER NOT NULL DEFAULT 0,
                    credits_earned INTEGER NOT NULL DEFAULT 0,
                    xp_earned INTEGER NOT NULL DEFAULT 0,
                    verified INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
                CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);
                CREATE INDEX IF NOT EXISTS idx_runs_user ON sortie_runs(user_id, id DESC);
                CREATE INDEX IF NOT EXISTS idx_users_highscore ON users(high_score DESC);
                """
            )

    def _build_profile(self, conn: sqlite3.Connection, user_id: int) -> dict:
        user = conn.execute(
            """
            SELECT id, callsign, email, auth_provider, role, bio, avatar_emblem,
                   server_region, credits, xp, high_score, best_time,
                   total_sorties, total_kills, total_near_misses, created_at
            FROM users WHERE id = ?
            """,
            (user_id,),
        ).fetchone()
        if not user:
            raise AppError("Pilot account not found.", 404)

        upg = conn.execute(
            """
            SELECT thruster_lvl, flare_cooldown_lvl, aegis_lvl, emp_amp_lvl,
                   bounty_lvl, ship_skin, control_mode
            FROM upgrades WHERE user_id = ?
            """,
            (user_id,),
        ).fetchone()
        if not upg:
            raise AppError("Upgrade profile missing.", 500)

        skins_rows = conn.execute(
            "SELECT skin_id FROM user_skins WHERE user_id = ?", (user_id,)
        ).fetchall()
        unlocked_skins = [r["skin_id"] for r in skins_rows]

        upgrades_dict = {
            "thruster_lvl": upg["thruster_lvl"],
            "flare_cooldown_lvl": upg["flare_cooldown_lvl"],
            "aegis_lvl": upg["aegis_lvl"],
            "emp_amp_lvl": upg["emp_amp_lvl"],
            "bounty_lvl": upg["bounty_lvl"],
        }
        level_info = calculate_level(user["xp"])
        combat_stats = compute_combat_stats(upgrades_dict)

        return {
            "id": user["id"],
            "callsign": user["callsign"],
            "email": user["email"],
            "auth_provider": user["auth_provider"],
            "role": user["role"],
            "bio": user["bio"],
            "avatar_emblem": user["avatar_emblem"],
            "server_region": user["server_region"],
            "credits": user["credits"],
            "xp": user["xp"],
            "level": level_info["level"],
            "rank": level_info["rank"],
            "xp_into_level": level_info["xp_into_level"],
            "xp_for_next": level_info["xp_for_next"],
            "high_score": user["high_score"],
            "best_time": round(float(user["best_time"]), 1),
            "total_sorties": user["total_sorties"],
            "total_kills": user["total_kills"],
            "total_near_misses": user["total_near_misses"],
            "upgrades": upgrades_dict,
            "ship_skin": upg["ship_skin"],
            "control_mode": upg["control_mode"],
            "unlocked_skins": unlocked_skins,
            "combat_stats": combat_stats,
        }

    def _create_session(
        self, conn: sqlite3.Connection, user_id: int, ip_addr: str, user_agent: str
    ) -> tuple[str, str, int]:
        now = int(time.time())
        conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
        raw_token, token_hash, csrf_token = generate_session_tokens()
        expires_at = now + SESSION_TTL_SECONDS
        conn.execute(
            """
            INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at, ip_addr, user_agent, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (token_hash, user_id, csrf_token, expires_at, ip_addr[:64], user_agent[:180], now),
        )
        return raw_token, csrf_token, expires_at

    def _init_user_records(
        self,
        conn: sqlite3.Connection,
        callsign: str,
        auth_provider: str,
        password_hash: str | None,
        role: str,
        server_region: str,
        email: str | None = None,
    ) -> int:
        now = int(time.time())
        region = server_region if server_region in SERVER_REGIONS else "asia"
        cur = conn.execute(
            """
            INSERT INTO users (
                callsign, email, auth_provider, password_hash, role,
                server_region, credits, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (callsign, email, auth_provider, password_hash, role, region, STARTER_CREDITS, now, now),
        )
        user_id = cur.lastrowid
        conn.execute("INSERT INTO upgrades (user_id) VALUES (?)", (user_id,))
        conn.execute(
            "INSERT INTO user_skins (user_id, skin_id, unlocked_at) VALUES (?, 'viper-cyan', ?)",
            (user_id, now),
        )
        return int(user_id)

    def register_local(
        self, callsign: str, passkey: str, server_region: str, ip_addr: str, user_agent: str
    ) -> dict:
        ok, clean_callsign = validate_callsign(callsign)
        if not ok:
            raise AppError(clean_callsign, 400)
        ok_pw, clean_pw = validate_passkey(passkey)
        if not ok_pw:
            raise AppError(clean_pw, 400)

        pw_hash = hash_password(clean_pw)
        with self._conn(write=True) as conn:
            existing = conn.execute(
                "SELECT id FROM users WHERE callsign = ?", (clean_callsign,)
            ).fetchone()
            if existing:
                raise AppError("Callsign already registered. Please sign in.", 409)

            user_id = self._init_user_records(
                conn,
                callsign=clean_callsign,
                auth_provider="local",
                password_hash=pw_hash,
                role="pilot",
                server_region=server_region,
            )
            raw_token, csrf_token, _ = self._create_session(conn, user_id, ip_addr, user_agent)
            profile = self._build_profile(conn, user_id)

        return {"session_token": raw_token, "csrf_token": csrf_token, "profile": profile}

    def login_local(
        self, callsign: str, passkey: str, server_region: str, ip_addr: str, user_agent: str
    ) -> dict:
        ok, clean_callsign = validate_callsign(callsign)
        if not ok or not isinstance(passkey, str) or not passkey:
            raise AppError("Invalid callsign or access key.", 401)

        with self._conn(write=True) as conn:
            row = conn.execute(
                "SELECT id, password_hash, auth_provider FROM users WHERE callsign = ?",
                (clean_callsign,),
            ).fetchone()

            stored_hash = row["password_hash"] if row else None
            if not verify_password(passkey, stored_hash):
                raise AppError("Invalid callsign or access key.", 401)

            user_id = row["id"]
            if server_region in SERVER_REGIONS:
                conn.execute(
                    "UPDATE users SET server_region = ?, updated_at = ? WHERE id = ?",
                    (server_region, int(time.time()), user_id),
                )
            raw_token, csrf_token, _ = self._create_session(conn, user_id, ip_addr, user_agent)
            profile = self._build_profile(conn, user_id)

        return {"session_token": raw_token, "csrf_token": csrf_token, "profile": profile}

    def login_google(
        self, email: str, display_name: str, server_region: str, ip_addr: str, user_agent: str
    ) -> dict:
        ok, clean_email = validate_email(email)
        if not ok:
            raise AppError(clean_email, 400)

        with self._conn(write=True) as conn:
            row = conn.execute(
                "SELECT id, auth_provider FROM users WHERE email = ?", (clean_email,)
            ).fetchone()

            if row:
                if row["auth_provider"] != "google":
                    raise AppError(
                        "An account with this email uses password authentication.", 409
                    )
                user_id = row["id"]
                if server_region in SERVER_REGIONS:
                    conn.execute(
                        "UPDATE users SET server_region = ?, updated_at = ? WHERE id = ?",
                        (server_region, int(time.time()), user_id),
                    )
            else:
                base = re.sub(r"[^A-Za-z0-9_-]", "", (display_name or clean_email.split("@")[0]))
                if len(base) < 3:
                    base = "VIPER"
                base = base[:12].upper()
                candidate = base
                suffix = 1
                while conn.execute(
                    "SELECT 1 FROM users WHERE callsign = ?", (candidate,)
                ).fetchone():
                    candidate = f"{base[:10]}-{suffix}"
                    suffix += 1
                user_id = self._init_user_records(
                    conn,
                    callsign=candidate,
                    auth_provider="google",
                    password_hash=None,
                    role="pilot",
                    server_region=server_region,
                    email=clean_email,
                )

            raw_token, csrf_token, _ = self._create_session(conn, user_id, ip_addr, user_agent)
            profile = self._build_profile(conn, user_id)

        return {"session_token": raw_token, "csrf_token": csrf_token, "profile": profile}

    def login_guest(self, server_region: str, ip_addr: str, user_agent: str) -> dict:
        with self._conn(write=True) as conn:
            for _ in range(10):
                candidate = f"GUEST-{secrets.randbelow(9000) + 1000}"
                if not conn.execute(
                    "SELECT 1 FROM users WHERE callsign = ?", (candidate,)
                ).fetchone():
                    break
            else:
                raise AppError("Unable to allocate guest callsign.", 500)

            user_id = self._init_user_records(
                conn,
                callsign=candidate,
                auth_provider="guest",
                password_hash=None,
                role="guest",
                server_region=server_region,
            )
            raw_token, csrf_token, _ = self._create_session(conn, user_id, ip_addr, user_agent)
            profile = self._build_profile(conn, user_id)

        return {"session_token": raw_token, "csrf_token": csrf_token, "profile": profile}

    def get_session(self, raw_session_token: str | None) -> dict | None:
        if not raw_session_token:
            return None
        token_hash = hash_token(raw_session_token)
        now = int(time.time())
        with self._conn(write=False) as conn:
            sess = conn.execute(
                "SELECT token_hash, user_id, csrf_token, expires_at FROM sessions WHERE token_hash = ?",
                (token_hash,),
            ).fetchone()
            if not sess or sess["expires_at"] < now:
                return None
            profile = self._build_profile(conn, sess["user_id"])
            return {
                "token_hash": sess["token_hash"],
                "user_id": sess["user_id"],
                "csrf_token": sess["csrf_token"],
                "profile": profile,
            }

    def logout_session(self, raw_session_token: str | None) -> None:
        if not raw_session_token:
            return
        token_hash = hash_token(raw_session_token)
        with self._conn(write=True) as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))

    def update_profile(self, user_id: int, payload: dict) -> dict:
        with self._conn(write=True) as conn:
            user = conn.execute(
                "SELECT id, callsign, bio, avatar_emblem, server_region FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if not user:
                raise AppError("Pilot not found.", 404)

            new_callsign = user["callsign"]
            if "callsign" in payload and payload["callsign"] is not None:
                ok, cleaned = validate_callsign(str(payload["callsign"]))
                if not ok:
                    raise AppError(cleaned, 400)
                if cleaned.lower() != user["callsign"].lower():
                    taken = conn.execute(
                        "SELECT id FROM users WHERE callsign = ? AND id != ?",
                        (cleaned, user_id),
                    ).fetchone()
                    if taken:
                        raise AppError("Callsign already in use by another pilot.", 409)
                    new_callsign = cleaned

            new_bio = (
                sanitize_bio(payload["bio"])
                if "bio" in payload and payload["bio"] is not None
                else user["bio"]
            )

            new_emblem = user["avatar_emblem"]
            if "avatar_emblem" in payload and payload["avatar_emblem"] is not None:
                em = str(payload["avatar_emblem"])
                if em not in EMBLEM_CATALOG:
                    raise AppError("Invalid squadron emblem.", 400)
                new_emblem = em

            new_region = user["server_region"]
            if "server_region" in payload and payload["server_region"] is not None:
                rg = str(payload["server_region"])
                if rg not in SERVER_REGIONS:
                    raise AppError("Invalid server region.", 400)
                new_region = rg

            conn.execute(
                """
                UPDATE users
                SET callsign = ?, bio = ?, avatar_emblem = ?, server_region = ?, updated_at = ?
                WHERE id = ?
                """,
                (new_callsign, new_bio, new_emblem, new_region, int(time.time()), user_id),
            )

            if "control_mode" in payload and payload["control_mode"] is not None:
                cm = str(payload["control_mode"])
                if cm not in CONTROL_MODES:
                    raise AppError("Invalid control mode.", 400)
                conn.execute(
                    "UPDATE upgrades SET control_mode = ? WHERE user_id = ?",
                    (cm, user_id),
                )

            return self._build_profile(conn, user_id)

    def change_passkey(
        self, user_id: int, current_passkey: str | None, new_passkey: str, new_callsign: str | None = None
    ) -> dict:
        ok_new, clean_new = validate_passkey(new_passkey)
        if not ok_new:
            raise AppError(clean_new, 400)

        with self._conn(write=True) as conn:
            user = conn.execute(
                "SELECT id, callsign, auth_provider, password_hash, role FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if not user:
                raise AppError("Pilot not found.", 404)

            if user["auth_provider"] == "local":
                if not verify_password(current_passkey or "", user["password_hash"]):
                    raise AppError("Current access key is incorrect.", 403)

            target_callsign = user["callsign"]
            if new_callsign:
                ok_cs, clean_cs = validate_callsign(new_callsign)
                if not ok_cs:
                    raise AppError(clean_cs, 400)
                if clean_cs.lower() != user["callsign"].lower():
                    if conn.execute(
                        "SELECT 1 FROM users WHERE callsign = ? AND id != ?",
                        (clean_cs, user_id),
                    ).fetchone():
                        raise AppError("Callsign already taken.", 409)
                    target_callsign = clean_cs

            pw_hash = hash_password(clean_new)
            conn.execute(
                """
                UPDATE users
                SET callsign = ?, password_hash = ?, auth_provider = 'local', role = 'pilot', updated_at = ?
                WHERE id = ?
                """,
                (target_callsign, pw_hash, int(time.time()), user_id),
            )
            return self._build_profile(conn, user_id)

    def purchase_upgrade(self, user_id: int, stat: str) -> dict:
        if stat not in UPGRADE_SPECS:
            raise AppError("Unknown upgrade subsystem.", 400)
        spec = UPGRADE_SPECS[stat]

        with self._conn(write=True) as conn:
            user = conn.execute(
                "SELECT credits FROM users WHERE id = ?", (user_id,)
            ).fetchone()
            upg = conn.execute(
                f"SELECT {stat} FROM upgrades WHERE user_id = ?", (user_id,)
            ).fetchone()
            if not user or not upg:
                raise AppError("Pilot not found.", 404)

            current_lvl = int(upg[stat])
            if current_lvl >= spec["max_level"]:
                raise AppError(f"{spec['name']} is already at max level.", 400)

            cost = int(spec["costs"][current_lvl])
            if int(user["credits"]) < cost:
                raise AppError(
                    f"Insufficient Credits. Need {cost} CR (you have {user['credits']} CR).",
                    400,
                )

            conn.execute(
                "UPDATE users SET credits = credits - ?, updated_at = ? WHERE id = ?",
                (cost, int(time.time()), user_id),
            )
            conn.execute(
                f"UPDATE upgrades SET {stat} = {stat} + 1 WHERE user_id = ?",
                (user_id,),
            )
            return self._build_profile(conn, user_id)

    def select_or_unlock_skin(self, user_id: int, skin_id: str) -> dict:
        if skin_id not in SKIN_CATALOG:
            raise AppError("Unknown aircraft livery.", 400)
        skin = SKIN_CATALOG[skin_id]

        with self._conn(write=True) as conn:
            user = conn.execute(
                "SELECT credits, xp FROM users WHERE id = ?", (user_id,)
            ).fetchone()
            if not user:
                raise AppError("Pilot not found.", 404)

            owned = conn.execute(
                "SELECT 1 FROM user_skins WHERE user_id = ? AND skin_id = ?",
                (user_id, skin_id),
            ).fetchone()

            if not owned:
                level = calculate_level(user["xp"])["level"]
                if level < skin["min_level"]:
                    raise AppError(
                        f"{skin['name']} requires Pilot Level {skin['min_level']}.", 400
                    )
                if int(user["credits"]) < skin["cost"]:
                    raise AppError(
                        f"Need {skin['cost']} CR to unlock {skin['name']}.", 400
                    )
                now = int(time.time())
                conn.execute(
                    "UPDATE users SET credits = credits - ?, updated_at = ? WHERE id = ?",
                    (skin["cost"], now, user_id),
                )
                conn.execute(
                    "INSERT INTO user_skins (user_id, skin_id, unlocked_at) VALUES (?, ?, ?)",
                    (user_id, skin_id, now),
                )

            conn.execute(
                "UPDATE upgrades SET ship_skin = ? WHERE user_id = ?",
                (skin_id, user_id),
            )
            return self._build_profile(conn, user_id)

    def start_sortie(self, user_id: int) -> dict:
        raw_run_token = secrets.token_urlsafe(24)
        run_hash = hash_token(raw_run_token)
        now = time.time()
        with self._conn(write=True) as conn:
            # Close out abandoned runs older than 2 hours for cleanliness
            conn.execute(
                "DELETE FROM sortie_runs WHERE user_id = ? AND finished_at IS NULL AND started_at < ?",
                (user_id, now - 7200),
            )
            conn.execute(
                "INSERT INTO sortie_runs (user_id, run_token_hash, started_at) VALUES (?, ?, ?)",
                (user_id, run_hash, now),
            )
            profile = self._build_profile(conn, user_id)
        return {"run_token": raw_run_token, "combat_stats": profile["combat_stats"]}

    def finish_sortie(
        self, user_id: int, run_token: str, score: int, survival_time: float, kills: int, near_misses: int
    ) -> dict:
        if not isinstance(run_token, str) or len(run_token) < 16:
            raise AppError("Invalid sortie run token.", 400)

        try:
            score_val = int(score)
            time_val = float(survival_time)
            kills_val = int(kills)
            near_val = int(near_misses)
        except (TypeError, ValueError):
            raise AppError("Malformed sortie telemetry.", 400)

        if score_val < 0 or time_val < 0 or kills_val < 0 or near_val < 0:
            raise AppError("Negative telemetry values are rejected.", 400)

        run_hash = hash_token(run_token)
        now = time.time()

        with self._conn(write=True) as conn:
            run = conn.execute(
                """
                SELECT id, started_at, finished_at
                FROM sortie_runs
                WHERE user_id = ? AND run_token_hash = ?
                """,
                (user_id, run_hash),
            ).fetchone()
            if not run:
                raise AppError("Sortie run token not found.", 404)
            if run["finished_at"] is not None:
                raise AppError("Sortie run already finalized.", 409)

            elapsed_wall = max(0.0, now - float(run["started_at"]))
            # Anti-cheat plausibility checks
            if time_val > elapsed_wall + 4.0:
                raise AppError("Telemetry time exceeds elapsed sortie duration.", 400)
            if time_val > 7200:
                raise AppError("Sortie duration out of bounds.", 400)

            upg = conn.execute(
                "SELECT bounty_lvl FROM upgrades WHERE user_id = ?", (user_id,)
            ).fetchone()
            bounty_lvl = int(upg["bounty_lvl"]) if upg else 0
            bounty_mult = 1.0 + bounty_lvl * 0.15

            # Generous upper bound for max theoretical score (max 5x mult * bounty * time/kills/grazes)
            max_kills_plausible = int(time_val * 3.5) + 12
            max_near_plausible = int(time_val * 6.0) + 20
            if kills_val > max_kills_plausible or near_val > max_near_plausible:
                raise AppError("Telemetry event count exceeds plausible bounds.", 400)

            max_score_plausible = int(
                (
                    (20 + time_val * 2.0) * time_val * 5.0
                    + kills_val * 1300
                    + near_val * 300
                )
                * bounty_mult
                + 600
            )
            if score_val > max_score_plausible:
                raise AppError("Submitted score fails server verification.", 400)

            credits_earned = max(
                10,
                int(round((time_val * 3.2 + kills_val * 22 + near_val * 7) * bounty_mult)),
            )
            xp_earned = max(
                15,
                int(round(time_val * 4.5 + kills_val * 28 + near_val * 9)),
            )

            user_before = conn.execute(
                "SELECT xp, high_score, best_time FROM users WHERE id = ?", (user_id,)
            ).fetchone()
            prev_level = calculate_level(user_before["xp"])["level"]
            is_new_best = score_val > int(user_before["high_score"])

            conn.execute(
                """
                UPDATE sortie_runs
                SET finished_at = ?, score = ?, survival_time = ?, kills = ?,
                    near_misses = ?, credits_earned = ?, xp_earned = ?, verified = 1
                WHERE id = ?
                """,
                (now, score_val, round(time_val, 2), kills_val, near_val, credits_earned, xp_earned, run["id"]),
            )
            conn.execute(
                """
                UPDATE users
                SET credits = credits + ?,
                    xp = xp + ?,
                    high_score = MAX(high_score, ?),
                    best_time = MAX(best_time, ?),
                    total_sorties = total_sorties + 1,
                    total_kills = total_kills + ?,
                    total_near_misses = total_near_misses + ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    credits_earned,
                    xp_earned,
                    score_val,
                    round(time_val, 2),
                    kills_val,
                    near_val,
                    int(now),
                    user_id,
                ),
            )

            profile = self._build_profile(conn, user_id)

        return {
            "credits_earned": credits_earned,
            "xp_earned": xp_earned,
            "leveled_up": profile["level"] > prev_level,
            "is_new_best": is_new_best,
            "profile": profile,
        }

    def get_sortie_history(self, user_id: int, limit: int = 8) -> list[dict]:
        with self._conn(write=False) as conn:
            rows = conn.execute(
                """
                SELECT id, score, survival_time, kills, near_misses, credits_earned, xp_earned, finished_at
                FROM sortie_runs
                WHERE user_id = ? AND verified = 1
                ORDER BY id DESC
                LIMIT ?
                """,
                (user_id, max(1, min(25, int(limit)))),
            ).fetchall()
            return [
                {
                    "id": r["id"],
                    "score": r["score"],
                    "survival_time": round(float(r["survival_time"]), 1),
                    "kills": r["kills"],
                    "near_misses": r["near_misses"],
                    "credits_earned": r["credits_earned"],
                    "xp_earned": r["xp_earned"],
                    "finished_at": int(r["finished_at"] or 0),
                }
                for r in rows
            ]

    def get_leaderboard(self, limit: int = 12) -> list[dict]:
        with self._conn(write=False) as conn:
            rows = conn.execute(
                """
                SELECT u.callsign, u.xp, u.high_score, u.best_time, u.total_kills,
                       u.avatar_emblem, upg.ship_skin
                FROM users u
                JOIN upgrades upg ON upg.user_id = u.id
                WHERE u.total_sorties > 0
                ORDER BY u.high_score DESC, u.best_time DESC
                LIMIT ?
                """,
                (max(1, min(50, int(limit))),),
            ).fetchall()
            return [
                {
                    "rank": idx + 1,
                    "callsign": r["callsign"],
                    "level": calculate_level(r["xp"])["level"],
                    "title": calculate_level(r["xp"])["rank"],
                    "high_score": r["high_score"],
                    "best_time": round(float(r["best_time"]), 1),
                    "total_kills": r["total_kills"],
                    "avatar_emblem": r["avatar_emblem"],
                    "ship_skin": r["ship_skin"],
                }
                for idx, r in enumerate(rows)
            ]
