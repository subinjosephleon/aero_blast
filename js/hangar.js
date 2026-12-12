(() => {
    'use strict';

    const EMBLEM_SVGS = {
        viper: '<path d="M5 7 L12 20 L19 7" stroke="currentColor" stroke-width="2.4" fill="none"/><path d="M9 7 L12 13 L15 7" stroke="#ff2a55" stroke-width="2" fill="none"/>',
        falcon: '<path d="M12 3 L21 12 L16 12 L19 20 L12 16 L5 20 L8 12 L3 12 Z" stroke="currentColor" stroke-width="1.8" fill="none"/>',
        delta: '<polygon points="12,3 21,19 12,15 3,19" stroke="currentColor" stroke-width="2" fill="none"/>',
        nova: '<circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="2" fill="none"/><path d="M12 2 V6 M12 18 V22 M2 12 H6 M18 12 H22 M5 5 L8 8 M16 16 L19 19 M19 5 L16 8 M8 16 L5 19" stroke="currentColor" stroke-width="1.8"/>',
        shield: '<path d="M12 3 L19 6 V12 C19 16.5 16 19.5 12 21 C8 19.5 5 16.5 5 12 V6 Z" stroke="currentColor" stroke-width="2" fill="none"/>',
        apex: '<polygon points="12,2 20,8 17,20 7,20 4,8" stroke="currentColor" stroke-width="2" fill="none"/><circle cx="12" cy="12" r="2.2" fill="#ff2a55"/>',
    };

    const SKIN_COLORS = {
        'viper-cyan': { primary: '#00f0ff', accent: '#e2f1ff' },
        'crimson-fury': { primary: '#ff2a55', accent: '#ffe4e8' },
        'solar-gold': { primary: '#ffaa00', accent: '#fff3d6' },
        'emerald-ghost': { primary: '#00e676', accent: '#d8ffea' },
        'stealth-violet': { primary: '#b84dff', accent: '#f1dcff' },
    };

    const hangarDust = Array.from({ length: 42 }, () => ({
        x: Math.random(),
        y: Math.random(),
        r: Math.random() * 1.6 + 0.6,
        vx: (Math.random() - 0.5) * 0.018,
        vy: -(0.008 + Math.random() * 0.02),
        alpha: Math.random() * 0.35 + 0.1,
    }));

    let catalog = null;
    let currentProfile = null;
    let onLaunchCallback = null;
    let onLogoutCallback = null;
    let previewTick = 0;
    let previewRaf = null;
    let quickStatKey = null;
    let activeLobbyTab = 'lobby';
    let parallaxX = 0;
    let parallaxY = 0;
    let targetParallaxX = 0;
    let targetParallaxY = 0;

    const hangarOverlay = document.getElementById('hangar-overlay');
    const toastEl = document.getElementById('hangar-toast');

    function setToast(msg, isError = false) {
        toastEl.style.color = isError ? '#ff2a55' : '#00e676';
        toastEl.textContent = msg;
    }

    function el(tag, className, textContent = null) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (textContent !== null) node.textContent = textContent;
        return node;
    }

    function renderEmblemSvg(emblemId) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '26');
        svg.setAttribute('height', '26');
        svg.innerHTML = EMBLEM_SVGS[emblemId] || EMBLEM_SVGS.viper;
        return svg;
    }

    function updateHeaderAndLobbyMeta(profile) {
        document.getElementById('hangar-callsign').textContent = profile.callsign;
        document.getElementById('hangar-rank-pill').textContent = `LV ${profile.level} · ${profile.rank}`;
        document.getElementById('hangar-credits').textContent = `${profile.credits.toLocaleString()} CR`;
        document.getElementById('lobby-best-score').textContent = profile.high_score.toLocaleString();

        const pct = Math.min(100, Math.round((profile.xp_into_level / Math.max(1, profile.xp_for_next)) * 100));
        document.getElementById('hangar-xp-bar').style.width = `${pct}%`;
        document.getElementById('hangar-xp-text').textContent =
            `${profile.xp_into_level} / ${profile.xp_for_next} XP`;

        document.getElementById('hangar-emblem').replaceChildren(renderEmblemSvg(profile.avatar_emblem));

        const providerLabel =
            profile.auth_provider === 'google'
                ? 'GOOGLE'
                : profile.auth_provider === 'guest'
                  ? 'GUEST'
                  : 'VERIFIED';
        document.getElementById('hangar-sec-pill').textContent = providerLabel;

        const skinMeta = catalog && catalog.skins && catalog.skins[profile.ship_skin];
        const skinName = skinMeta ? skinMeta.name.toUpperCase() : profile.ship_skin.toUpperCase();
        document.getElementById('lobby-skin-tag').textContent = skinName;
        document.getElementById('lobby-bio-quote').textContent = profile.bio || 'Ready for intercept.';

        document.getElementById('lobby-region-badge').textContent = (profile.server_region || 'asia').toUpperCase();
        document.getElementById('lobby-squad-callsign').textContent = profile.callsign;
        document.getElementById('lobby-squad-rank').textContent = `LV ${profile.level} · ${profile.rank}`;

        document.querySelectorAll('#lobby-mode-pills .ff-mode-pill').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.mode === (profile.control_mode || 'auto'));
        });
    }

    function renderCombatSummary(profile) {
        const stats = profile.combat_stats;
        const speedPx = Math.round(370 * stats.speed_multiplier);
        document.getElementById('stat-speed').textContent = `${speedPx} px/s`;
        document.getElementById('stat-cooldown').textContent = `${stats.flare_cooldown.toFixed(2)}s`;
        document.getElementById('stat-shield').textContent = stats.starting_shield ? 'ACTIVE' : 'OFFLINE';
        document.getElementById('stat-bounty').textContent = `${stats.bounty_multiplier.toFixed(2)}x`;
    }

    function updateQuickUpgradeCard(profile) {
        if (!catalog || !catalog.upgrades) return;
        const nameEl = document.getElementById('quick-upg-name');
        const btn = document.getElementById('btn-quick-upgrade');

        let candidate = null;
        for (const [statKey, spec] of Object.entries(catalog.upgrades)) {
            const lvl = profile.upgrades[statKey] || 0;
            if (lvl < spec.max_level) {
                const cost = spec.costs[lvl];
                if (!candidate || cost < candidate.cost) {
                    candidate = { statKey, name: spec.name, lvl, cost };
                }
            }
        }

        if (!candidate) {
            quickStatKey = null;
            nameEl.textContent = 'All Subsystems Maxed!';
            btn.textContent = 'MAX LOADOUT';
            btn.disabled = true;
            return;
        }

        quickStatKey = candidate.statKey;
        nameEl.textContent = `${candidate.name} (LV ${candidate.lvl + 1})`;
        btn.textContent = `UPGRADE // ${candidate.cost} CR`;
        btn.disabled = profile.credits < candidate.cost;
    }

    function renderUpgrades(profile) {
        if (!catalog || !catalog.upgrades) return;
        const container = document.getElementById('upgrade-list');
        container.replaceChildren();

        for (const [statKey, spec] of Object.entries(catalog.upgrades)) {
            const lvl = profile.upgrades[statKey] || 0;
            const isMax = lvl >= spec.max_level;
            const cost = isMax ? 0 : spec.costs[lvl];

            const card = el('div', 'upgrade-card');
            const meta = el('div', 'upgrade-meta');

            const title = el('h3');
            title.appendChild(document.createTextNode(spec.name + ' '));
            title.appendChild(el('span', 'code-tag', `${spec.code} LV ${lvl}/${spec.max_level}`));
            meta.appendChild(title);
            meta.appendChild(el('p', null, spec.effect_per_lvl));

            const pips = el('div', 'pips');
            for (let i = 0; i < spec.max_level; i++) {
                pips.appendChild(el('div', i < lvl ? 'pip filled' : 'pip'));
            }
            meta.appendChild(pips);

            const action = el('div', 'upgrade-action');
            const btn = el('button', 'mini-btn' + (isMax ? '' : ' amber'));
            btn.type = 'button';
            if (isMax) {
                btn.textContent = 'MAXED OUT';
                btn.disabled = true;
            } else {
                btn.textContent = `UPGRADE // ${cost} CR`;
                btn.disabled = profile.credits < cost;
                btn.addEventListener('click', async () => {
                    btn.disabled = true;
                    try {
                        const res = await window.VexaAPI.purchaseUpgrade(statKey);
                        applyProfile(res.profile);
                        setToast(`Upgraded ${spec.name} to Level ${res.profile.upgrades[statKey]}!`);
                    } catch (err) {
                        setToast(err.message, true);
                        btn.disabled = false;
                    }
                });
            }
            action.appendChild(btn);
            card.append(meta, action);
            container.appendChild(card);
        }
    }

    function renderSkins(profile) {
        if (!catalog || !catalog.skins) return;
        const container = document.getElementById('skin-list');
        container.replaceChildren();

        for (const [skinId, skin] of Object.entries(catalog.skins)) {
            const owned = profile.unlocked_skins.includes(skinId);
            const equipped = profile.ship_skin === skinId;

            const row = el('div', 'skin-item' + (equipped ? ' equipped' : ''));
            const swatch = el('span', 'skin-swatch');
            swatch.style.background = skin.primary;

            const info = el('div', 'skin-info');
            info.appendChild(el('strong', null, skin.name));
            const subText = equipped
                ? 'EQUIPPED'
                : owned
                  ? 'OWNED // READY'
                  : `LV ${skin.min_level}+ // ${skin.cost} CR`;
            info.appendChild(el('span', null, subText));

            const btn = el('button', 'mini-btn' + (!owned ? ' amber' : ''));
            btn.type = 'button';
            if (equipped) {
                btn.textContent = 'EQUIPPED';
                btn.disabled = true;
            } else if (owned) {
                btn.textContent = 'EQUIP';
            } else {
                btn.textContent = `UNLOCK ${skin.cost} CR`;
                btn.disabled = profile.level < skin.min_level || profile.credits < skin.cost;
            }

            btn.addEventListener('click', async () => {
                btn.disabled = true;
                try {
                    const res = await window.VexaAPI.selectSkin(skinId);
                    applyProfile(res.profile);
                    setToast(`${skin.name} livery equipped.`);
                } catch (err) {
                    setToast(err.message, true);
                    btn.disabled = false;
                }
            });

            row.append(swatch, info, btn);
            container.appendChild(row);
        }
    }

    function renderProfileTab(profile) {
        document.getElementById('prof-callsign').value = profile.callsign;
        document.getElementById('prof-bio').value = profile.bio || '';
        document.getElementById('prof-region').value = profile.server_region || 'asia';
        document.getElementById('prof-control').value = profile.control_mode || 'auto';

        document.getElementById('prof-best-score').textContent = profile.high_score.toLocaleString();
        document.getElementById('prof-best-time').textContent = `${profile.best_time.toFixed(1)}s`;
        document.getElementById('prof-sorties').textContent = String(profile.total_sorties);
        document.getElementById('prof-kills').textContent =
            `${profile.total_kills} / ${profile.total_near_misses}`;

        const picker = document.getElementById('emblem-picker');
        picker.replaceChildren();
        for (const emblemId of Object.keys(EMBLEM_SVGS)) {
            const btn = el('button', 'emblem-opt' + (profile.avatar_emblem === emblemId ? ' active' : ''));
            btn.type = 'button';
            btn.title = emblemId.toUpperCase();
            btn.appendChild(renderEmblemSvg(emblemId));
            btn.addEventListener('click', async () => {
                try {
                    const res = await window.VexaAPI.updateProfile({ avatar_emblem: emblemId });
                    applyProfile(res.profile);
                    setToast(`Squadron emblem updated to ${emblemId.toUpperCase()}.`);
                } catch (err) {
                    setToast(err.message, true);
                }
            });
            picker.appendChild(btn);
        }
    }

    function renderSecurityTab(profile) {
        document.getElementById('sec-provider-badge').textContent =
            profile.auth_provider.toUpperCase() + (profile.email ? ` (${profile.email})` : '');
        const currentWrap = document.getElementById('sec-current-wrap');
        const upgradeCallsignWrap = document.getElementById('sec-upgrade-callsign-wrap');
        const secHeading = document.getElementById('sec-form-title');

        if (profile.auth_provider === 'local') {
            currentWrap.classList.remove('hidden');
            upgradeCallsignWrap.classList.add('hidden');
            secHeading.textContent = 'Rotate Access Key (PBKDF2-SHA256)';
        } else {
            currentWrap.classList.add('hidden');
            upgradeCallsignWrap.classList.remove('hidden');
            document.getElementById('sec-new-callsign').value = profile.callsign;
            secHeading.textContent = 'Bind Permanent Callsign & Access Key';
        }
    }

    async function loadLeaderboardAndHistory() {
        try {
            const [lbRes, histRes] = await Promise.all([
                window.VexaAPI.getLeaderboard(),
                window.VexaAPI.getHistory(),
            ]);

            const lbBody = document.getElementById('leaderboard-tbody');
            lbBody.replaceChildren();
            if (!lbRes.leaderboard || lbRes.leaderboard.length === 0) {
                const tr = el('tr');
                const td = el('td', null, 'No verified sorties recorded yet. Be the first!');
                td.colSpan = 5;
                tr.appendChild(td);
                lbBody.appendChild(tr);
            } else {
                for (const row of lbRes.leaderboard) {
                    const tr = el('tr');
                    tr.appendChild(el('td', null, `#${row.rank}`));
                    tr.appendChild(el('td', null, row.callsign));
                    tr.appendChild(el('td', null, `LV ${row.level}`));
                    tr.appendChild(el('td', null, row.high_score.toLocaleString()));
                    tr.appendChild(el('td', null, `${row.best_time.toFixed(1)}s`));
                    lbBody.appendChild(tr);
                }
            }

            const histBody = document.getElementById('history-tbody');
            histBody.replaceChildren();
            if (!histRes.history || histRes.history.length === 0) {
                const tr = el('tr');
                const td = el('td', null, 'Complete a sortie to log flight telemetry.');
                td.colSpan = 5;
                tr.appendChild(td);
                histBody.appendChild(tr);
            } else {
                for (const h of histRes.history) {
                    const tr = el('tr');
                    tr.appendChild(el('td', null, h.score.toLocaleString()));
                    tr.appendChild(el('td', null, `${h.survival_time.toFixed(1)}s`));
                    tr.appendChild(el('td', null, `${h.kills} / ${h.near_misses}`));
                    tr.appendChild(el('td', null, `+${h.credits_earned} CR`));
                    tr.appendChild(el('td', null, `+${h.xp_earned} XP`));
                    histBody.appendChild(tr);
                }
            }
        } catch (err) {
            setToast(err.message, true);
        }
    }

    function drawPreviewJet() {
        const canvas = document.getElementById('hangar-jet-canvas');
        if (!canvas || hangarOverlay.classList.contains('hidden')) {
            previewRaf = null;
            return;
        }

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssW = canvas.clientWidth || window.innerWidth;
        const cssH = canvas.clientHeight || window.innerHeight;
        const targetW = Math.floor(cssW * dpr);
        const targetH = Math.floor(cssH * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
        }

        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const w = cssW;
        const h = cssH;
        previewTick += 0.02;

        parallaxX += (targetParallaxX - parallaxX) * 0.08;
        parallaxY += (targetParallaxY - parallaxY) * 0.08;

        const skinId = currentProfile ? currentProfile.ship_skin : 'viper-cyan';
        const colors = SKIN_COLORS[skinId] || SKIN_COLORS['viper-cyan'];
        const hasShield = currentProfile && currentProfile.combat_stats.starting_shield;

        // 1. Atmospheric Carrier Hangar Sky / Steel Backdrop
        const skyGrad = ctx.createLinearGradient(0, 0, 0, h);
        skyGrad.addColorStop(0, '#09101b');
        skyGrad.addColorStop(0.55, '#111b2c');
        skyGrad.addColorStop(0.57, '#0a0f18');
        skyGrad.addColorStop(1, '#06090f');
        ctx.fillStyle = skyGrad;
        ctx.fillRect(0, 0, w, h);

        const horizonY = h * 0.56;
        const cx = w * 0.5 + parallaxX * 14;

        // Warm hangar floodlight from upper-left & cool twilight rim from right
        const warmSpot = ctx.createRadialGradient(w * 0.34, h * 0.14, 10, w * 0.38, h * 0.32, w * 0.52);
        warmSpot.addColorStop(0, 'rgba(245, 166, 35, 0.14)');
        warmSpot.addColorStop(1, 'rgba(245, 166, 35, 0)');
        ctx.fillStyle = warmSpot;
        ctx.fillRect(0, 0, w, h);

        const coolRim = ctx.createRadialGradient(w * 0.72, h * 0.25, 10, w * 0.65, h * 0.4, w * 0.48);
        coolRim.addColorStop(0, `${colors.primary}1a`);
        coolRim.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = coolRim;
        ctx.fillRect(0, 0, w, h);

        // Hangar ceiling structural ribs
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
        ctx.lineWidth = 2;
        for (let i = -3; i <= 3; i++) {
            const topX = w * 0.5 + i * (w * 0.17) + parallaxX * 6;
            const botX = w * 0.5 + i * (w * 0.1) + parallaxX * 2;
            ctx.beginPath();
            ctx.moveTo(topX, 0);
            ctx.lineTo(botX, horizonY);
            ctx.stroke();
        }

        // Horizon glow line
        const hGlow = ctx.createLinearGradient(0, horizonY - 2, 0, horizonY + 4);
        hGlow.addColorStop(0, 'rgba(255,255,255,0)');
        hGlow.addColorStop(0.5, 'rgba(148, 163, 184, 0.24)');
        hGlow.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = hGlow;
        ctx.fillRect(0, horizonY - 2, w, 6);

        // 2. Perspective Carrier Deck Floor
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, horizonY, w, h - horizonY);
        ctx.clip();

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
        ctx.lineWidth = 1;
        for (let i = -8; i <= 8; i++) {
            ctx.beginPath();
            ctx.moveTo(w * 0.5 + i * 36 + parallaxX * 3, horizonY);
            ctx.lineTo(w * 0.5 + i * 260 + parallaxX * 18, h);
            ctx.stroke();
        }
        for (let row = 1; row <= 6; row++) {
            const t = Math.pow(row / 6, 1.85);
            const y = horizonY + t * (h - horizonY);
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
        }

        // Subtle painted runway centerline dashes
        ctx.fillStyle = 'rgba(245, 166, 35, 0.22)';
        for (let d = 0; d < 4; d++) {
            const t1 = 0.14 + d * 0.22;
            const t2 = t1 + 0.09;
            const y1 = horizonY + t1 * (h - horizonY);
            const y2 = horizonY + t2 * (h - horizonY);
            const hw1 = 3 + t1 * 8;
            const hw2 = 3 + t2 * 8;
            ctx.beginPath();
            ctx.moveTo(cx - hw1, y1);
            ctx.lineTo(cx + hw1, y1);
            ctx.lineTo(cx + hw2, y2);
            ctx.lineTo(cx - hw2, y2);
            ctx.closePath();
            ctx.fill();
        }

        // Subtle deck stencil
        ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
        ctx.font = '700 13px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('DECK 04 // CATAPULT READY', cx, h * 0.77);
        ctx.restore();

        // Ambient hangar dust motes
        for (const sp of hangarDust) {
            sp.x += sp.vx * 0.016;
            sp.y += sp.vy * 0.016;
            if (sp.y < 0) {
                sp.y = 0.85;
                sp.x = Math.random();
            }
            if (sp.x < 0) sp.x = 1;
            if (sp.x > 1) sp.x = 0;
            ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
            ctx.globalAlpha = sp.alpha;
            ctx.beginPath();
            ctx.arc(sp.x * w, sp.y * h, sp.r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;

        // 3. Grounded Contact Shadow & Thrust Reflection on Deck
        let jetCenterY = h * 0.48 + Math.sin(previewTick * 1.5) * 6 + parallaxY * 10;
        const spacerEl = document.querySelector('.ff-hero-spacer');
        if (spacerEl && activeLobbyTab === 'lobby') {
            const rect = spacerEl.getBoundingClientRect();
            const cRect = canvas.getBoundingClientRect();
            if (rect.height > 40) {
                jetCenterY = (rect.top - cRect.top) + rect.height * 0.5 + Math.sin(previewTick * 1.5) * 5 + parallaxY * 8;
            }
        }
        const deckShadowY = Math.min(h * 0.85, jetCenterY + h * 0.17);

        const shadowGrad = ctx.createRadialGradient(cx, deckShadowY, 8, cx, deckShadowY, 190);
        shadowGrad.addColorStop(0, 'rgba(0, 0, 0, 0.68)');
        shadowGrad.addColorStop(0.55, 'rgba(0, 0, 0, 0.25)');
        shadowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.save();
        ctx.translate(cx, deckShadowY);
        ctx.scale(1.6, 0.34);
        ctx.fillStyle = shadowGrad;
        ctx.beginPath();
        ctx.arc(0, 0, 140, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Engine reflection tint on deck
        const engFloorGrad = ctx.createRadialGradient(cx - 85, deckShadowY, 4, cx - 85, deckShadowY, 95);
        engFloorGrad.addColorStop(0, `${colors.primary}2b`);
        engFloorGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = engFloorGrad;
        ctx.fillRect(cx - 200, deckShadowY - 40, 220, 80);

        // 4. Detailed Multi-Part Viper Interceptor
        const scaleFactor = Math.max(2.7, Math.min(4.8, Math.min(w, h) / 145));
        ctx.save();
        ctx.translate(cx, jetCenterY);

        if (hasShield) {
            ctx.beginPath();
            ctx.arc(0, 0, 32 * scaleFactor, -0.75, 0.75);
            ctx.strokeStyle = `rgba(98, 216, 248, ${0.42 + Math.sin(previewTick * 3) * 0.2})`;
            ctx.lineWidth = 2.5;
            ctx.stroke();
        }

        ctx.rotate(-0.14 + Math.sin(previewTick * 0.9) * 0.045 + parallaxY * 0.06);
        ctx.scale(scaleFactor, scaleFactor);

        // Twin afterburner plumes
        const flicker = Math.sin(previewTick * 16) * 3.5;
        for (const ny of [-4.2, 4.2]) {
            const pGrad = ctx.createLinearGradient(-13, ny, -36 - flicker, ny);
            pGrad.addColorStop(0, '#ffffff');
            pGrad.addColorStop(0.28, colors.primary);
            pGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
            ctx.fillStyle = pGrad;
            ctx.beginPath();
            ctx.moveTo(-13, ny - 2.2);
            ctx.lineTo(-34 - flicker, ny);
            ctx.lineTo(-13, ny + 2.2);
            ctx.closePath();
            ctx.fill();
        }

        // Main Swept Delta Wings (darker gunmetal base + shaded edge)
        const wingGrad = ctx.createLinearGradient(-15, -20, 12, 20);
        wingGrad.addColorStop(0, '#475569');
        wingGrad.addColorStop(0.5, '#cbd5e1');
        wingGrad.addColorStop(1, '#334155');

        ctx.beginPath();
        ctx.moveTo(10, 0);
        ctx.lineTo(-9, -20);
        ctx.lineTo(-13, -18);
        ctx.lineTo(-10, -7);
        ctx.lineTo(-16, -9);
        ctx.lineTo(-14, 0);
        ctx.lineTo(-16, 9);
        ctx.lineTo(-10, 7);
        ctx.lineTo(-13, 18);
        ctx.lineTo(-9, 20);
        ctx.closePath();
        ctx.fillStyle = wingGrad;
        ctx.fill();
        ctx.lineWidth = 0.7;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.stroke();

        // Livery wing trim stripes
        ctx.strokeStyle = colors.primary;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(2, -7);
        ctx.lineTo(-9, -17.5);
        ctx.moveTo(2, 7);
        ctx.lineTo(-9, 17.5);
        ctx.stroke();

        // Forward canards
        ctx.fillStyle = '#94a3b8';
        ctx.beginPath();
        ctx.moveTo(15, -2.5);
        ctx.lineTo(7, -8.5);
        ctx.lineTo(5, -3);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(15, 2.5);
        ctx.lineTo(7, 8.5);
        ctx.lineTo(5, 3);
        ctx.closePath();
        ctx.fill();

        // Central fuselage spine
        const hullGrad = ctx.createLinearGradient(-16, -5, 24, 5);
        hullGrad.addColorStop(0, '#64748b');
        hullGrad.addColorStop(0.45, colors.accent);
        hullGrad.addColorStop(1, '#94a3b8');
        ctx.beginPath();
        ctx.moveTo(24, 0);
        ctx.lineTo(12, -4.5);
        ctx.lineTo(-14, -5.5);
        ctx.lineTo(-13, 5.5);
        ctx.lineTo(12, 4.5);
        ctx.closePath();
        ctx.fillStyle = hullGrad;
        ctx.fill();

        // Twin engine exhaust cowlings
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(-15.5, -5.8, 3, 3.2);
        ctx.fillRect(-15.5, 2.6, 3, 3.2);

        // Cockpit glass canopy + specular sheen
        const glassGrad = ctx.createLinearGradient(0, -2.8, 12, 2.8);
        glassGrad.addColorStop(0, '#0f172a');
        glassGrad.addColorStop(0.55, colors.primary);
        glassGrad.addColorStop(1, '#e0f2fe');
        ctx.beginPath();
        ctx.ellipse(6.5, 0, 7.2, 2.5, 0, 0, Math.PI * 2);
        ctx.fillStyle = glassGrad;
        ctx.fill();

        ctx.beginPath();
        ctx.ellipse(7.5, -0.8, 3.6, 0.7, -0.1, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
        ctx.fill();

        // Navigation wingtip strobes (Port Red / Starboard Green)
        const strobe = Math.sin(previewTick * 6) > 0.7 ? 1 : 0.35;
        ctx.globalAlpha = strobe;
        ctx.fillStyle = '#ff2a55';
        ctx.beginPath();
        ctx.arc(-10.5, -19, 1.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#00e676';
        ctx.beginPath();
        ctx.arc(-10.5, 19, 1.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;

        ctx.restore();

        // Subtle dim layer when a drawer tab is active
        if (activeLobbyTab !== 'lobby') {
            ctx.fillStyle = 'rgba(5, 8, 14, 0.45)';
            ctx.fillRect(0, 0, w, h);
        }

        previewRaf = requestAnimationFrame(drawPreviewJet);
    }

    function applyProfile(profile) {
        currentProfile = profile;
        updateHeaderAndLobbyMeta(profile);
        renderCombatSummary(profile);
        updateQuickUpgradeCard(profile);
        renderUpgrades(profile);
        renderSkins(profile);
        renderProfileTab(profile);
        renderSecurityTab(profile);
    }

    function switchTab(tabName) {
        activeLobbyTab = tabName;
        document.querySelectorAll('.ff-rail-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.tab === tabName);
        });
        document.querySelectorAll('.hangar-tab-panel').forEach((panel) => {
            panel.classList.toggle('hidden', panel.id !== `tab-${tabName}`);
        });
        if (tabName === 'leaderboard') {
            loadLeaderboardAndHistory();
        }
    }

    function bindEvents() {
        hangarOverlay.addEventListener('mousemove', (e) => {
            targetParallaxX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
            targetParallaxY = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
        });

        document.querySelectorAll('.ff-rail-btn').forEach((btn) => {
            btn.addEventListener('click', () => switchTab(btn.dataset.tab));
        });

        document.querySelectorAll('.ff-back-lobby').forEach((btn) => {
            btn.addEventListener('click', () => switchTab('lobby'));
        });

        document.getElementById('btn-top-profile').addEventListener('click', () => {
            switchTab('profile');
        });

        document.getElementById('btn-quick-upgrade').addEventListener('click', async () => {
            if (!quickStatKey) return;
            const btn = document.getElementById('btn-quick-upgrade');
            btn.disabled = true;
            try {
                const res = await window.VexaAPI.purchaseUpgrade(quickStatKey);
                applyProfile(res.profile);
                setToast(`Upgraded ${catalog.upgrades[quickStatKey].name}!`);
            } catch (err) {
                setToast(err.message, true);
                btn.disabled = false;
            }
        });

        document.querySelectorAll('#lobby-mode-pills .ff-mode-pill').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const mode = btn.dataset.mode;
                try {
                    const res = await window.VexaAPI.updateProfile({ control_mode: mode });
                    applyProfile(res.profile);
                    setToast(`Steering mode set to ${mode.toUpperCase()}.`);
                } catch (err) {
                    setToast(err.message, true);
                }
            });
        });

        document.getElementById('profile-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
                const res = await window.VexaAPI.updateProfile({
                    callsign: document.getElementById('prof-callsign').value.trim(),
                    bio: document.getElementById('prof-bio').value.trim(),
                    server_region: document.getElementById('prof-region').value,
                    control_mode: document.getElementById('prof-control').value,
                });
                applyProfile(res.profile);
                setToast('Pilot profile saved to VEXA servers.');
            } catch (err) {
                setToast(err.message, true);
            }
        });

        document.getElementById('security-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const currentPass = document.getElementById('sec-current-pass').value;
            const newPass = document.getElementById('sec-new-pass').value;
            const confirmPass = document.getElementById('sec-confirm-pass').value;
            const newCallsign =
                currentProfile && currentProfile.auth_provider !== 'local'
                    ? document.getElementById('sec-new-callsign').value.trim()
                    : null;

            if (newPass !== confirmPass) {
                setToast('New access keys do not match.', true);
                return;
            }
            try {
                const res = await window.VexaAPI.updateSecurity({
                    current_passkey: currentPass,
                    new_passkey: newPass,
                    new_callsign: newCallsign,
                });
                document.getElementById('security-form').reset();
                applyProfile(res.profile);
                setToast('Security credentials updated.');
            } catch (err) {
                setToast(err.message, true);
            }
        });

        document.getElementById('btn-hangar-logout').addEventListener('click', async () => {
            try {
                await window.VexaAPI.logout();
            } catch (e) {}
            window.VexaAPI.clearCsrf();
            hangarOverlay.classList.add('hidden');
            if (onLogoutCallback) onLogoutCallback();
        });

        document.getElementById('btn-hangar-deploy').addEventListener('click', () => {
            hangarOverlay.classList.add('hidden');
            if (onLaunchCallback && currentProfile) {
                onLaunchCallback(currentProfile);
            }
        });
    }

    bindEvents();

    window.VexaHangar = {
        SKIN_COLORS,
        async open(profile, callbacks = {}) {
            if (callbacks.onLaunch) onLaunchCallback = callbacks.onLaunch;
            if (callbacks.onLogout) onLogoutCallback = callbacks.onLogout;

            if (!catalog) {
                try {
                    catalog = await window.VexaAPI.getCatalog();
                } catch (err) {
                    setToast(err.message, true);
                }
            }
            applyProfile(profile);
            hangarOverlay.classList.remove('hidden');
            switchTab('lobby');
            setToast(`Welcome to Combat Lobby, ${profile.callsign}.`);
            if (!previewRaf) {
                previewRaf = requestAnimationFrame(drawPreviewJet);
            }
        },
        close() {
            hangarOverlay.classList.add('hidden');
        },
        updateProfile(profile) {
            applyProfile(profile);
        },
        getProfile() {
            return currentProfile;
        },
    };
})();
