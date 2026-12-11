(() => {
    'use strict';

    // =========================================================================
    // 1. WEB AUDIO API SYNTHESIZER
    // =========================================================================
    class SoundFX {
        constructor() { this.ctx = null; this.muted = false; }
        init() {
            if (!this.ctx) {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (AudioCtx) this.ctx = new AudioCtx();
            }
            if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
        }
        toggleMute() { this.muted = !this.muted; return this.muted; }
        playTone(freq, endFreq, duration, type = 'sine', volume = 0.15, delay = 0) {
            if (this.muted || !this.ctx) return;
            try {
                const now = this.ctx.currentTime + delay;
                const osc = this.ctx.createOscillator();
                const gain = this.ctx.createGain();
                osc.type = type;
                osc.frequency.setValueAtTime(freq, now);
                if (endFreq !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
                gain.gain.setValueAtTime(volume, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
                osc.connect(gain); gain.connect(this.ctx.destination);
                osc.start(now); osc.stop(now + duration);
            } catch (e) {}
        }
        playNoise(duration, volume = 0.25, filterFreq = 800) {
            if (this.muted || !this.ctx) return;
            try {
                const now = this.ctx.currentTime;
                const bufferSize = Math.floor(this.ctx.sampleRate * duration);
                const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
                const data = buffer.getChannelData(0);
                for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
                const noise = this.ctx.createBufferSource();
                noise.buffer = buffer;
                const filter = this.ctx.createBiquadFilter();
                filter.type = 'lowpass';
                filter.frequency.setValueAtTime(filterFreq, now);
                filter.frequency.exponentialRampToValueAtTime(80, now + duration);
                const gain = this.ctx.createGain();
                gain.gain.setValueAtTime(volume, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
                noise.connect(filter); filter.connect(gain); gain.connect(this.ctx.destination);
                noise.start(now); noise.stop(now + duration);
            } catch (e) {}
        }
        lockWarning() { this.playTone(980, 1180, 0.07, 'square', 0.045); }
        flareDash() { this.playNoise(0.28, 0.22, 1800); this.playTone(220, 680, 0.22, 'sawtooth', 0.12); }
        nearMiss(combo = 1) { const p = Math.min(1400, 620 + combo * 65); this.playTone(p, p * 1.35, 0.14, 'triangle', 0.13); }
        explosion(large = false) {
            this.playNoise(large ? 0.65 : 0.42, large ? 0.36 : 0.24, large ? 650 : 950);
            this.playTone(large ? 110 : 140, 28, large ? 0.5 : 0.32, 'sawtooth', 0.18);
        }
        powerup(kind) {
            if (kind === 'emp') { this.playTone(920, 140, 0.45, 'sawtooth', 0.18); this.playNoise(0.35, 0.18, 2400); }
            else { this.playTone(440, 660, 0.1, 'sine', 0.14, 0); this.playTone(660, 990, 0.14, 'sine', 0.14, 0.09); }
        }
        shieldBreak() { this.playTone(540, 180, 0.25, 'square', 0.16); this.playNoise(0.2, 0.18, 1600); }
    }
    const sfx = new SoundFX();

    // =========================================================================
    // 2. CANVAS & SPLASH SETUP
    // =========================================================================
    const canvas = document.getElementById('gameCanvas');
    const ctx = canvas.getContext('2d');
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    function resizeCanvas() {
        width = window.innerWidth;
        height = window.innerHeight;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    window.addEventListener('resize', resizeCanvas);
    resizeCanvas();

    const splashEl = document.getElementById('vexa-splash');
    if (splashEl) {
        splashEl.addEventListener('click', () => {
            splashEl.style.display = 'none';
        });
    }

    // =========================================================================
    // 3. STATE, AUTHENTICATION & HANGAR ROUTING
    // =========================================================================
    const STATE = {
        LOGIN: 'login',
        HANGAR: 'hangar',
        START: 'start',
        PLAYING: 'playing',
        PAUSED: 'paused',
        GAMEOVER: 'gameover',
    };

    let gameState = STATE.LOGIN;
    let authMode = 'login'; // 'login' | 'register'
    let activeProfile = null;
    let activeRunToken = null;
    let highScore = 0;
    let controlMode = 'auto';
    let lastTime = 0;

    const loginOverlay = document.getElementById('login-overlay');
    const googleModal = document.getElementById('google-modal');
    const hudEl = document.getElementById('hud');
    const startOverlay = document.getElementById('start-overlay');
    const pauseOverlay = document.getElementById('pause-overlay');
    const gameoverOverlay = document.getElementById('gameover-overlay');
    const authStatus = document.getElementById('auth-status');
    const callsignInput = document.getElementById('callsign');
    const passkeyInput = document.getElementById('passkey');
    const confirmWrap = document.getElementById('confirm-passkey-wrap');
    const confirmInput = document.getElementById('confirm-passkey');
    const authSubmitBtn = document.getElementById('auth-submit-btn');
    const serverSelect = document.getElementById('server-select');
    const hudPilot = document.getElementById('hud-pilot');
    const lobbyWelcome = document.getElementById('lobby-welcome');

    function setAuthStatus(msg, color = '#00f0ff') {
        authStatus.style.color = color;
        authStatus.textContent = msg;
    }

    function switchAuthMode(mode) {
        authMode = mode;
        document.querySelectorAll('.auth-tab').forEach((tab) => {
            tab.classList.toggle('active', tab.dataset.authTab === mode);
        });
        if (mode === 'register') {
            confirmWrap.classList.remove('hidden');
            confirmInput.required = true;
            passkeyInput.autocomplete = 'new-password';
            authSubmitBtn.textContent = 'Create Pilot Account';
        } else {
            confirmWrap.classList.add('hidden');
            confirmInput.required = false;
            passkeyInput.autocomplete = 'current-password';
            authSubmitBtn.textContent = 'Enter Hangar Deck';
        }
        setAuthStatus('');
    }

    document.querySelectorAll('.auth-tab').forEach((tab) => {
        tab.addEventListener('click', () => switchAuthMode(tab.dataset.authTab));
    });

    function syncProfileToGame(profile) {
        activeProfile = profile;
        highScore = profile.high_score || 0;
        hudPilot.textContent = profile.callsign;
        hudBest.textContent = highScore.toLocaleString();
        lobbyWelcome.textContent = `VEXA FLIGHT DECK // PILOT: ${profile.callsign} (LV ${profile.level})`;
        setControlMode(profile.control_mode || 'auto');

        const cs = profile.combat_stats || {};
        document.getElementById('briefing-loadout').textContent =
            `SPEED ${Math.round(370 * (cs.speed_multiplier || 1))} | DASH ${(cs.flare_cooldown || 2.6).toFixed(2)}s | ` +
            `SHIELD ${cs.starting_shield ? 'ON' : 'OFF'} | BOUNTY ${(cs.bounty_multiplier || 1).toFixed(2)}x`;
    }

    function openHangar(profile) {
        syncProfileToGame(profile);
        hudEl.classList.add('hidden');
        loginOverlay.classList.add('hidden');
        startOverlay.classList.add('hidden');
        pauseOverlay.classList.add('hidden');
        gameoverOverlay.classList.add('hidden');
        gameState = STATE.HANGAR;

        window.VexaHangar.open(profile, {
            onLaunch: (updatedProfile) => {
                syncProfileToGame(updatedProfile);
                hudEl.classList.add('hidden');
                gameState = STATE.START;
                startOverlay.classList.remove('hidden');
            },
            onLogout: () => {
                activeProfile = null;
                activeRunToken = null;
                hudEl.classList.add('hidden');
                gameState = STATE.LOGIN;
                loginOverlay.classList.remove('hidden');
                setAuthStatus('Signed out securely.', '#8499b5');
            },
        });
    }

    // Standard Login / Register Form
    document.getElementById('login-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        sfx.init();
        const callsign = callsignInput.value.trim();
        const passkey = passkeyInput.value;
        const region = serverSelect.value;

        if (!callsign || !passkey) {
            setAuthStatus('Enter callsign and access key.', '#ff2a55');
            return;
        }
        if (authMode === 'register' && passkey !== confirmInput.value) {
            setAuthStatus('Access keys do not match.', '#ff2a55');
            return;
        }

        authSubmitBtn.disabled = true;
        setAuthStatus('Authenticating...', '#00f0ff');
        try {
            const res =
                authMode === 'register'
                    ? await window.VexaAPI.register(callsign, passkey, region)
                    : await window.VexaAPI.login(callsign, passkey, region);
            passkeyInput.value = '';
            confirmInput.value = '';
            setAuthStatus(`SIGNED IN AS ${res.profile.callsign}`, '#00e676');
            setTimeout(() => openHangar(res.profile), 320);
        } catch (err) {
            setAuthStatus(err.message, '#ff2a55');
        } finally {
            authSubmitBtn.disabled = false;
        }
    });

    // Google Account Picker
    document.getElementById('btn-google-signin').addEventListener('click', () => {
        googleModal.classList.remove('hidden');
    });

    document.getElementById('g-cancel-btn').addEventListener('click', () => {
        googleModal.classList.add('hidden');
    });

    async function submitGoogle(email, displayName) {
        sfx.init();
        googleModal.classList.add('hidden');
        setAuthStatus('Verifying Google session...', '#00f0ff');
        try {
            const res = await window.VexaAPI.googleLogin(email, displayName, serverSelect.value);
            setAuthStatus(`SIGNED IN AS ${res.profile.callsign}`, '#00e676');
            setTimeout(() => openHangar(res.profile), 300);
        } catch (err) {
            setAuthStatus(err.message, '#ff2a55');
        }
    }

    document.querySelectorAll('.g-account').forEach((acc) => {
        acc.addEventListener('click', () => submitGoogle(acc.dataset.gmail, acc.dataset.gname));
    });

    document.getElementById('g-email-go').addEventListener('click', () => {
        const emailInput = document.getElementById('g-email-input');
        const email = emailInput.value.trim();
        if (!email || !email.includes('@')) {
            emailInput.style.borderColor = '#d93025';
            return;
        }
        submitGoogle(email, email.split('@')[0]);
    });

    // Guest Login
    document.getElementById('btn-guest-signin').addEventListener('click', async () => {
        sfx.init();
        setAuthStatus('Provisioning secure guest session...', '#00f0ff');
        try {
            const res = await window.VexaAPI.guestLogin(serverSelect.value);
            setAuthStatus(`GUEST SESSION: ${res.profile.callsign}`, '#00e676');
            setTimeout(() => openHangar(res.profile), 300);
        } catch (err) {
            setAuthStatus(err.message, '#ff2a55');
        }
    });

    // Auto-restore authenticated session on load
    (async () => {
        if (window.location.protocol === 'file:') {
            setAuthStatus('Run start_vexa.bat and open http://127.0.0.1:8080 for full backend & security.', '#ffaa00');
            return;
        }
        try {
            const res = await window.VexaAPI.me();
            if (res && res.authenticated && res.profile) {
                if (splashEl) splashEl.style.display = 'none';
                openHangar(res.profile);
            }
        } catch (e) {
            // Not signed in yet; remain on Login screen
        }
    })();

    // =========================================================================
    // 4. GAME ENTITIES & ANIMATED LOGIN BACKGROUND
    // =========================================================================
    const player = {
        x: width * 0.5, y: height * 0.5, vx: 0, vy: 0, angle: -Math.PI / 2,
        radius: 14, baseSpeed: 370, boostTimer: 0, boostCooldown: 0,
        boostMaxCooldown: 2.6, invulnTimer: 0, shield: false, overdriveTimer: 0,
        invulnBonus: 0, grazeBonusPx: 0, empRadiusMult: 1, overdriveBonus: 0,
        powerupRateMult: 1, bountyMult: 1,
        primaryColor: '#00f0ff', accentColor: '#e2f1ff',
    };

    const bgDemo = {
        t: 0, sweep: 0, jetX: width * 0.5, jetY: height * 0.5, jetAngle: 0, trail: [],
        missiles: [
            { x: 100, y: 100, angle: 0, color: '#ff2a55' },
            { x: width - 100, y: height - 100, angle: 0, color: '#ffaa00' },
        ],
    };

    const keys = {};
    const pointer = { x: width * 0.5, y: height * 0.5, active: false };

    let missiles = [], particles = [], shockwaves = [], powerups = [], popups = [], stars = [];
    let score = 0, survivalTime = 0, multiplier = 1.0, multiplierDecayTimer = 0;
    let missilesDestroyed = 0, nearMissCount = 0, spawnTimer = 0, powerupTimer = 6.5;
    let screenShake = 0, flashAlpha = 0, flashColor = '#ffffff';

    function initStars() {
        stars = [];
        const count = Math.floor((width * height) / 13000);
        for (let i = 0; i < count; i++) {
            stars.push({
                x: Math.random() * width, y: Math.random() * height,
                size: Math.random() * 1.8 + 0.5, alpha: Math.random() * 0.55 + 0.15,
                speed: Math.random() * 20 + 6,
            });
        }
    }
    initStars();

    const hudScore = document.getElementById('hud-score');
    const hudBest = document.getElementById('hud-best');
    const hudTime = document.getElementById('hud-time');
    const hudMult = document.getElementById('hud-mult');
    const boostBar = document.getElementById('boost-bar');
    const boostStatusText = document.getElementById('boost-status-text');
    const badgeShield = document.getElementById('badge-shield');
    const badgeOverdrive = document.getElementById('badge-overdrive');

    function updateHUD() {
        hudScore.textContent = Math.floor(score).toLocaleString();
        hudBest.textContent = Math.max(highScore, Math.floor(score)).toLocaleString();
        hudTime.textContent = survivalTime.toFixed(1) + 's';
        hudMult.textContent = multiplier.toFixed(1) + 'x';

        const effectiveMaxCd = player.overdriveTimer > 0 ? player.boostMaxCooldown * 0.45 : player.boostMaxCooldown;
        if (player.boostCooldown <= 0) {
            boostBar.style.width = '100%';
            boostBar.classList.remove('recharging');
            boostStatusText.textContent = 'READY';
            boostStatusText.style.color = 'var(--cyan)';
        } else {
            const pct = Math.max(0, Math.min(100, (1 - player.boostCooldown / effectiveMaxCd) * 100));
            boostBar.style.width = pct + '%';
            boostBar.classList.add('recharging');
            boostStatusText.textContent = player.boostCooldown.toFixed(1) + 's';
            boostStatusText.style.color = 'var(--text-muted)';
        }
        badgeShield.style.display = player.shield ? 'inline-block' : 'none';
        badgeOverdrive.style.display = player.overdriveTimer > 0 ? 'inline-block' : 'none';
    }

    function addPopup(x, y, text, color = '#00f0ff', scale = 1) {
        popups.push({ x, y, text, color, scale, vy: -52, life: 1.05, maxLife: 1.05 });
    }

    // =========================================================================
    // 5. CORE GAMEPLAY MECHANICS (UPGRADE-AWARE)
    // =========================================================================
    function applyLoadoutToPlayer(combatStats, skinId) {
        const cs = combatStats || {};
        const skin = (window.VexaHangar && window.VexaHangar.SKIN_COLORS[skinId]) || {
            primary: '#00f0ff',
            accent: '#e2f1ff',
        };
        player.baseSpeed = Math.round(370 * (cs.speed_multiplier || 1));
        player.boostMaxCooldown = cs.flare_cooldown || 2.6;
        player.shield = Boolean(cs.starting_shield);
        player.invulnBonus = cs.invuln_bonus_sec || 0;
        player.grazeBonusPx = cs.graze_bonus_px || 0;
        player.powerupRateMult = cs.powerup_rate_mult || 1;
        player.empRadiusMult = cs.emp_radius_mult || 1;
        player.overdriveBonus = cs.overdrive_bonus_sec || 0;
        player.bountyMult = cs.bounty_multiplier || 1;
        player.primaryColor = skin.primary;
        player.accentColor = skin.accent;
    }

    function resetGame() {
        player.x = width * 0.5; player.y = height * 0.5;
        player.vx = 0; player.vy = 0; player.angle = -Math.PI / 2;
        player.boostTimer = 0; player.boostCooldown = 0; player.invulnTimer = 1.2 + player.invulnBonus;
        player.overdriveTimer = 0;
        pointer.x = player.x; pointer.y = player.y;

        if (activeProfile) {
            applyLoadoutToPlayer(activeProfile.combat_stats, activeProfile.ship_skin);
        }

        missiles = []; particles = []; shockwaves = []; powerups = []; popups = [];
        score = 0; survivalTime = 0; multiplier = 1.0; multiplierDecayTimer = 0;
        missilesDestroyed = 0; nearMissCount = 0; spawnTimer = 0.6;
        powerupTimer = 6.0 / Math.max(1, player.powerupRateMult);
        screenShake = 0; flashAlpha = 0;

        spawnMissile('standard');
        spawnMissile('standard');
        updateHUD();
    }

    async function startGame() {
        sfx.init();
        startOverlay.classList.add('hidden');
        pauseOverlay.classList.add('hidden');
        gameoverOverlay.classList.add('hidden');

        activeRunToken = null;
        try {
            const runData = await window.VexaAPI.startSortie();
            activeRunToken = runData.run_token;
            if (activeProfile && runData.combat_stats) {
                activeProfile.combat_stats = runData.combat_stats;
            }
        } catch (err) {
            // If session expired, bounce to login
            if (err.status === 401) {
                gameState = STATE.LOGIN;
                loginOverlay.classList.remove('hidden');
                setAuthStatus('Session expired. Please sign in again.', '#ff2a55');
                return;
            }
        }

        resetGame();
        hudEl.classList.remove('hidden');
        lastTime = performance.now();
        gameState = STATE.PLAYING;
    }

    function togglePause() {
        if (gameState === STATE.PLAYING) { gameState = STATE.PAUSED; pauseOverlay.classList.remove('hidden'); }
        else if (gameState === STATE.PAUSED) { gameState = STATE.PLAYING; lastTime = performance.now(); pauseOverlay.classList.add('hidden'); }
    }

    function triggerFlareDash() {
        if (gameState !== STATE.PLAYING || player.boostCooldown > 0) return;
        sfx.init(); sfx.flareDash();
        const effectiveMaxCd = player.overdriveTimer > 0 ? player.boostMaxCooldown * 0.45 : player.boostMaxCooldown;
        player.boostTimer = 0.24;
        player.boostCooldown = effectiveMaxCd;
        player.invulnTimer = Math.max(player.invulnTimer, 0.30 + player.invulnBonus);

        const speed = Math.hypot(player.vx, player.vy);
        const dirAngle = speed > 20 ? Math.atan2(player.vy, player.vx) : player.angle;
        player.vx = Math.cos(dirAngle) * 860; player.vy = Math.sin(dirAngle) * 860; player.angle = dirAngle;
        screenShake = Math.max(screenShake, 6);

        shockwaves.push({ x: player.x, y: player.y, radius: 10, maxRadius: 95, color: player.primaryColor, alpha: 0.85, lineWidth: 3 });
        for (let i = 0; i < 24; i++) {
            const spread = dirAngle + Math.PI + (Math.random() - 0.5) * 1.4;
            const spd = 120 + Math.random() * 260;
            particles.push({
                x: player.x, y: player.y, vx: Math.cos(spread) * spd, vy: Math.sin(spread) * spd,
                size: 2.5 + Math.random() * 3, color: i % 2 === 0 ? player.primaryColor : '#ffffff',
                life: 0.45 + Math.random() * 0.25, maxLife: 0.7, drag: 0.94,
            });
        }
        for (const m of missiles) {
            if (Math.hypot(m.x - player.x, m.y - player.y) < 150) m.wobbleTimer = 0.45;
        }
    }

    function spawnMissile(forcedType = null) {
        let type = forcedType;
        if (!type) {
            const roll = Math.random();
            if (survivalTime > 28 && roll < 0.26) type = 'heavy';
            else if (survivalTime > 12 && roll < 0.58) type = 'interceptor';
            else type = 'standard';
        }
        const margin = 48, edge = Math.floor(Math.random() * 4);
        let x, y;
        if (edge === 0) { x = Math.random() * width; y = -margin; }
        else if (edge === 1) { x = width + margin; y = Math.random() * height; }
        else if (edge === 2) { x = Math.random() * width; y = height + margin; }
        else { x = -margin; y = Math.random() * height; }

        const angleToPlayer = Math.atan2(player.y - y, player.x - x);
        const difficultyScale = 1 + Math.min(0.45, survivalTime * 0.0045);
        const specs = {
            standard: { speed: 255 * difficultyScale, turnRate: 2.55, color: '#ff2a55', trailColor: 'rgba(255, 110, 130, 0.55)', radius: 8, life: 16 + Math.random() * 4 },
            interceptor: { speed: 365 * difficultyScale, turnRate: 1.55, color: '#ffaa00', trailColor: 'rgba(255, 200, 80, 0.65)', radius: 7, life: 13 + Math.random() * 3 },
            heavy: { speed: 225 * difficultyScale, turnRate: 3.75, color: '#b84dff', trailColor: 'rgba(195, 115, 255, 0.6)', radius: 10.5, life: 19 + Math.random() * 4 },
        };
        const cfg = specs[type];
        missiles.push({
            type, x, y, angle: angleToPlayer, speed: cfg.speed, turnRate: cfg.turnRate,
            color: cfg.color, trailColor: cfg.trailColor, radius: cfg.radius,
            life: cfg.life, smokeTimer: 0, grazed: false, wobbleTimer: 0,
        });
        sfx.lockWarning();
    }

    function spawnPowerup() {
        const kinds = ['shield', 'emp', 'overdrive'];
        const kind = kinds[Math.floor(Math.random() * kinds.length)];
        const pad = 85;
        powerups.push({
            kind, x: pad + Math.random() * Math.max(100, width - pad * 2),
            y: pad + Math.random() * Math.max(100, height - pad * 2),
            radius: 16, pulse: 0, life: 14,
        });
    }

    function createExplosion(x, y, color = '#ff5500', scale = 1) {
        sfx.explosion(scale > 1.2);
        screenShake = Math.max(screenShake, 11 * scale);
        shockwaves.push({ x, y, radius: 8, maxRadius: 115 * scale, color, alpha: 0.95, lineWidth: 4 * scale });
        const count = Math.floor(32 * scale);
        const palette = [color, '#ffaa00', '#ffffff', '#ff2a55'];
        for (let i = 0; i < count; i++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = (60 + Math.random() * 340) * scale;
            particles.push({
                x, y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
                size: (2.2 + Math.random() * 4.5) * scale, color: palette[i % palette.length],
                life: 0.45 + Math.random() * 0.45, maxLife: 0.9, drag: 0.92,
            });
        }
    }

    function activatePowerup(p) {
        sfx.powerup(p.kind);
        if (p.kind === 'shield') {
            player.shield = true;
            addPopup(p.x, p.y - 16, 'ENERGY SHIELD!', '#00f0ff', 1.15);
            shockwaves.push({ x: player.x, y: player.y, radius: 12, maxRadius: 80, color: '#00f0ff', alpha: 0.9, lineWidth: 3 });
        } else if (p.kind === 'overdrive') {
            player.overdriveTimer = 7.5 + player.overdriveBonus;
            player.boostCooldown = 0;
            addPopup(p.x, p.y - 16, 'OVERDRIVE THRUST!', '#ffaa00', 1.15);
            shockwaves.push({ x: player.x, y: player.y, radius: 12, maxRadius: 80, color: '#ffaa00', alpha: 0.9, lineWidth: 3 });
        } else if (p.kind === 'emp') {
            const empRadius = 340 * player.empRadiusMult;
            flashColor = '#00e676'; flashAlpha = 0.25; screenShake = Math.max(screenShake, 12);
            shockwaves.push({ x: player.x, y: player.y, radius: 15, maxRadius: empRadius, color: '#00e676', alpha: 0.95, lineWidth: 5 });
            let cleared = 0;
            for (let i = missiles.length - 1; i >= 0; i--) {
                const m = missiles[i];
                if (Math.hypot(m.x - player.x, m.y - player.y) <= empRadius) {
                    createExplosion(m.x, m.y, '#00e676', 0.85);
                    missiles.splice(i, 1); cleared++; missilesDestroyed++;
                }
            }
            const bonus = cleared > 0 ? cleared * 150 : 100;
            const pts = Math.round(bonus * multiplier * player.bountyMult);
            score += pts;
            addPopup(p.x, p.y - 18, cleared > 0 ? `EMP BLAST! +${pts}` : 'EMP PULSE!', '#00e676', 1.25);
        }
    }

    async function endGame() {
        gameState = STATE.GAMEOVER;
        createExplosion(player.x, player.y, '#ff2a55', 1.55);
        flashColor = '#ff2a55'; flashAlpha = 0.42;

        const finalRounded = Math.floor(score);
        const runTokenToSubmit = activeRunToken;
        activeRunToken = null;

        document.getElementById('final-score').textContent = finalRounded.toLocaleString();
        document.getElementById('final-best').textContent = Math.max(highScore, finalRounded).toLocaleString();
        document.getElementById('final-time').textContent = survivalTime.toFixed(1) + 's';
        document.getElementById('final-kills').textContent = `${missilesDestroyed} / ${nearMissCount}`;
        document.getElementById('final-rewards').textContent = 'Verifying...';
        document.getElementById('new-record-banner').style.display = 'none';
        updateHUD();

        setTimeout(() => {
            if (gameState === STATE.GAMEOVER) gameoverOverlay.classList.remove('hidden');
        }, 460);

        if (runTokenToSubmit) {
            try {
                const res = await window.VexaAPI.finishSortie({
                    run_token: runTokenToSubmit,
                    score: finalRounded,
                    survival_time: Number(survivalTime.toFixed(2)),
                    kills: missilesDestroyed,
                    near_misses: nearMissCount,
                });
                syncProfileToGame(res.profile);
                document.getElementById('final-best').textContent = res.profile.high_score.toLocaleString();
                document.getElementById('final-rewards').textContent =
                    `+${res.credits_earned} CR  /  +${res.xp_earned} XP`;

                const banner = document.getElementById('new-record-banner');
                if (res.leveled_up && res.is_new_best) {
                    banner.textContent = `NEW RECORD & LEVEL UP (LV ${res.profile.level})!`;
                    banner.style.display = 'block';
                } else if (res.leveled_up) {
                    banner.textContent = `PROMOTED TO LEVEL ${res.profile.level} (${res.profile.rank})!`;
                    banner.style.display = 'block';
                } else if (res.is_new_best) {
                    banner.textContent = 'NEW FLIGHT RECORD ACHIEVED!';
                    banner.style.display = 'block';
                }
            } catch (err) {
                document.getElementById('final-rewards').textContent = err.message;
            }
        } else {
            document.getElementById('final-rewards').textContent = 'Offline / Unverified';
        }
    }

    // =========================================================================
    // 6. SIMULATION UPDATE LOOP
    // =========================================================================
    function normalizeAngle(a) {
        while (a > Math.PI) a -= Math.PI * 2;
        while (a < -Math.PI) a += Math.PI * 2;
        return a;
    }

    function update(dt) {
        for (const s of stars) {
            s.y += s.speed * dt;
            if (s.y > height) { s.y = 0; s.x = Math.random() * width; }
        }

        if (gameState === STATE.LOGIN || gameState === STATE.HANGAR || gameState === STATE.START) {
            bgDemo.t += dt * 0.7;
            bgDemo.sweep += dt * 0.55;
            const prevX = bgDemo.jetX, prevY = bgDemo.jetY;
            bgDemo.jetX = width * 0.5 + Math.cos(bgDemo.t) * (width * 0.34);
            bgDemo.jetY = height * 0.5 + Math.sin(bgDemo.t * 2) * (height * 0.24);
            bgDemo.jetAngle = Math.atan2(bgDemo.jetY - prevY, bgDemo.jetX - prevX);
            bgDemo.trail.push({ x: bgDemo.jetX, y: bgDemo.jetY, life: 1 });
            if (bgDemo.trail.length > 40) bgDemo.trail.shift();
            bgDemo.trail.forEach((p) => { p.life -= dt * 1.4; });

            for (const m of bgDemo.missiles) {
                const desired = Math.atan2(bgDemo.jetY - m.y, bgDemo.jetX - m.x);
                const diff = normalizeAngle(desired - m.angle);
                m.angle = normalizeAngle(m.angle + Math.max(-2.2 * dt, Math.min(2.2 * dt, diff)));
                m.x += Math.cos(m.angle) * 210 * dt;
                m.y += Math.sin(m.angle) * 210 * dt;
            }
            return;
        }

        if (gameState !== STATE.PLAYING) return;

        survivalTime += dt;
        score += (20 + survivalTime * 1.4) * multiplier * player.bountyMult * dt;
        if (multiplier > 1.0) {
            multiplierDecayTimer -= dt;
            if (multiplierDecayTimer <= 0) {
                multiplier = Math.max(1.0, +(multiplier - 0.1).toFixed(1));
                multiplierDecayTimer = 0.65;
            }
        }
        if (player.boostCooldown > 0) player.boostCooldown = Math.max(0, player.boostCooldown - dt);
        if (player.boostTimer > 0) player.boostTimer = Math.max(0, player.boostTimer - dt);
        if (player.invulnTimer > 0) player.invulnTimer = Math.max(0, player.invulnTimer - dt);
        if (player.overdriveTimer > 0) player.overdriveTimer = Math.max(0, player.overdriveTimer - dt);
        if (screenShake > 0) screenShake = Math.max(0, screenShake - 38 * dt);
        if (flashAlpha > 0) flashAlpha = Math.max(0, flashAlpha - 1.4 * dt);

        let kx = 0, ky = 0;
        if (keys['ArrowLeft'] || keys['KeyA']) kx -= 1;
        if (keys['ArrowRight'] || keys['KeyD']) kx += 1;
        if (keys['ArrowUp'] || keys['KeyW']) ky -= 1;
        if (keys['ArrowDown'] || keys['KeyS']) ky += 1;

        const hasKeyboardInput = (kx !== 0 || ky !== 0);
        const maxSpeed = player.baseSpeed * (player.overdriveTimer > 0 ? 1.32 : 1.0);

        if (player.boostTimer <= 0) {
            if (controlMode === 'keyboard' || (controlMode === 'auto' && hasKeyboardInput)) {
                if (hasKeyboardInput) {
                    const len = Math.hypot(kx, ky);
                    player.vx += ((kx / len) * maxSpeed - player.vx) * Math.min(1, 14 * dt);
                    player.vy += ((ky / len) * maxSpeed - player.vy) * Math.min(1, 14 * dt);
                } else {
                    player.vx *= Math.pow(0.0015, dt); player.vy *= Math.pow(0.0015, dt);
                }
            } else if ((controlMode === 'pointer' || controlMode === 'auto') && pointer.active) {
                const dx = pointer.x - player.x, dy = pointer.y - player.y, dist = Math.hypot(dx, dy);
                if (dist > 4) {
                    const desiredSpeed = Math.min(maxSpeed, dist * 7.5);
                    player.vx += ((dx / dist) * desiredSpeed - player.vx) * Math.min(1, 15 * dt);
                    player.vy += ((dy / dist) * desiredSpeed - player.vy) * Math.min(1, 15 * dt);
                } else {
                    player.vx *= Math.pow(0.001, dt); player.vy *= Math.pow(0.001, dt);
                }
            } else {
                player.vx *= Math.pow(0.002, dt); player.vy *= Math.pow(0.002, dt);
            }
        }

        player.x += player.vx * dt; player.y += player.vy * dt;
        const pad = 20;
        if (player.x < pad) { player.x = pad; player.vx = Math.max(0, player.vx); }
        if (player.x > width - pad) { player.x = width - pad; player.vx = Math.min(0, player.vx); }
        if (player.y < pad) { player.y = pad; player.vy = Math.max(0, player.vy); }
        if (player.y > height - pad) { player.y = height - pad; player.vy = Math.min(0, player.vy); }

        if (Math.hypot(player.vx, player.vy) > 18) {
            const diff = normalizeAngle(Math.atan2(player.vy, player.vx) - player.angle);
            player.angle = normalizeAngle(player.angle + diff * Math.min(1, 18 * dt));
        }

        if (Math.random() < 0.85) {
            const isBoost = player.boostTimer > 0 || player.overdriveTimer > 0;
            particles.push({
                x: player.x - Math.cos(player.angle) * 16 + (Math.random() - 0.5) * 4,
                y: player.y - Math.sin(player.angle) * 16 + (Math.random() - 0.5) * 4,
                vx: -Math.cos(player.angle) * (90 + Math.random() * 80) + (Math.random() - 0.5) * 35,
                vy: -Math.sin(player.angle) * (90 + Math.random() * 80) + (Math.random() - 0.5) * 35,
                size: isBoost ? 4.2 : 2.8, color: isBoost ? '#ffaa00' : player.primaryColor,
                life: 0.24, maxLife: 0.24, drag: 0.92,
            });
        }

        spawnTimer -= dt;
        const maxConcurrentMissiles = Math.min(14, 3 + Math.floor(survivalTime / 6));
        if (spawnTimer <= 0 && missiles.length < maxConcurrentMissiles) {
            spawnMissile();
            if (survivalTime > 20 && Math.random() < 0.35 && missiles.length < maxConcurrentMissiles) spawnMissile();
            spawnTimer = Math.max(0.85, 2.5 - survivalTime * 0.025);
        }

        powerupTimer -= dt;
        if (powerupTimer <= 0 && powerups.length < 2) {
            spawnPowerup();
            powerupTimer = (8.5 + Math.random() * 4.5) / Math.max(1, player.powerupRateMult);
        }

        for (let i = powerups.length - 1; i >= 0; i--) {
            const p = powerups[i];
            p.pulse += dt * 4.5; p.life -= dt;
            if (p.life <= 0) { powerups.splice(i, 1); continue; }
            if (Math.hypot(player.x - p.x, player.y - p.y) <= player.radius + p.radius + 4) {
                activatePowerup(p); powerups.splice(i, 1);
            }
        }

        for (let i = missiles.length - 1; i >= 0; i--) {
            const m = missiles[i];
            m.life -= dt;
            if (m.life <= 0) { createExplosion(m.x, m.y, m.color, 0.65); missiles.splice(i, 1); continue; }

            let desiredAngle = Math.atan2(player.y - m.y, player.x - m.x);
            if (m.wobbleTimer > 0) { m.wobbleTimer -= dt; desiredAngle += Math.sin(survivalTime * 28) * 1.3; }
            const maxTurn = m.turnRate * dt;
            m.angle = normalizeAngle(m.angle + Math.max(-maxTurn, Math.min(maxTurn, normalizeAngle(desiredAngle - m.angle))));
            m.x += Math.cos(m.angle) * m.speed * dt; m.y += Math.sin(m.angle) * m.speed * dt;

            m.smokeTimer -= dt;
            if (m.smokeTimer <= 0) {
                m.smokeTimer = 0.025;
                particles.push({
                    x: m.x - Math.cos(m.angle) * 12, y: m.y - Math.sin(m.angle) * 12,
                    vx: (Math.random() - 0.5) * 24, vy: (Math.random() - 0.5) * 24,
                    size: m.type === 'heavy' ? 4.2 : 3.0, color: m.trailColor, life: 0.45, maxLife: 0.45, drag: 0.96,
                });
            }

            const distToPlayer = Math.hypot(player.x - m.x, player.y - m.y);
            const hitDist = player.radius + m.radius - 2;
            if (distToPlayer <= hitDist) {
                if (player.invulnTimer > 0) {
                    createExplosion(m.x, m.y, '#00f0ff', 0.95); missiles.splice(i, 1); missilesDestroyed++;
                    const pts = Math.round(150 * multiplier * player.bountyMult); score += pts;
                    addPopup(m.x, m.y - 14, `FLARE DEFLECT! +${pts}`, '#00f0ff', 1.1); continue;
                } else if (player.shield) {
                    player.shield = false; player.invulnTimer = 1.1 + player.invulnBonus; sfx.shieldBreak();
                    createExplosion(m.x, m.y, '#00f0ff', 1.15); missiles.splice(i, 1);
                    addPopup(player.x, player.y - 24, 'SHIELD ABSORBED!', '#00f0ff', 1.2); continue;
                } else {
                    endGame();
                    return;
                }
            } else if (!m.grazed && distToPlayer <= hitDist + 34 + player.grazeBonusPx) {
                m.grazed = true; nearMissCount++;
                multiplier = Math.min(5.0, +(multiplier + 0.2).toFixed(1)); multiplierDecayTimer = 3.8;
                const bonus = Math.round(50 * multiplier * player.bountyMult); score += bonus; sfx.nearMiss(nearMissCount);
                addPopup(player.x, player.y - 22, `NEAR MISS! +${bonus}`, '#ffaa00', 1.05);
            }
        }

        const toRemove = new Set();
        for (let i = 0; i < missiles.length; i++) {
            if (toRemove.has(i)) continue;
            for (let j = i + 1; j < missiles.length; j++) {
                if (toRemove.has(j)) continue;
                const m1 = missiles[i], m2 = missiles[j];
                if (Math.hypot(m1.x - m2.x, m1.y - m2.y) <= m1.radius + m2.radius + 3) {
                    toRemove.add(i); toRemove.add(j);
                    const midX = (m1.x + m2.x) * 0.5, midY = (m1.y + m2.y) * 0.5;
                    createExplosion(midX, midY, '#ffaa00', 1.35);
                    missilesDestroyed += 2;
                    multiplier = Math.min(5.0, +(multiplier + 0.4).toFixed(1)); multiplierDecayTimer = 4.5;
                    const killBonus = Math.round(250 * multiplier * player.bountyMult); score += killBonus;
                    addPopup(midX, midY - 16, `MID-AIR KILL! +${killBonus}`, '#00e676', 1.25);
                }
            }
        }
        if (toRemove.size > 0) missiles = missiles.filter((_, idx) => !toRemove.has(idx));

        for (let i = particles.length - 1; i >= 0; i--) {
            const pt = particles[i]; pt.life -= dt;
            if (pt.life <= 0) { particles.splice(i, 1); continue; }
            pt.vx *= pt.drag; pt.vy *= pt.drag; pt.x += pt.vx * dt; pt.y += pt.vy * dt;
        }
        for (let i = shockwaves.length - 1; i >= 0; i--) {
            const sw = shockwaves[i];
            sw.radius += (sw.maxRadius - sw.radius) * Math.min(1, 10 * dt); sw.alpha -= 2.1 * dt;
            if (sw.alpha <= 0) shockwaves.splice(i, 1);
        }
        for (let i = popups.length - 1; i >= 0; i--) {
            const pop = popups[i]; pop.life -= dt;
            if (pop.life <= 0) { popups.splice(i, 1); continue; }
            pop.y += pop.vy * dt; pop.vy *= 0.94;
        }
        updateHUD();
    }

    // =========================================================================
    // 7. RENDERING ENGINE
    // =========================================================================
    function drawBackground() {
        const bgGrad = ctx.createRadialGradient(width * 0.5, height * 0.5, 40, width * 0.5, height * 0.5, Math.max(width, height) * 0.75);
        bgGrad.addColorStop(0, '#0c182e');
        bgGrad.addColorStop(1, '#050914');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, width, height);

        const gridSize = 64;
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.05)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x <= width; x += gridSize) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
        for (let y = 0; y <= height; y += gridSize) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
        ctx.stroke();

        const cx = width * 0.5, cy = height * 0.5;
        const maxR = Math.max(width, height) * 0.6;
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.06)';
        for (let r = 140; r <= maxR; r += 160) {
            ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
        }

        if (gameState === STATE.LOGIN || gameState === STATE.HANGAR || gameState === STATE.START) {
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(bgDemo.sweep);
            const grad = ctx.createLinearGradient(0, 0, maxR, 0);
            grad.addColorStop(0, 'rgba(0, 240, 255, 0.14)');
            grad.addColorStop(1, 'rgba(0, 240, 255, 0)');
            ctx.fillStyle = grad;
            ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, maxR, -0.22, 0); ctx.closePath(); ctx.fill();
            ctx.restore();

            for (const pt of bgDemo.trail) {
                if (pt.life <= 0) continue;
                ctx.fillStyle = `rgba(0, 240, 255, ${pt.life * 0.45})`;
                ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.life * 3.5, 0, Math.PI * 2); ctx.fill();
            }
            ctx.save();
            ctx.translate(bgDemo.jetX, bgDemo.jetY);
            ctx.rotate(bgDemo.jetAngle);
            ctx.shadowColor = '#00f0ff'; ctx.shadowBlur = 14;
            ctx.beginPath();
            ctx.moveTo(18, 0); ctx.lineTo(-8, -12); ctx.lineTo(-4, 0); ctx.lineTo(-8, 12); ctx.closePath();
            ctx.fillStyle = '#e2f1ff'; ctx.fill();
            ctx.restore();
            for (const m of bgDemo.missiles) {
                ctx.save();
                ctx.translate(m.x, m.y); ctx.rotate(m.angle);
                ctx.shadowColor = m.color; ctx.shadowBlur = 10;
                ctx.fillStyle = m.color;
                ctx.beginPath(); ctx.moveTo(12, 0); ctx.lineTo(-8, -4.5); ctx.lineTo(-5, 0); ctx.lineTo(-8, 4.5); ctx.closePath(); ctx.fill();
                ctx.restore();
            }
        }

        for (const s of stars) {
            ctx.fillStyle = `rgba(180, 225, 255, ${s.alpha})`;
            ctx.fillRect(s.x, s.y, s.size, s.size);
        }
    }

    function drawPowerups() {
        const colorMap = { shield: '#00f0ff', emp: '#00e676', overdrive: '#ffaa00' };
        const labelMap = { shield: 'SHD', emp: 'EMP', overdrive: 'OVR' };
        for (const p of powerups) {
            const col = colorMap[p.kind];
            ctx.save(); ctx.translate(p.x, p.y);
            ctx.beginPath(); ctx.arc(0, 0, p.radius * (1 + Math.sin(p.pulse) * 0.14) * 1.35, 0, Math.PI * 2);
            ctx.strokeStyle = col; ctx.globalAlpha = 0.35; ctx.lineWidth = 2; ctx.stroke();
            ctx.globalAlpha = 1; ctx.beginPath(); ctx.arc(0, 0, p.radius, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(9, 16, 30, 0.9)'; ctx.fill(); ctx.strokeStyle = col; ctx.lineWidth = 2.5; ctx.stroke();
            ctx.fillStyle = col; ctx.font = '800 10px "JetBrains Mono", monospace';
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(labelMap[p.kind], 0, 0.5);
            ctx.restore();
        }
    }

    function drawPlayer() {
        if (gameState !== STATE.PLAYING && gameState !== STATE.PAUSED) return;
        ctx.save(); ctx.translate(player.x, player.y);
        ctx.beginPath(); ctx.arc(0, 0, player.radius + 32 + player.grazeBonusPx, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.08)'; ctx.lineWidth = 1; ctx.stroke();
        if (player.shield) {
            ctx.beginPath(); ctx.arc(0, 0, player.radius + 11, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(0, 240, 255, 0.12)'; ctx.fill();
            ctx.strokeStyle = `rgba(0, 240, 255, ${0.65 + Math.sin(performance.now() * 0.008) * 0.2})`;
            ctx.lineWidth = 2.5; ctx.stroke();
        }
        if (player.invulnTimer > 0 && player.boostTimer <= 0) ctx.globalAlpha = 0.55 + Math.sin(performance.now() * 0.04) * 0.35;
        ctx.rotate(player.angle);
        const outlineColor = player.overdriveTimer > 0 ? '#ffaa00' : player.primaryColor;
        ctx.shadowColor = outlineColor; ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.moveTo(20, 0); ctx.lineTo(-8, -14); ctx.lineTo(-4, -5); ctx.lineTo(-15, -8);
        ctx.lineTo(-12, 0); ctx.lineTo(-15, 8); ctx.lineTo(-4, 5); ctx.lineTo(-8, 14); ctx.closePath();
        ctx.fillStyle = player.accentColor; ctx.fill();
        ctx.lineWidth = 1.8; ctx.strokeStyle = outlineColor; ctx.stroke();
        ctx.beginPath(); ctx.ellipse(4, 0, 6.5, 2.8, 0, 0, Math.PI * 2); ctx.fillStyle = player.primaryColor; ctx.fill();
        ctx.restore();
    }

    function drawMissilesAndWarnings() {
        const edgePad = 24;
        for (const m of missiles) {
            if (m.x < 0 || m.x > width || m.y < 0 || m.y > height) {
                const clampedX = Math.max(edgePad, Math.min(width - edgePad, m.x));
                const clampedY = Math.max(edgePad, Math.min(height - edgePad, m.y));
                ctx.save(); ctx.translate(clampedX, clampedY); ctx.rotate(Math.atan2(m.y - clampedY, m.x - clampedX));
                ctx.globalAlpha = 0.7 + Math.sin(performance.now() * 0.018) * 0.3;
                ctx.fillStyle = m.color; ctx.shadowColor = m.color; ctx.shadowBlur = 10;
                ctx.beginPath(); ctx.moveTo(10, 0); ctx.lineTo(-7, -7); ctx.lineTo(-4, 0); ctx.lineTo(-7, 7); ctx.closePath(); ctx.fill();
                ctx.restore(); continue;
            }
            ctx.save(); ctx.translate(m.x, m.y); ctx.rotate(m.angle);
            ctx.shadowColor = m.color; ctx.shadowBlur = 12;
            const len = m.type === 'heavy' ? 16 : 13, wid = m.type === 'heavy' ? 6.5 : 4.8;
            ctx.beginPath(); ctx.moveTo(len, 0); ctx.lineTo(-len * 0.6, -wid); ctx.lineTo(-len * 0.4, 0); ctx.lineTo(-len * 0.6, wid); ctx.closePath();
            ctx.fillStyle = m.color; ctx.fill();
            ctx.beginPath(); ctx.moveTo(len, 0); ctx.lineTo(len * 0.35, -wid * 0.45); ctx.lineTo(len * 0.35, wid * 0.45); ctx.closePath();
            ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.restore();
        }
    }

    function drawEffectsAndPopups() {
        for (const sw of shockwaves) {
            ctx.save(); ctx.beginPath(); ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
            ctx.strokeStyle = sw.color; ctx.globalAlpha = Math.max(0, sw.alpha); ctx.lineWidth = sw.lineWidth; ctx.stroke(); ctx.restore();
        }
        for (const pt of particles) {
            const alpha = Math.max(0, pt.life / pt.maxLife);
            ctx.save(); ctx.globalAlpha = alpha; ctx.fillStyle = pt.color;
            ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.size * alpha, 0, Math.PI * 2); ctx.fill(); ctx.restore();
        }
        for (const pop of popups) {
            ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, (pop.life / pop.maxLife) * 1.4));
            ctx.font = `800 ${Math.round(14 * pop.scale)}px "Chakra Petch", sans-serif`;
            ctx.textAlign = 'center'; ctx.fillStyle = pop.color; ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = 6;
            ctx.fillText(pop.text, pop.x, pop.y); ctx.restore();
        }
        if (flashAlpha > 0) {
            ctx.save(); ctx.fillStyle = flashColor; ctx.globalAlpha = flashAlpha; ctx.fillRect(0, 0, width, height); ctx.restore();
        }
    }

    function render() {
        ctx.save();
        if (screenShake > 0) ctx.translate((Math.random() - 0.5) * screenShake, (Math.random() - 0.5) * screenShake);
        drawBackground();
        drawPowerups();
        drawMissilesAndWarnings();
        drawPlayer();
        drawEffectsAndPopups();
        ctx.restore();
    }

    function gameLoop(timestamp) {
        if (!lastTime) lastTime = timestamp;
        const dt = Math.min(0.05, (timestamp - lastTime) / 1000);
        lastTime = timestamp;
        update(dt);
        render();
        requestAnimationFrame(gameLoop);
    }

    // =========================================================================
    // 8. INPUT & UI EVENT LISTENERS
    // =========================================================================
    window.addEventListener('keydown', (e) => {
        keys[e.code] = true;
        if (gameState === STATE.LOGIN || gameState === STATE.HANGAR) return;
        if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
            if (gameState === STATE.START || gameState === STATE.GAMEOVER) { e.preventDefault(); startGame(); }
            else if (gameState === STATE.PLAYING) { e.preventDefault(); triggerFlareDash(); }
        } else if (e.code === 'Enter') {
            if (gameState === STATE.START || gameState === STATE.GAMEOVER) { e.preventDefault(); startGame(); }
        } else if (e.code === 'KeyP' || e.code === 'Escape') {
            if (gameState === STATE.PLAYING || gameState === STATE.PAUSED) togglePause();
        }
    });
    window.addEventListener('keyup', (e) => { keys[e.code] = false; });

    canvas.addEventListener('mousemove', (e) => {
        const rect = canvas.getBoundingClientRect();
        pointer.x = e.clientX - rect.left; pointer.y = e.clientY - rect.top; pointer.active = true;
    });
    canvas.addEventListener('mousedown', (e) => { if (e.button === 0 && gameState === STATE.PLAYING) triggerFlareDash(); });
    canvas.addEventListener('touchstart', (e) => {
        if (e.touches.length > 0) { const r = canvas.getBoundingClientRect(); pointer.x = e.touches[0].clientX - r.left; pointer.y = e.touches[0].clientY - r.top; pointer.active = true; }
    }, { passive: true });
    canvas.addEventListener('touchmove', (e) => {
        if (e.touches.length > 0) { const r = canvas.getBoundingClientRect(); pointer.x = e.touches[0].clientX - r.left; pointer.y = e.touches[0].clientY - r.top; pointer.active = true; }
    }, { passive: true });

    document.getElementById('mobile-boost-btn').addEventListener('pointerdown', (e) => { e.stopPropagation(); triggerFlareDash(); });
    document.getElementById('btn-start').addEventListener('click', startGame);
    document.getElementById('btn-restart').addEventListener('click', startGame);
    document.getElementById('btn-restart-pause').addEventListener('click', startGame);
    document.getElementById('btn-pause').addEventListener('click', togglePause);
    document.getElementById('btn-resume').addEventListener('click', togglePause);

    function returnToHangar() {
        if (activeProfile) {
            openHangar(activeProfile);
        }
    }
    document.getElementById('btn-back-hangar').addEventListener('click', returnToHangar);
    document.getElementById('btn-hangar-pause').addEventListener('click', returnToHangar);
    document.getElementById('btn-hangar-gameover').addEventListener('click', returnToHangar);

    document.getElementById('btn-mute').addEventListener('click', () => {
        sfx.init();
        document.getElementById('mute-label').textContent = sfx.toggleMute() ? 'SFX: OFF' : 'SFX: ON';
    });

    const modeModes = ['auto', 'pointer', 'keyboard'];
    const modeNames = { auto: 'AUTO-DUAL', pointer: 'POINTER', keyboard: 'KEYBOARD' };
    function setControlMode(mode) {
        controlMode = mode;
        document.getElementById('control-mode-label').textContent = modeNames[mode];
        document.querySelectorAll('#start-mode-selector .mode-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.mode === mode);
        });
    }
    document.querySelectorAll('#start-mode-selector .mode-btn').forEach((btn) => {
        btn.addEventListener('click', () => setControlMode(btn.dataset.mode));
    });
    document.getElementById('btn-control-mode').addEventListener('click', () => {
        setControlMode(modeModes[(modeModes.indexOf(controlMode) + 1) % modeModes.length]);
    });

    requestAnimationFrame(gameLoop);
})();
