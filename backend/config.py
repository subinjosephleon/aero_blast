"""Game balance, upgrade catalog, skin catalog, and security constants."""

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DB_PATH = Path(os.environ.get("VEXA_DB_PATH") or (DATA_DIR / "vexa.db"))

SESSION_COOKIE_NAME = "vexa_session"
SESSION_TTL_SECONDS = 60 * 60 * 24 * 7  # 7 days
MAX_FAILED_LOGINS = 5
LOGIN_LOCKOUT_SECONDS = 60
API_RATE_LIMIT_PER_MIN = 180

SERVER_REGIONS = ("asia", "eu", "na")
CONTROL_MODES = ("auto", "pointer", "keyboard")
EMBLEM_CATALOG = ("viper", "falcon", "delta", "nova", "shield", "apex")

STARTER_CREDITS = 250

UPGRADE_SPECS = {
    "thruster_lvl": {
        "name": "Afterburner Thrusters",
        "code": "THR-X",
        "max_level": 5,
        "costs": [100, 240, 450, 750, 1200],
        "effect_per_lvl": "+6% Airspeed per level",
    },
    "flare_cooldown_lvl": {
        "name": "Flare Capacitor",
        "code": "FLR-C",
        "max_level": 5,
        "costs": [120, 280, 500, 850, 1350],
        "effect_per_lvl": "-10% Flare Dash Cooldown per level",
    },
    "aegis_lvl": {
        "name": "Aegis Deflector",
        "code": "AEG-S",
        "max_level": 5,
        "costs": [150, 340, 620, 1000, 1550],
        "effect_per_lvl": "Lv1: Launch Shield | Lv2-5: +0.3s Invuln & +4px Graze",
    },
    "emp_amp_lvl": {
        "name": "Tactical Systems",
        "code": "TAC-E",
        "max_level": 5,
        "costs": [110, 260, 480, 800, 1250],
        "effect_per_lvl": "+12% Powerup Rate & +15% EMP/Overdrive",
    },
    "bounty_lvl": {
        "name": "Bounty Transponder",
        "code": "BNT-M",
        "max_level": 5,
        "costs": [140, 300, 560, 920, 1450],
        "effect_per_lvl": "+15% Score & Credits Earned per level",
    },
}

SKIN_CATALOG = {
    "viper-cyan": {
        "name": "Viper Cyan",
        "cost": 0,
        "min_level": 1,
        "primary": "#00f0ff",
        "accent": "#e2f1ff",
    },
    "crimson-fury": {
        "name": "Crimson Fury",
        "cost": 200,
        "min_level": 1,
        "primary": "#ff2a55",
        "accent": "#ffe4e8",
    },
    "solar-gold": {
        "name": "Solar Gold",
        "cost": 450,
        "min_level": 2,
        "primary": "#ffaa00",
        "accent": "#fff3d6",
    },
    "emerald-ghost": {
        "name": "Emerald Ghost",
        "cost": 700,
        "min_level": 3,
        "primary": "#00e676",
        "accent": "#d8ffea",
    },
    "stealth-violet": {
        "name": "Phantom Violet",
        "cost": 1100,
        "min_level": 5,
        "primary": "#b84dff",
        "accent": "#f1dcff",
    },
}


def calculate_level(xp: int) -> dict:
    """Compute pilot level, rank title, and XP progress from total XP."""
    xp = max(0, int(xp))
    level = 1
    remaining = xp
    while level < 50:
        needed = 250 * level
        if remaining < needed:
            break
        remaining -= needed
        level += 1
    needed_next = 250 * level

    if level >= 15:
        rank = "SKY PHANTOM"
    elif level >= 10:
        rank = "APEX ACE"
    elif level >= 6:
        rank = "SQUADRON LEAD"
    elif level >= 3:
        rank = "STRIKE WINGMAN"
    else:
        rank = "FLIGHT CADET"

    return {
        "level": level,
        "rank": rank,
        "xp_into_level": remaining,
        "xp_for_next": needed_next,
    }


def compute_combat_stats(upgrades: dict) -> dict:
    """Derive authoritative combat modifiers from upgrade levels."""
    thruster = int(upgrades.get("thruster_lvl", 0))
    flare = int(upgrades.get("flare_cooldown_lvl", 0))
    aegis = int(upgrades.get("aegis_lvl", 0))
    emp = int(upgrades.get("emp_amp_lvl", 0))
    bounty = int(upgrades.get("bounty_lvl", 0))

    return {
        "speed_multiplier": round(1.0 + thruster * 0.06, 2),
        "flare_cooldown": round(2.6 * (1.0 - flare * 0.10), 2),
        "starting_shield": aegis >= 1,
        "invuln_bonus_sec": round(max(0, aegis - 1) * 0.30, 2),
        "graze_bonus_px": max(0, aegis - 1) * 4,
        "powerup_rate_mult": round(1.0 + emp * 0.12, 2),
        "emp_radius_mult": round(1.0 + emp * 0.15, 2),
        "overdrive_bonus_sec": round(emp * 1.1, 2),
        "bounty_multiplier": round(1.0 + bounty * 0.15, 2),
    }
