(() => {
    'use strict';

    // Non-blocking font enhancement so slow/offline networks never stall app startup
    window.addEventListener('DOMContentLoaded', () => {
        const fontLink = document.createElement('link');
        fontLink.rel = 'stylesheet';
        fontLink.href = 'https://fonts.googleapis.com/css2?family=Chakra+Petch:ital,wght@0,500;0,700;1,700&family=JetBrains+Mono:wght@500;700;800&display=swap';
        document.head.appendChild(fontLink);
    });

    let csrfToken = null;

    async function request(path, method = 'GET', body = null) {
        if (window.location.protocol === 'file:') {
            throw new Error('Server offline. Launch start_vexa.bat and open http://127.0.0.1:8080');
        }

        const headers = {};
        if (body !== null) {
            headers['Content-Type'] = 'application/json';
        }
        if (method !== 'GET' && csrfToken) {
            headers['X-CSRF-Token'] = csrfToken;
        }

        const res = await fetch(path, {
            method,
            headers,
            credentials: 'same-origin',
            body: body !== null ? JSON.stringify(body) : undefined,
        });

        let data = {};
        try {
            data = await res.json();
        } catch (e) {
            data = {};
        }

        if (data && typeof data.csrf_token === 'string') {
            csrfToken = data.csrf_token;
        }

        if (!res.ok) {
            const msg = data.error || `Request failed (${res.status})`;
            const err = new Error(msg);
            err.status = res.status;
            throw err;
        }
        return data;
    }

    window.VexaAPI = {
        clearCsrf() {
            csrfToken = null;
        },
        getCatalog() {
            return request('/api/catalog', 'GET');
        },
        me() {
            return request('/api/auth/me', 'GET');
        },
        register(callsign, passkey, server_region) {
            return request('/api/auth/register', 'POST', { callsign, passkey, server_region });
        },
        login(callsign, passkey, server_region) {
            return request('/api/auth/login', 'POST', { callsign, passkey, server_region });
        },
        googleLogin(email, display_name, server_region) {
            return request('/api/auth/google', 'POST', { email, display_name, server_region });
        },
        guestLogin(server_region) {
            return request('/api/auth/guest', 'POST', { server_region });
        },
        logout() {
            return request('/api/auth/logout', 'POST', {});
        },
        updateProfile(payload) {
            return request('/api/profile/update', 'POST', payload);
        },
        updateSecurity(payload) {
            return request('/api/profile/security', 'POST', payload);
        },
        purchaseUpgrade(stat) {
            return request('/api/upgrades/purchase', 'POST', { stat });
        },
        selectSkin(skin_id) {
            return request('/api/upgrades/skin', 'POST', { skin_id });
        },
        startSortie() {
            return request('/api/sortie/start', 'POST', {});
        },
        finishSortie(payload) {
            return request('/api/sortie/finish', 'POST', payload);
        },
        getHistory() {
            return request('/api/profile/history', 'GET');
        },
        getLeaderboard() {
            return request('/api/leaderboard', 'GET');
        },
    };
})();
