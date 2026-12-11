# VEXA // Sky Viper: Missile Evader

Full-stack tactical arcade web application featuring a **Login / Registration** gateway, a **Pre-Game Pilot Profile & Aircraft Upgrade Hangar**, and the **Sky Viper** missile-evasion combat engine backed by a hardened Python + SQLite server.

## Project Structure

- `server.py` — Multi-threaded HTTP server, REST API router, security headers, and safe static asset server.
- `backend/config.py` — Upgrade costs/modifiers, aircraft livery catalog, XP/rank formulas, and security constants.
- `backend/security.py` — PBKDF2-HMAC-SHA256 password hashing (600k iterations), SHA-256 session token hashing, constant-time CSRF checks, input validators, and login brute-force lockout.
- `backend/database.py` — SQLite WAL persistence, atomic credit/upgrade transactions, and sortie run-token anti-cheat verification.
- `index.html`, `css/styles.css`, `js/api.js`, `js/hangar.js`, `js/game.js` — Strict-CSP frontend (no inline scripts).
- `tests/test_backend.py` — End-to-end API and security test suite.
- `start_vexa.bat` — One-click Windows launcher.

## Running the App

Double-click `start_vexa.bat` or run:

```powershell
C:\Users\SUBIN\AppData\Local\Python\bin\python.exe server.py
```

Then open `http://127.0.0.1:8080`.

## Running Security & Integration Tests

```powershell
C:\Users\SUBIN\AppData\Local\Python\bin\python.exe -m unittest discover -s tests -v
```
