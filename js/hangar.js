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

    const pedestalSparks = Array.from({ length: 28 }, () => ({
        x: Math.random() * 640,
        y: Math.random() * 360,
        r: Math.random() * 2 + 0.8,
        vy: 14 + Math.random() * 26,
        alpha: Math.random() * 0.55 + 0.2,
    }));

    let catalog = null;
    let currentProfile = null;
    let onLaunchCallback = null;
    let onLogoutCallback = null;
    let previewTick = 0;
    let previewRaf = null;
    let quickStatKey = null;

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
        document.getElementById('hangar-rank-pill').textContent = `LV ${profile.level} // ${profile.rank}`;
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
        document.getElementById('hangar-sec-pill').textContent = `SECURED // ${providerLabel}`;

        const skinMeta = catalog && catalog.skins && catalog.skins[profile.ship_skin];
        const skinName = skinMeta ? skinMeta.name.toUpperCase() : profile.ship_skin.toUpperCase();
        document.getElementById('lobby-skin-tag').textContent = `LIVERY: ${skinName}`;
        document.getElementById('lobby-bio-quote').textContent = `"${profile.bio || 'Ready for intercept.'}"`;

        document.getElementById('lobby-region-badge').textContent = (profile.server_region || 'asia').toUpperCase();
        document.getElementById('lobby-squad-callsign').textContent = profile.callsign;
        document.getElementById('lobby-squad-rank').textContent = `LV ${profile.level} // ${profile.rank}`;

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
        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        previewTick += 0.025;

        ctx.clearRect(0, 0, w, h);

        const skinId = currentProfile ? currentProfile.ship_skin : 'viper-cyan';
        const colors = SKIN_COLORS[skinId] || SKIN_COLORS['viper-cyan'];
        const hasShield = currentProfile && currentProfile.combat_stats.starting_shield;

        const cx = w * 0.5;
        const pedY = h * 0.78;
        const jetY = h * 0.44 + Math.sin(previewTick * 1.8) * 7;

        // Vertical spotlight cone from pedestal
        const beamGrad = ctx.createLinearGradient(cx, pedY, cx, 20);
        beamGrad.addColorStop(0, `${colors.primary}38`);
        beamGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = beamGrad;
        ctx.beginPath();
        ctx.moveTo(cx - 125, pedY);
        ctx.lineTo(cx - 190, 20);
        ctx.lineTo(cx + 190, 20);
        ctx.lineTo(cx + 125, pedY);
        ctx.closePath();
        ctx.fill();

        // Floating lobby embers
        for (const sp of pedestalSparks) {
            sp.y -= sp.vy * 0.016;
            if (sp.y < 10) {
                sp.y = pedY;
                sp.x = cx + (Math.random() - 0.5) * 320;
            }
            ctx.fillStyle = colors.primary;
            ctx.globalAlpha = sp.alpha;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;

        // 3D-perspective holographic turntable pedestal
        ctx.save();
        ctx.translate(cx, pedY);
        ctx.scale(1, 0.3);

        ctx.beginPath();
        ctx.arc(0, 0, 155, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(8, 22, 46, 0.85)';
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = colors.primary;
        ctx.stroke();

        // Rotating dashed inner radar ring
        ctx.save();
        ctx.rotate(previewTick * 0.9);
        ctx.setLineDash([18, 12]);
        ctx.beginPath();
        ctx.arc(0, 0, 122, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 170, 0, 0.75)';
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.restore();

        ctx.beginPath();
        ctx.arc(0, 0, 76, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();

        // Hero Viper Aircraft floating above pedestal
        ctx.save();
        ctx.translate(cx, jetY);

        if (hasShield) {
            ctx.beginPath();
            ctx.arc(0, 0, 96, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(0, 240, 255, 0.08)';
            ctx.fill();
            ctx.strokeStyle = `rgba(0, 240, 255, ${0.48 + Math.sin(previewTick * 3.5) * 0.25})`;
            ctx.lineWidth = 2.5;
            ctx.stroke();
        }

        ctx.rotate(-0.18 + Math.sin(previewTick * 1.1) * 0.09);
        ctx.scale(3.6, 3.6);

        // Twin-tone afterburner plume
        const flameLen = 22 + Math.sin(previewTick * 14) * 6;
        ctx.beginPath();
        ctx.moveTo(-12, -4.5);
        ctx.lineTo(-12 - flameLen, 0);
        ctx.lineTo(-12, 4.5);
        ctx.closePath();
        ctx.fillStyle = colors.primary;
        ctx.globalAlpha = 0.78;
        ctx.fill();
        ctx.globalAlpha = 1;

        ctx.shadowColor = colors.primary;
        ctx.shadowBlur = 18;
        ctx.beginPath();
        ctx.moveTo(20, 0);
        ctx.lineTo(-8, -14);
        ctx.lineTo(-4, -5);
        ctx.lineTo(-15, -8);
        ctx.lineTo(-12, 0);
        ctx.lineTo(-15, 8);
        ctx.lineTo(-4, 5);
        ctx.lineTo(-8, 14);
        ctx.closePath();
        ctx.fillStyle = colors.accent;
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = colors.primary;
        ctx.stroke();

        ctx.beginPath();
        ctx.ellipse(4, 0, 6.5, 2.8, 0, 0, Math.PI * 2);
        ctx.fillStyle = colors.primary;
        ctx.fill();
        ctx.restore();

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
