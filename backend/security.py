"""Security primitives: password hashing, tokens, CSRF, validation, and rate limiting."""

import hashlib
import hmac
import re
import secrets
import threading
import time
from collections import defaultdict, deque

from backend.config import API_RATE_LIMIT_PER_MIN, LOGIN_LOCKOUT_SECONDS, MAX_FAILED_LOGINS

PBKDF2_ITERATIONS = 600_000
PBKDF2_ALGO = "sha256"

CALLSIGN_RE = re.compile(r"^[A-Za-z0-9_-]{3,16}$")
EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,63}\.[A-Za-z]{2,15}$")
CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]")

# Dummy hash used so invalid-user login attempts take the same CPU time as real ones.
_DUMMY_HASH = (
    "pbkdf2_sha256$600000$00112233445566778899aabbccddeeff$"
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
)


def hash_password(password: str) -> str:
    """Hash a plaintext passkey with PBKDF2-HMAC-SHA256 and a random 16-byte salt."""
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        PBKDF2_ALGO, password.encode("utf-8"), salt, PBKDF2_ITERATIONS
    )
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    """Verify a plaintext passkey against a stored PBKDF2 hash in constant time."""
    target = stored_hash or _DUMMY_HASH
    try:
        scheme, iter_str, salt_hex, digest_hex = target.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        iterations = int(iter_str)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(digest_hex)
        actual = hashlib.pbkdf2_hmac(
            PBKDF2_ALGO, password.encode("utf-8"), salt, iterations
        )
        matched = hmac.compare_digest(actual, expected)
        return bool(stored_hash) and matched
    except (ValueError, TypeError):
        return False


def hash_token(raw_token: str) -> str:
    """Return SHA-256 hex digest of a session or run token."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_session_tokens() -> tuple[str, str, str]:
    """Generate (raw_session_token, hashed_session_token, csrf_token)."""
    raw = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(24)
    return raw, hash_token(raw), csrf


def verify_csrf(expected_csrf: str | None, provided_csrf: str | None) -> bool:
    """Constant-time comparison of session CSRF token and X-CSRF-Token header."""
    if not expected_csrf or not provided_csrf:
        return False
    return hmac.compare_digest(expected_csrf.encode("utf-8"), provided_csrf.encode("utf-8"))


def validate_callsign(raw: str) -> tuple[bool, str]:
    """Validate and normalize a pilot callsign."""
    if not isinstance(raw, str):
        return False, "Callsign must be a string."
    cleaned = raw.strip()
    if not CALLSIGN_RE.match(cleaned):
        return False, "Callsign must be 3-16 chars (letters, numbers, _ or -)."
    return True, cleaned


def validate_passkey(raw: str) -> tuple[bool, str]:
    """Validate passkey strength."""
    if not isinstance(raw, str):
        return False, "Access key must be a string."
    if len(raw) < 6 or len(raw) > 128:
        return False, "Access key must be 6-128 characters."
    return True, raw


def validate_email(raw: str) -> tuple[bool, str]:
    """Validate and normalize an email address."""
    if not isinstance(raw, str):
        return False, "Email must be a string."
    cleaned = raw.strip().lower()
    if len(cleaned) > 120 or not EMAIL_RE.match(cleaned):
        return False, "Please enter a valid email address."
    return True, cleaned


def sanitize_bio(raw: str) -> str:
    """Strip control characters and bound tactical motto length."""
    if not isinstance(raw, str):
        return ""
    cleaned = CONTROL_CHARS_RE.sub("", raw).strip()
    return cleaned[:120]


class SecurityRateLimiter:
    """Thread-safe IP API rate limiter and login brute-force lockout guard."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._api_hits: dict[str, deque[float]] = defaultdict(deque)
        self._failed_logins: dict[str, deque[float]] = defaultdict(deque)
        self._locked_until: dict[str, float] = {}

    def allow_api_request(self, ip: str) -> bool:
        now = time.monotonic()
        cutoff = now - 60.0
        with self._lock:
            q = self._api_hits[ip]
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= API_RATE_LIMIT_PER_MIN:
                return False
            q.append(now)
            return True

    def is_login_locked(self, ip: str, callsign: str) -> int:
        """Return remaining lockout seconds, or 0 if allowed."""
        key = f"{ip}:{callsign.lower()}"
        now = time.monotonic()
        with self._lock:
            until = self._locked_until.get(key, 0.0)
            if until > now:
                return max(1, int(until - now))
            if key in self._locked_until:
                del self._locked_until[key]
            return 0

    def record_login_failure(self, ip: str, callsign: str) -> int:
        """Record a failed login attempt; returns lockout seconds if triggered."""
        key = f"{ip}:{callsign.lower()}"
        now = time.monotonic()
        cutoff = now - 300.0
        with self._lock:
            q = self._failed_logins[key]
            while q and q[0] < cutoff:
                q.popleft()
            q.append(now)
            if len(q) >= MAX_FAILED_LOGINS:
                self._locked_until[key] = now + LOGIN_LOCKOUT_SECONDS
                q.clear()
                return LOGIN_LOCKOUT_SECONDS
            return 0

    def clear_login_failures(self, ip: str, callsign: str) -> None:
        key = f"{ip}:{callsign.lower()}"
        with self._lock:
            self._failed_logins.pop(key, None)
            self._locked_until.pop(key, None)


SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "img-src 'self' data:; "
        "connect-src 'self'; "
        "object-src 'none'; "
        "base-uri 'self'; "
        "frame-ancestors 'none'; "
        "form-action 'self'"
    ),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
}
