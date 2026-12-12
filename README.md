# VEXA // Sky Viper: Missile Evader

Full-stack tactical arcade web application featuring a **Login / Registration** gateway, a **Full-Bleed Combat Flight Deck Lobby** with live aircraft preview and subsystem upgrades, and the **Sky Viper** missile-evasion game engine backed by a hardened Python + SQLite server.

## Project Structure

- `server.py` — Multi-threaded HTTP server, REST API router, security headers, reverse-proxy support (`PORT`, `X-Forwarded-For`, `X-Forwarded-Proto`), and safe static asset server.
- `backend/config.py` — Upgrade costs/modifiers, aircraft livery catalog, XP/rank formulas, and security constants.
- `backend/security.py` — PBKDF2-HMAC-SHA256 password hashing (600k iterations), SHA-256 session token hashing, constant-time CSRF checks, input validators, and login brute-force lockout.
- `backend/database.py` — SQLite WAL persistence, atomic credit/upgrade transactions, and sortie run-token anti-cheat verification.
- `index.html`, `css/styles.css`, `js/api.js`, `js/hangar.js`, `js/game.js` — Strict-CSP frontend (no inline scripts) with PWA manifest (`manifest.webmanifest`).
- `tests/test_backend.py` — End-to-end API and security test suite.
- `launch_app.bat` / `start_vexa.bat` — Windows desktop app-mode and browser launchers.
- `Dockerfile`, `render.yaml`, `Procfile` — Ready-to-deploy cloud configs.

## Deploy Publicly (Playable by Everyone in Chrome)

1. Push to GitHub (`https://github.com/subinjosephleon/aero_blast`).
2. Create a free Web Service on **Render** (`https://render.com`), **Railway** (`https://railway.app`), or **Koyeb** (`https://www.koyeb.com`) connected to `subinjosephleon/aero_blast`.
   - On **Render**: click **New + -> Blueprint** (uses `render.yaml` automatically) or **Web Service** -> Start Command: `python server.py`, Health Check: `/api/health`, Env Var: `VEXA_TRUST_PROXY=1`.
   - For persistent accounts/leaderboard across redeploys, mount a persistent volume (e.g. `/var/data`) and set `VEXA_DB_PATH=/var/data/vexa.db`.
3. Open the public `https://...` URL in Chrome on any PC or phone.

## Running Locally

Double-click `launch_app.bat` (standalone Chrome app window) or `start_vexa.bat`, or run:

```powershell
C:\Users\SUBIN\AppData\Local\Python\bin\python.exe server.py
```

## Running Tests

```powershell
C:\Users\SUBIN\AppData\Local\Python\bin\python.exe -m unittest discover -s tests -v
```
