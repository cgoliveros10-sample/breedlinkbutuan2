// db.js — Supabase config, init, and readiness waiter
// config.js
//
//  These values are injected at build time by your hosting platform.
//     Never hardcode real keys here.  Set the following environment
//     variables in Netlify / Vercel / Cloudflare Pages:
//
//       SUPABASE_URL      → https://<your-project>.supabase.co
//       SUPABASE_ANON_KEY → your project's publishable key (sb_publishable_...)
//
//     Netlify:  Site settings → Environment variables
//     Vercel:   Project settings → Environment variables
//
//     The %%VAR%% tokens below are replaced by the build plugin / edge
//     function before the file is served.  If you see a literal
//     "%%SUPABASE_URL%%" in the browser, the substitution step is missing.
//
const SUPABASE_URL      = '%%SUPABASE_URL%%';
const SUPABASE_ANON_KEY = '%%SUPABASE_ANON_KEY%%';
console.log('Config loaded');

// shared-session.js — one login for every tab
// The app keeps the login in sessionStorage, which belongs to a single tab, so
// a link opened in a new tab started logged out. This keeps a shared copy in
// localStorage: a new tab picks it up before any other script runs, token
// refreshes update it, and logging out (in any tab) removes it everywhere.
(function () {
    const SHARED = 'breedlink_shared_session';
    const KEYS = ['breedlink_token', 'breedlink_refresh_token', 'breedlink_user'];
    const ss = window.sessionStorage, ls = window.localStorage;
    const P = Storage.prototype;
    const get = P.getItem, set = P.setItem, remove = P.removeItem, clear = P.clear;

    const expired = token => {
        try { return JSON.parse(atob(token.split('.')[1])).exp * 1000 < Date.now() + 60000; }
        catch (e) { return true; }
    };
    const readShared = () => { try { return JSON.parse(get.call(ls, SHARED) || 'null'); } catch (e) { return null; } };
    const writeShared = () => {
        const token = get.call(ss, 'breedlink_token');
        if (!token) return;
        set.call(ls, SHARED, JSON.stringify({
            token,
            refresh: get.call(ss, 'breedlink_refresh_token') || (readShared() || {}).refresh || '',
            user: get.call(ss, 'breedlink_user') || '',
        }));
    };
    const forgetShared = () => {
        remove.call(ls, SHARED);
        remove.call(ls, 'breedlink_refresh_token');
    };
    // A valid token being removed means the user logged out (or deleted the
    // account). An expired one is just cleanup, so other tabs stay logged in.
    const isLogout = () => {
        const t = get.call(ss, 'breedlink_token');
        return !!t && !expired(t);
    };

    P.setItem = function (key, value) {
        set.call(this, key, value);
        if (this === ss && KEYS.includes(key)) writeShared();
    };
    P.removeItem = function (key) {
        if (this === ss && key === 'breedlink_token' && isLogout()) forgetShared();
        remove.call(this, key);
    };
    P.clear = function () {
        if (this === ss && isLogout()) forgetShared();
        clear.call(this);
    };

    // New tab (or a tab whose login went stale): adopt the shared login.
    const shared = readShared();
    if (shared && shared.token && !expired(shared.token) && get.call(ss, 'breedlink_token') !== shared.token) {
        set.call(ss, 'breedlink_token', shared.token);
        if (shared.refresh) set.call(ss, 'breedlink_refresh_token', shared.refresh);
        if (shared.user) set.call(ss, 'breedlink_user', shared.user);
    }

    // Logged out in another tab: log out here too.
    window.addEventListener('storage', e => {
        if (e.key === SHARED && !e.newValue && get.call(ss, 'breedlink_token')) {
            KEYS.forEach(k => remove.call(ss, k));
            location.reload();
        }
    });

    window.__blSharedSession = { read: readShared, expired };
})();

