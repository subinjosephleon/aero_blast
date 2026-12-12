"""VEXA Sky Viper secure HTTP server, REST API, and static file host."""

import ipaddress
import json
import mimetypes
import os
import sys
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from backend.config import (
    BASE_DIR,
    DB_PATH,
    EMBLEM_CATALOG,
    SESSION_COOKIE_NAME,
    SESSION_TTL_SECONDS,
    SKIN_CATALOG,
    UPGRADE_SPECS,
)
from backend.database import AppError, Database
from backend.security import SECURITY_HEADERS, SecurityRateLimiter, verify_csrf

MAX_BODY_BYTES = 32 * 1024
ALLOWED_STATIC_FILES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/manifest.webmanifest": "manifest.webmanifest",
}
ALLOWED_STATIC_PREFIXES = ("/css/", "/js/", "/assets/")
MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
}


class VexaServer(ThreadingHTTPServer):
    """HTTP server holding shared Database and RateLimiter instances."""

    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address, RequestHandlerClass, db: Database, limiter: SecurityRateLimiter):
        self.db = db
        self.limiter = limiter
        super().__init__(server_address, RequestHandlerClass)

    def handle_error(self, request, client_address) -> None:
        exc_type, _, _ = sys.exc_info()
        if exc_type in (ConnectionResetError, BrokenPipeError, ConnectionAbortedError):
            return
        super().handle_error(request, client_address)