// wait.js - Waits for Supabase to be ready
(function() {
    window.waitForSupabase = function() {
        return new Promise((resolve) => {
            if (window.supabase && window.supabaseReady) {
                resolve(window.supabase);
                return;
            }
            
            const checkInterval = setInterval(() => {
                if (window.supabase && window.supabaseReady) {
                    clearInterval(checkInterval);
                    resolve(window.supabase);
                }
            }, 50);
            
            setTimeout(() => {
                clearInterval(checkInterval);
                console.error('Supabase timeout');
                resolve(null);
            }, 5000);
        });
    };
    
    console.log('wait.js loaded');
})();
// supabase-init.js — fetch-based Supabase client (no ES module needed)
(function () {
    function getToken() {
        return sessionStorage.getItem('breedlink_token') || '';
    }

    function getRefreshToken() {
        // The shared copy holds the newest refresh token (another tab may have
        // refreshed already, and Supabase replaces the token on every refresh).
        const shared = window.__blSharedSession && window.__blSharedSession.read();
        return (shared && shared.refresh)
            || sessionStorage.getItem('breedlink_refresh_token')
            || localStorage.getItem('breedlink_refresh_token')
            || '';
    }

    // ── Check if a JWT is expired (or about to expire within 60s) ────────
    function isTokenExpired(token) {
        if (!token) return true;
        try {
            const payload = JSON.parse(atob(token.split('.')[1]));
            // exp is in seconds; add 60s buffer so we refresh before it actually expires
            return (payload.exp * 1000) < (Date.now() + 60000);
        } catch (e) {
            return false; // Can't decode — assume valid, let server decide
        }
    }

    // Keeps the login from any auth reply that contains one.
    function saveLogin(data) {
        if (data.access_token) sessionStorage.setItem('breedlink_token', data.access_token);
        if (data.refresh_token) {
            sessionStorage.setItem('breedlink_refresh_token', data.refresh_token);
            localStorage.setItem('breedlink_refresh_token', data.refresh_token);
        }
    }

    // ── Prevent concurrent refresh races ─────────────────────────────────
    let _refreshPromise = null;

    async function refreshAccessToken() {
        // If already refreshing, wait for that to finish instead of firing twice
        if (_refreshPromise) return _refreshPromise;

        const refreshToken = getRefreshToken();
        if (!refreshToken) return false;

        _refreshPromise = (async () => {
            try {
                console.log('Refreshing access token...');
                const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY },
                    body: JSON.stringify({ refresh_token: refreshToken })
                });
                if (!response.ok) {
                    console.warn('Token refresh returned', response.status, '— keeping existing tokens');
                    return false;
                }
                const data = await response.json();
                saveLogin(data);
                return !!data.access_token;
            } catch (e) {
                console.warn('Token refresh network error:', e);
                return false;
            } finally {
                _refreshPromise = null;
            }
        })();

        return _refreshPromise;
    }

    // ── authedFetch: proactively refresh if expired, retry on 401/400 ────
    async function authedFetch(url, options = {}) {
        // Clone headers so we don't mutate the caller's object across retries
        options.headers = Object.assign({}, options.headers || {});
        options.headers['apikey'] = SUPABASE_ANON_KEY;

        // PROACTIVE refresh — check token expiry before sending
        const token = getToken();
        if (token && isTokenExpired(token)) {
            console.log('Token expired — refreshing before request');
            await refreshAccessToken();
        }

        // Always read getToken() fresh after potential refresh above
        const freshToken = getToken();
        if (freshToken) {
            options.headers['Authorization'] = `Bearer ${freshToken}`;
        } else {
            // No token — send anon key only, no Authorization header (avoids invalid Bearer errors)
            delete options.headers['Authorization'];
        }
        let response = await fetch(url, options);

        // REACTIVE refresh — handle 401 or JWT error responses
        if (response.status === 401 || response.status === 400) {
            // Always use clone() so the original response body is never consumed here
            let isJwtError = response.status === 401;
            if (response.status === 400) {
                try {
                    const body = await response.clone().json();
                    const msg = (body?.message || body?.error || body?.hint || '').toLowerCase();
                    isJwtError = msg.includes('exp') || msg.includes('jwt') || msg.includes('expired') || msg.includes('token');
                } catch (e) { isJwtError = false; }
            }

            if (isJwtError) {
                const refreshed = await refreshAccessToken();
                if (refreshed) {
                    options.headers['Authorization'] = `Bearer ${getToken()}`;
                    response = await fetch(url, options);
                }
            }
        }

        return response;
    }

    // ── Query builder ────────────────────────────────────────────────────
    // One builder for select, insert, update and delete. Each step returns a new
    // query, so a saved query can be reused safely. Nothing is sent until the
    // query is awaited, and the result is always { data, error }.
    const enc = encodeURIComponent;

    function queryUrl(q) {
        // Only spaces are stripped from the columns: PostgREST reads nested selects
        // like profiles:user_id(name,photo) as they are.
        const parts = q.columns === null ? [] : [`select=${q.columns.replace(/\s+/g, '')}`];
        parts.push(...q.filters);
        if (q.or) parts.push(`or=(${q.or})`);
        if (q.order) parts.push(`order=${enc(q.order.col)}.${q.order.ascending ? 'asc' : 'desc'}`);
        if (q.limit !== null) parts.push(`limit=${q.limit}`);
        return `${SUPABASE_URL}/rest/v1/${q.table}` + (parts.length ? '?' + parts.join('&') : '');
    }

    async function sendQuery(q) {
        try {
            const headers = {};
            if (q.single) headers['Accept'] = 'application/vnd.pgrst.object+json';
            if (q.body !== undefined) headers['Content-Type'] = 'application/json';
            if (q.prefer) headers['Prefer'] = q.prefer;

            const options = { headers };
            if (q.method !== 'GET') options.method = q.method;
            if (q.body !== undefined) options.body = JSON.stringify(q.body);

            const response = await authedFetch(queryUrl(q), options);
            if (q.single && (response.status === 406 || response.status === 404)) {
                return { data: null, error: { code: 'PGRST116', message: 'Not found' } };
            }
            const body = await response.json().catch(() => null);   // empty on 201 and 204
            if (!response.ok) return { data: null, error: body || { message: 'Request failed (' + response.status + ')' } };
            if (q.maybeSingle) return { data: (Array.isArray(body) ? body[0] : body) || null, error: null };
            if (q.method === 'POST' && !q.single && body !== null && !Array.isArray(body)) return { data: [body], error: null };
            return { data: body, error: null };
        } catch (error) {
            return { data: null, error };
        }
    }

    function makeQuery(q) {
        const change = part => makeQuery(Object.assign({}, q, part));
        const where  = text => change({ filters: [...q.filters, text] });
        return {
            // Filters
            eq:     (col, val)     => where(`${enc(col)}=eq.${enc(val)}`),
            neq:    (col, val)     => where(`${enc(col)}=neq.${enc(val)}`),
            in:     (col, vals)    => where(`${enc(col)}=in.(${vals.map(enc).join(',')})`),
            filter: (col, op, val) => where(`${enc(col)}=${op}.${enc(val)}`),       // also JSON paths: contact->>email
            not:    (col, op, val) => where(`${enc(col)}=not.${op}.${enc(val)}`),
            or:     filter         => change({ or: filter }),
            // Shape of the result
            order:  (col, { ascending = true } = {}) => change({ order: { col, ascending } }),
            limit:       n  => change({ limit: n }),
            single:      () => change({ single: true }),                            // error when there is no row
            maybeSingle: () => change({ maybeSingle: true, limit: 1 }),             // null when there is no row
            select:      () => change({ prefer: 'return=representation' }),         // after insert: return the new rows
            then: (resolve, reject) => sendQuery(q).then(resolve, reject),
        };
    }

    function startQuery(table, part) {
        return makeQuery(Object.assign({
            table, method: 'GET', columns: null, filters: [], or: null, order: null, limit: null,
            single: false, maybeSingle: false, prefer: null, body: undefined,
        }, part));
    }

    // ── Upsert ────────────────────────────────────────────────────────────
    async function doUpsert(table, data, options = {}) {
        // Remove spaces around commas for onConflict (Supabase expects no spaces)
        const onConflict = options.onConflict ? `?on_conflict=${encodeURIComponent(options.onConflict.replace(/\s*,\s*/g, ','))}` : '';
        try {
            const response = await authedFetch(`${SUPABASE_URL}/rest/v1/${table}${onConflict}`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Prefer': 'resolution=merge-duplicates,return=representation'
                },
                body: JSON.stringify(data)
            });
            const result = (response.status === 204) ? null : await response.json().catch(() => null);
            return { data: response.ok ? result : null, error: response.ok ? null : result };
        } catch (error) {
            return { data: null, error };
        }
    }

    // ── Auth ──────────────────────────────────────────────────────────────
    window.supabase = {
        auth: {
            async signInWithPassword({ email, password }) {
                try {
                    const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY },
                        body: JSON.stringify({ email, password })
                    });
                    const data = await response.json();
                    if (!response.ok) throw new Error(data.error_description || data.message || 'Login failed');
                    saveLogin(data);
                    return { data: { user: data.user, session: { access_token: data.access_token } }, error: null };
                } catch (error) {
                    return { data: null, error };
                }
            },

            async signUp({ email, password, options }) {
                try {
                    const response = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY },
                        body: JSON.stringify({ email, password, data: options?.data || {} })
                    });
                    const data = await response.json();
                    if (!response.ok) throw new Error(data.error_description || data.message || 'Signup failed');
                    saveLogin(data);
                    // If no access_token, user needs OTP verification — return null session
                    // so auth.js correctly triggers the OTP flow instead of assuming login
                    const session = data.access_token
                        ? { access_token: data.access_token }
                        : null;
                    // Raw /auth/v1/signup returns user at top level, not nested under data.user
                    // Only use top-level data as user if it has an 'id' field (is actually a user object)
                    const user = data.user || (data.id ? data : null);
                    if (!user || !user.id) throw new Error('Signup failed — no user returned. Please try again.');
                    return { data: { user, session }, error: null };
                } catch (error) {
                    return { data: null, error };
                }
            },

            async signOut() {
                const token = getToken();
                if (token) {
                    try {
                        await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
                            method: 'POST',
                            headers: { 'apikey': SUPABASE_ANON_KEY, 'Authorization': `Bearer ${token}` }
                        });
                    } catch (e) {}
                }
                return { error: null };
            },

            async getUser() {
                const token = getToken();
                if (!token) return { data: { user: null }, error: null };
                try {
                    const response = await authedFetch(`${SUPABASE_URL}/auth/v1/user`);
                    if (!response.ok) return { data: { user: null }, error: null };
                    const user = await response.json();
                    return { data: { user }, error: null };
                } catch (e) {
                    return { data: { user: null }, error: e };
                }
            },

            async refreshSession() {
                const ok = await refreshAccessToken();
                return { data: { session: ok ? { access_token: getToken() } : null }, error: ok ? null : new Error('Refresh failed') };
            },

            async resetPasswordForEmail(email, options = {}) {
                try {
                    const redirectTo = options.redirectTo || window.location.origin;
                    const response = await fetch(`${SUPABASE_URL}/auth/v1/recover`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY },
                        body: JSON.stringify({ email, options: { redirect_to: redirectTo } })
                    });
                    if (!response.ok) {
                        const data = await response.json();
                        return { data: null, error: new Error(data.error_description || data.message || 'Failed to send reset email') };
                    }
                    return { data: {}, error: null };
                } catch (e) {
                    return { data: null, error: e };
                }
            },

            async updateUser(updates) {
                // Always refresh token first to ensure session is valid
                await refreshAccessToken();
                const token = getToken();
                if (!token) return { data: null, error: new Error('Not authenticated') };
                try {
                    const response = await authedFetch(`${SUPABASE_URL}/auth/v1/user`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(updates)
                    });
                    const data = await response.json();
                    if (!response.ok) return { data: null, error: new Error(data.error_description || data.message || 'Update failed') };
                    return { data: { user: data }, error: null };
                } catch (e) {
                    return { data: null, error: e };
                }
            },

            async signInWithOtp({ email, phone, options = {} }) {
                try {
                    let body;
                    if (phone) {
                        body = { phone };
                    } else {
                        body = {
                            email,
                            create_user: options.shouldCreateUser !== false,
                            data: options.data || {},
                            // Force 6-digit OTP code instead of magic link
                            options: { shouldSendMagicLink: false }
                        };
                        // Support recovery type for forgot-password OTP flow
                        if (options.type) body.type = options.type;
                    }
                    const response = await fetch(`${SUPABASE_URL}/auth/v1/otp`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY },
                        body: JSON.stringify(body)
                    });
                    if (!response.ok) {
                        const data = await response.json().catch(() => ({}));
                        return { data: null, error: new Error(data.error_description || data.message || 'Failed to send OTP') };
                    }
                    return { data: {}, error: null };
                } catch (e) {
                    return { data: null, error: e };
                }
            },

            async resend({ type, email, options = {} }) {
                try {
                    const body = { email, type: type || 'signup' };
                    if (options.emailRedirectTo) body.options = { email_redirect_to: options.emailRedirectTo };
                    const response = await fetch(`${SUPABASE_URL}/auth/v1/resend`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY },
                        body: JSON.stringify(body)
                    });
                    if (!response.ok) {
                        const data = await response.json().catch(() => ({}));
                        return { data: null, error: new Error(data.error_description || data.message || 'Failed to resend email') };
                    }
                    return { data: {}, error: null };
                } catch (e) {
                    return { data: null, error: e };
                }
            },

            async verifyOtp({ email, phone, token, type }) {
                try {
                    const body = { token, type: type || 'email' };
                    if (email) body.email = email;
                    if (phone) body.phone = phone;
                    const response = await fetch(`${SUPABASE_URL}/auth/v1/verify`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY },
                        body: JSON.stringify(body)
                    });
                    const data = await response.json();
                    if (!response.ok) return { data: null, error: new Error(data.error_description || data.message || 'OTP verification failed') };
                    saveLogin(data);
                    return { data: { user: data.user, session: { access_token: data.access_token } }, error: null };
                } catch (e) {
                    return { data: null, error: e };
                }
            }
        },

        from(table) {
            return {
                select(columns = '*') {
                    return startQuery(table, { columns });
                },
                insert(data) {
                    return startQuery(table, { method: 'POST', body: data, prefer: 'return=minimal' });
                },
                update(data) {
                    return startQuery(table, { method: 'PATCH', body: data, prefer: 'return=representation' });
                },
                delete() {
                    return startQuery(table, { method: 'DELETE' });
                },
                upsert(data, options) {
                    return doUpsert(table, data, options);
                }
            };
        },

        storage: {
            from(bucket) {
                return {
                    async upload(path, file, options = {}) {
                        const url = `${SUPABASE_URL}/storage/v1/object/${bucket}/${path}`;

                        // Inner helper: build a fresh fetch with the latest token each time
                        const doUpload = async () => {
                            const token = getToken();
                            return fetch(url, {
                                method: 'POST',
                                headers: {
                                    'apikey': SUPABASE_ANON_KEY,
                                    'Authorization': `Bearer ${token}`,
                                    'x-upsert': 'true',
                                    'Content-Type': (file && file.type) ? file.type : 'application/octet-stream'
                                },
                                body: file
                            });
                        };

                        // Step 1: always force-refresh BEFORE the first attempt
                        await refreshAccessToken();

                        // Step 2: attempt upload
                        let response = await doUpload();

                        // Step 3: if it still fails with a JWT/exp error, refresh once more and retry
                        if (!response.ok) {
                            let errBody = {};
                            try { errBody = await response.clone().json(); } catch(e) {}
                            const msg = (
                                errBody?.message || errBody?.error ||
                                errBody?.error_description || ''
                            ).toLowerCase();
                            const isJwtErr = response.status === 401 ||
                                msg.includes('exp') || msg.includes('jwt') ||
                                msg.includes('expired') || msg.includes('token') ||
                                msg.includes('claim') || msg.includes('invalid');
                            if (isJwtErr) {
                                console.warn('[storage] JWT error on upload, refreshing and retrying:', msg);
                                await refreshAccessToken();
                                response = await doUpload();
                            }
                        }

                        if (!response.ok) {
                            const err = await response.json().catch(() => ({ message: 'Upload failed with status ' + response.status }));
                            throw new Error(err.message || err.error || 'Upload failed');
                        }
                        const data = await response.json().catch(() => ({}));
                        return { data, error: null };
                    },
                    getPublicUrl(path) {
                        return { data: { publicUrl: `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${path}` } };
                    },
                    async createSignedUrl(path, expiresIn = 3600) {
                        try {
                            const encoded = String(path).split('/').map(encodeURIComponent).join('/');
                            const response = await authedFetch(`${SUPABASE_URL}/storage/v1/object/sign/${bucket}/${encoded}`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ expiresIn })
                            });
                            const body = await response.json().catch(() => ({}));
                            if (!response.ok || !body.signedURL) {
                                return { data: null, error: { message: body.message || body.error || ('Could not sign URL (' + response.status + ')') } };
                            }
                            return { data: { signedUrl: `${SUPABASE_URL}/storage/v1${body.signedURL}` }, error: null };
                        } catch (error) {
                            return { data: null, error };
                        }
                    }
                };
            }
        }
    };

    // ── Auto-refresh token every 50 minutes to keep session alive ─────────
    setInterval(async () => {
        const token = getToken();
        if (token && isTokenExpired(token)) {
            console.log('Scheduled token refresh triggered');
            await refreshAccessToken();
        }
    }, 3 * 60 * 1000); // check every 3 minutes

    // ── rpc: call a Postgres function (used by vet verification) ──────────
    window.supabase.rpc = async function (fn, args) {
        try {
            const response = await authedFetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(args || {})
            });
            const result = (response.status === 204) ? null : await response.json().catch(() => null);
            return { data: response.ok ? result : null, error: response.ok ? null : (result || { message: 'Request failed (' + response.status + ')' }) };
        } catch (error) {
            return { data: null, error };
        }
    };

    // Expose credentials on window so other modules (e.g. auth.js resolveLoginIdentifier) can use them
    window.SUPABASE_URL      = SUPABASE_URL;
    window.SUPABASE_ANON_KEY = SUPABASE_ANON_KEY;

    window.supabaseReady = true;
    console.log('Supabase client ready (fetch-based, proactive token refresh + race-safe)');

    // New tab opened after the shared login's 1-hour token expired: renew it
    // once with the refresh token, then reload so the page opens logged in.
    (function restoreExpiredSharedLogin() {
        const s = window.__blSharedSession && window.__blSharedSession.read();
        if (getToken() || !s || !s.refresh || sessionStorage.getItem('breedlink_restore_tried')) return;
        sessionStorage.setItem('breedlink_restore_tried', '1');
        refreshAccessToken().then(ok => {
            if (!ok) return;
            if (s.user && !sessionStorage.getItem('breedlink_user')) sessionStorage.setItem('breedlink_user', s.user);
            location.reload();
        });
    })();
})();