class VexaRequestHandler(BaseHTTPRequestHandler):
    """Handles static asset delivery and authenticated REST API endpoints."""

    server: VexaServer
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        sys.stderr.write(f"[VEXA] {self.address_string()} - {format % args}\n")

    def _client_ip(self) -> str:
        trust_proxy = os.environ.get("VEXA_TRUST_PROXY") == "1" or bool(os.environ.get("PORT"))
        if trust_proxy:
            fwd = self.headers.get("X-Forwarded-For", "")
            if fwd:
                candidate = fwd.split(",")[0].strip()
                try:
                    return str(ipaddress.ip_address(candidate))
                except ValueError:
                    pass
        return self.client_address[0] if self.client_address else "127.0.0.1"

    def _is_https(self) -> bool:
        return self.headers.get("X-Forwarded-Proto", "").split(",")[0].strip().lower() == "https"

    def _send_security_headers(self, extra: dict | None = None) -> None:
        for k, v in SECURITY_HEADERS.items():
            self.send_header(k, v)
        if self._is_https():
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)

    def _send_json(self, status: int, payload: dict, extra_headers: dict | None = None) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._send_security_headers(extra_headers)
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict:
        content_len_raw = self.headers.get("Content-Length", "0")
        try:
            content_len = int(content_len_raw)
        except ValueError as exc:
            raise AppError("Invalid Content-Length header.", 400) from exc

        if content_len < 0 or content_len > MAX_BODY_BYTES:
            self.close_connection = True
            raise AppError("Request payload too large.", 413)
        if content_len == 0:
            return {}

        ctype = self.headers.get("Content-Type", "")
        if "application/json" not in ctype.lower():
            self.close_connection = True
            raise AppError("Content-Type must be application/json.", 415)

        raw = self.rfile.read(content_len)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise AppError("Malformed JSON payload.", 400) from exc
        if not isinstance(parsed, dict):
            raise AppError("JSON body must be an object.", 400)
        return parsed

    def _get_session_cookie(self) -> str | None:
        cookie_header = self.headers.get("Cookie")
        if not cookie_header:
            return None
        cookie = SimpleCookie()
        try:
            cookie.load(cookie_header)
        except Exception:
            return None
        morsel = cookie.get(SESSION_COOKIE_NAME)
        return morsel.value if morsel else None

    def _build_session_cookie(self, token: str, max_age: int = SESSION_TTL_SECONDS) -> str:
        parts = [
            f"{SESSION_COOKIE_NAME}={token}",
            "Path=/",
            "HttpOnly",
            "SameSite=Lax",
            f"Max-Age={max_age}",
        ]
        if self._is_https():
            parts.append("Secure")
        return "; ".join(parts)

    def _require_auth(self, check_csrf: bool = False) -> dict:
        raw_token = self._get_session_cookie()
        session = self.server.db.get_session(raw_token)
        if not session:
            raise AppError("Authentication required.", 401)
        if check_csrf:
            provided = self.headers.get("X-CSRF-Token")
            if not verify_csrf(session["csrf_token"], provided):
                raise AppError("Invalid or missing CSRF token.", 403)
        return session

    def _serve_static(self, req_path: str) -> None:
        target_rel = None
        if req_path in ALLOWED_STATIC_FILES:
            target_rel = ALLOWED_STATIC_FILES[req_path]
        elif any(req_path.startswith(prefix) for prefix in ALLOWED_STATIC_PREFIXES):
            target_rel = req_path.lstrip("/")

        if not target_rel:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Resource not found."})
            return

        base_resolved = BASE_DIR.resolve()
        candidate = (base_resolved / target_rel).resolve()
        try:
            candidate.relative_to(base_resolved)
        except ValueError:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Access denied."})
            return

        if not candidate.is_file():
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "File not found."})
            return

        data = candidate.read_bytes()
        ext = candidate.suffix.lower()
        mime = MIME_OVERRIDES.get(ext) or mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache" if ext == ".html" else "public, max-age=300")
        self._send_security_headers()
        self.end_headers()
        self.wfile.write(data)

    def _check_rate_limit(self) -> bool:
        if not self.server.limiter.allow_api_request(self._client_ip()):
            self._send_json(
                HTTPStatus.TOO_MANY_REQUESTS,
                {"error": "Rate limit exceeded. Please wait a moment."},
                {"Retry-After": "15"},
            )
            return False
        return True

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        req_path = parsed.path

        if not req_path.startswith("/api/"):
            self._serve_static(req_path)
            return

        if not self._check_rate_limit():
            return

        try:
            if req_path == "/api/health":
                self._send_json(HTTPStatus.OK, {"status": "ok"})
            elif req_path == "/api/catalog":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "upgrades": UPGRADE_SPECS,
                        "skins": SKIN_CATALOG,
                        "emblems": list(EMBLEM_CATALOG),
                    },
                )
            elif req_path == "/api/auth/me":
                raw_token = self._get_session_cookie()
                session = self.server.db.get_session(raw_token)
                if not session:
                    self._send_json(HTTPStatus.OK, {"authenticated": False})
                else:
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "authenticated": True,
                            "csrf_token": session["csrf_token"],
                            "profile": session["profile"],
                        },
                    )
            elif req_path == "/api/profile/history":
                session = self._require_auth(check_csrf=False)
                history = self.server.db.get_sortie_history(session["user_id"])
                self._send_json(HTTPStatus.OK, {"history": history})
            elif req_path == "/api/leaderboard":
                self._require_auth(check_csrf=False)
                board = self.server.db.get_leaderboard()
                self._send_json(HTTPStatus.OK, {"leaderboard": board})
            else:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "API endpoint not found."})
        except AppError as err:
            self._send_json(err.status, {"error": err.message})
        except Exception as exc:
            self.log_message("Unhandled GET error: %r", exc)
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Internal server error."})

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        req_path = parsed.path
        if not req_path.startswith("/api/"):
            self._send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "Method not allowed."})
            return

        if not self._check_rate_limit():
            return

        ip = self._client_ip()
        ua = self.headers.get("User-Agent", "")

        try:
            body = self._read_json_body()

            if req_path == "/api/auth/register":
                result = self.server.db.register_local(
                    callsign=body.get("callsign", ""),
                    passkey=body.get("passkey", ""),
                    server_region=body.get("server_region", "asia"),
                    ip_addr=ip,
                    user_agent=ua,
                )
                cookie_val = self._build_session_cookie(result["session_token"])
                self._send_json(
                    HTTPStatus.CREATED,
                    {"csrf_token": result["csrf_token"], "profile": result["profile"]},
                    {"Set-Cookie": cookie_val},
                )
                return

            if req_path == "/api/auth/login":
                callsign = str(body.get("callsign", "")).strip()
                lock_rem = self.server.limiter.is_login_locked(ip, callsign)
                if lock_rem > 0:
                    self._send_json(
                        HTTPStatus.TOO_MANY_REQUESTS,
                        {"error": f"Too many failed attempts. Try again in {lock_rem}s."},
                        {"Retry-After": str(lock_rem)},
                    )
                    return

                try:
                    result = self.server.db.login_local(
                        callsign=callsign,
                        passkey=body.get("passkey", ""),
                        server_region=body.get("server_region", "asia"),
                        ip_addr=ip,
                        user_agent=ua,
                    )
                except AppError as err:
                    if err.status == 401:
                        lockout = self.server.limiter.record_login_failure(ip, callsign)
                        if lockout > 0:
                            self._send_json(
                                HTTPStatus.TOO_MANY_REQUESTS,
                                {"error": f"Account locked for {lockout}s after repeated failures."},
                                {"Retry-After": str(lockout)},
                            )
                            return
                    raise

                self.server.limiter.clear_login_failures(ip, callsign)
                cookie_val = self._build_session_cookie(result["session_token"])
                self._send_json(
                    HTTPStatus.OK,
                    {"csrf_token": result["csrf_token"], "profile": result["profile"]},
                    {"Set-Cookie": cookie_val},
                )
                return

            if req_path == "/api/auth/google":
                result = self.server.db.login_google(
                    email=body.get("email", ""),
                    display_name=body.get("display_name", ""),
                    server_region=body.get("server_region", "asia"),
                    ip_addr=ip,
                    user_agent=ua,
                )
                cookie_val = self._build_session_cookie(result["session_token"])
                self._send_json(
                    HTTPStatus.OK,
                    {"csrf_token": result["csrf_token"], "profile": result["profile"]},
                    {"Set-Cookie": cookie_val},
                )
                return

            if req_path == "/api/auth/guest":
                result = self.server.db.login_guest(
                    server_region=body.get("server_region", "asia"),
                    ip_addr=ip,
                    user_agent=ua,
                )
                cookie_val = self._build_session_cookie(result["session_token"])
                self._send_json(
                    HTTPStatus.CREATED,
                    {"csrf_token": result["csrf_token"], "profile": result["profile"]},
                    {"Set-Cookie": cookie_val},
                )
                return

            if req_path == "/api/auth/logout":
                session = self._require_auth(check_csrf=True)
                self.server.db.logout_session(self._get_session_cookie())
                cleared = self._build_session_cookie("deleted", max_age=0)
                self._send_json(
                    HTTPStatus.OK,
                    {"logged_out": True, "user_id": session["user_id"]},
                    {"Set-Cookie": cleared},
                )
                return

            if req_path == "/api/profile/update":
                session = self._require_auth(check_csrf=True)
                profile = self.server.db.update_profile(session["user_id"], body)
                self._send_json(HTTPStatus.OK, {"profile": profile})
                return

            if req_path == "/api/profile/security":
                session = self._require_auth(check_csrf=True)
                profile = self.server.db.change_passkey(
                    user_id=session["user_id"],
                    current_passkey=body.get("current_passkey"),
                    new_passkey=body.get("new_passkey", ""),
                    new_callsign=body.get("new_callsign"),
                )
                self._send_json(HTTPStatus.OK, {"profile": profile})
                return

            if req_path == "/api/upgrades/purchase":
                session = self._require_auth(check_csrf=True)
                profile = self.server.db.purchase_upgrade(
                    user_id=session["user_id"],
                    stat=str(body.get("stat", "")),
                )
                self._send_json(HTTPStatus.OK, {"profile": profile})
                return

            if req_path == "/api/upgrades/skin":
                session = self._require_auth(check_csrf=True)
                profile = self.server.db.select_or_unlock_skin(
                    user_id=session["user_id"],
                    skin_id=str(body.get("skin_id", "")),
                )
                self._send_json(HTTPStatus.OK, {"profile": profile})
                return

            if req_path == "/api/sortie/start":
                session = self._require_auth(check_csrf=True)
                data = self.server.db.start_sortie(session["user_id"])
                self._send_json(HTTPStatus.OK, data)
                return

            if req_path == "/api/sortie/finish":
                session = self._require_auth(check_csrf=True)
                data = self.server.db.finish_sortie(
                    user_id=session["user_id"],
                    run_token=body.get("run_token", ""),
                    score=body.get("score", 0),
                    survival_time=body.get("survival_time", 0.0),
                    kills=body.get("kills", 0),
                    near_misses=body.get("near_misses", 0),
                )
                self._send_json(HTTPStatus.OK, data)
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "API endpoint not found."})
        except AppError as err:
            self._send_json(err.status, {"error": err.message})
        except Exception as exc:
            self.log_message("Unhandled POST error: %r", exc)
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Internal server error."})


def create_server(host: str = "127.0.0.1", port: int = 8080, db_path: Path = DB_PATH) -> VexaServer:
    """Create and configure a VexaServer instance."""
    db = Database(db_path=db_path)
    limiter = SecurityRateLimiter()
    return VexaServer((host, port), VexaRequestHandler, db=db, limiter=limiter)


def main() -> None:
    port = int(os.environ.get("PORT") or os.environ.get("VEXA_PORT", "8080"))
    default_host = "0.0.0.0" if os.environ.get("PORT") else "127.0.0.1"
    host = os.environ.get("VEXA_HOST", default_host)
    server = create_server(host=host, port=port)
    actual_port = server.server_address[1]
    print(f"VEXA Flight Deck Server online at http://{host}:{actual_port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down VEXA server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
