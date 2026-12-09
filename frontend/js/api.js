/**
- CivicConnect Centralized API Client
- Handles API requests, Supabase sessions, token refresh and logout.
 */
const API = (function () {
    const isLocalDevelopment =
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1' ||
        window.location.protocol === 'file:';

    const BASE_URL = isLocalDevelopment
        ? 'http://localhost:5000/api'
        : '/api';

    const TOKEN_STORAGE_KEY = 'civicconnect_access_token';

    let supabaseClient = null;
    let supabaseClientPromise = null;

    async function getSupabaseClient() {
        if (supabaseClient) {
            return supabaseClient;
        }

        if (supabaseClientPromise) {
            return supabaseClientPromise;
        }

        supabaseClientPromise = (async () => {
            if (!window.supabase?.createClient) {
                return null;
            }

            const cfg = await getConfig();

            if (!cfg?.url || !cfg?.publishableKey) {
                return null;
            }

            supabaseClient = window.supabase.createClient(
                cfg.url,
                cfg.publishableKey,
                {
                    auth: {
                        autoRefreshToken: true,
                        persistSession: true,
                        detectSessionInUrl: true
                    }
                }
            );

            return supabaseClient;
        })();

        try {
            const client = await supabaseClientPromise;

            if (!client) {
                supabaseClientPromise = null;
            }

            return client;
        } catch (error) {
            supabaseClientPromise = null;
            throw error;
        }
    }

    async function getAccessToken() {
        const client = await getSupabaseClient();

        if (!client) {
            clearToken();
            throw new Error(
                'Supabase authentication is unavailable. Check the SDK and public configuration.'
            );
        }

        const { data, error } = await client.auth.getSession();

        if (error) {
            clearToken();
            throw error;
        }

        let session = data.session;

        if (!session) {
            clearToken();
            return null;
        }

        const currentTime = Math.floor(Date.now() / 1000);
        const expiresAt = session.expires_at || 0;

        if (expiresAt <= currentTime + 60) {
            const { data: refreshedData, error: refreshError } =
                await client.auth.refreshSession();

            if (refreshError) {
                clearToken();
                throw refreshError;
            }

            session = refreshedData.session;

            if (!session) {
                clearToken();
                return null;
            }
        }

        return session.access_token;
    }

    async function request(endpoint, options = {}) {
        const url = `${BASE_URL}${endpoint}`;
        const { skipAuth = false, ...fetchOptions } = options;

        const headers = {
            'Content-Type': 'application/json',
            ...(fetchOptions.headers || {})
        };

        try {
            if (!skipAuth) {
                const token = await getAccessToken();

                if (token) {
                    headers.Authorization = `Bearer ${token}`;
                } else {
                    delete headers.Authorization;
                }
            }

            const response = await fetch(url, {
                ...fetchOptions,
                headers
            });

            const data = await response.json();

            if (!response.ok) {
                const error = new Error(
                    data.error?.message ||
                    `HTTP error! status: ${response.status}`
                );

                error.status = response.status;
                error.code = data.error?.code;
                error.details = data.error?.details;

                throw error;
            }

            return data;
        } catch (error) {
            console.error(
                `[API Error] ${fetchOptions.method || 'GET'} ${url}:`,
                error.message
            );

            throw error;
        }
    }

    function clearToken() {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        localStorage.removeItem('civicconnect_user');
    }

    async function signOut() {
        try {
            const client = await getSupabaseClient();

            if (client) {
                const { error } = await client.auth.signOut({
                    scope: 'local'
                });

                if (error) {
                    throw error;
                }
            }
        } finally {
            clearToken();
        }
    }

    async function getConfig() {
        if (
            window.SUPABASE_CONFIG?.url &&
            window.SUPABASE_CONFIG?.publishableKey
        ) {
            return window.SUPABASE_CONFIG;
        }

        try {
            const res = await request('/config', {
                method: 'GET',
                skipAuth: true
            });

            if (
                res.success &&
                res.data?.supabaseUrl &&
                res.data?.supabasePublishableKey
            ) {
                window.SUPABASE_CONFIG = {
                    url: res.data.supabaseUrl,
                    publishableKey: res.data.supabasePublishableKey
                };

                return window.SUPABASE_CONFIG;
            }
        } catch (error) {
            console.warn(
                '[API Config]: Could not retrieve remote public config:',
                error.message
            );
        }

        return window.SUPABASE_CONFIG || null;
    }

    return {
        getBaseUrl: () => BASE_URL,
        clearToken,
        getAccessToken,
        getSupabaseClient,
        signOut,
        getConfig,

        checkHealth: () =>
          request('/health', {
            method: 'GET',
            skipAuth: true
          }),

        auth: {
            syncProfile: (profileData) =>
                request('/auth/sync', {
                    method: 'POST',
                    body: JSON.stringify(profileData)
                }),

            getProfile: () =>
                request('/auth/me', { method: 'GET' }),

            updateProfile: (profileData) =>
                request('/auth/profile', {
                    method: 'PATCH',
                    body: JSON.stringify(profileData)
                })
        },

        get: (endpoint, options) =>
            request(endpoint, { ...options, method: 'GET' }),

        post: (endpoint, body, options) =>
            request(endpoint, {
                ...options,
                method: 'POST',
                body: JSON.stringify(body)
            }),

        uploadImage: (endpoint, file) =>
            request(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': file.type },
                body: file
            }),

        createPrivateImageUrl: async (storagePath) => {
            const client = await getSupabaseClient();
            if (!client) {
                throw new Error(
                    'Private image viewing is unavailable. Please try again later.'
                );
            }

            const { data, error } = await client.storage
                .from('report-images')
                .createSignedUrl(storagePath, 300);

            if (error) {
                throw error;
            }

            if (!data?.signedUrl) {
                throw new Error('Unable to create a private image link.');
            }

            return data.signedUrl;
        },

        patch: (endpoint, body, options) =>
            request(endpoint, {
                ...options,
                method: 'PATCH',
                body: JSON.stringify(body)
            }),

        delete: (endpoint, options) =>
            request(endpoint, { ...options, method: 'DELETE' }),

        mapLayers: {
            escapeHtml(value) {
                return String(value ?? '')
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/"/g, '&quot;')
                    .replace(/'/g, '&#39;');
            },

            createPin(bgColor, emoji) {
                return L.divIcon({
                    className: 'civic-custom-pin',
                    html: `<div style="background:${bgColor};color:#fff;width:30px;height:30px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.35);">${emoji}</div>`,
                    iconSize: [30, 30],
                    iconAnchor: [15, 15]
                });
            },

            async renderHydrants(map, role, layerGroup) {
                const target = layerGroup || L.layerGroup().addTo(map);
                target.clearLayers();
                const res = await request('/safety/hydrants', { method: 'GET' });
                const hydrants = res?.data?.hydrants || [];
                const icon = this.createPin('#0284c7', '💧');

                hydrants.forEach(h => {
                    const last = h.last_serviced_at || 'Not recorded';
                    const next = h.next_service_due || 'Not scheduled';
                    const marker = L.marker([h.latitude, h.longitude], { icon }).addTo(target);

                    marker.bindTooltip(
                        `<div style="font-size:12px;line-height:1.4;">
                            <strong>${this.escapeHtml(h.name)}</strong><br/>
                            Block: ${this.escapeHtml(h.block || 'N/A')}<br/>
                            Last Serviced: <strong>${this.escapeHtml(last)}</strong><br/>
                            Next Service Due: <strong>${this.escapeHtml(next)}</strong>
                            ${role === 'DNCC_OFFICER' ? '<br/><em style="color:#0284c7;">Click pin to update service dates</em>' : ''}
                        </div>`,
                        { direction: 'top', offset: [0, -10] }
                    );

                    if (role === 'DNCC_OFFICER') {
                        marker.on('click', () => {
                            marker.bindPopup(`
                                <div style="min-width:210px;font-size:12px;">
                                    <strong>Update Hydrant Service</strong>
                                    <p style="margin:4px 0 8px;color:#475569;">${this.escapeHtml(h.name)}</p>
                                    <label style="display:block;margin-bottom:4px;">Last Serviced Date
                                        <input type="date" id="hyd-last-${h.id}" value="${this.escapeHtml(h.last_serviced_at || '')}" style="width:100%;padding:4px;margin-top:2px;"/>
                                    </label>
                                    <label style="display:block;margin-bottom:8px;">Next Service Due
                                        <input type="date" id="hyd-next-${h.id}" value="${this.escapeHtml(h.next_service_due || '')}" style="width:100%;padding:4px;margin-top:2px;"/>
                                    </label>
                                    <button type="button" id="hyd-save-${h.id}" style="width:100%;background:#0284c7;color:#fff;border:none;padding:6px;border-radius:4px;cursor:pointer;font-weight:600;">Save Dates</button>
                                    <div id="hyd-msg-${h.id}" style="margin-top:4px;font-size:11px;"></div>
                                </div>
                            `).openPopup();

                            setTimeout(() => {
                                const btn = document.getElementById(`hyd-save-${h.id}`);
                                if (!btn) return;
                                btn.onclick = async () => {
                                    const lastVal = document.getElementById(`hyd-last-${h.id}`).value;
                                    const nextVal = document.getElementById(`hyd-next-${h.id}`).value;
                                    const msgEl = document.getElementById(`hyd-msg-${h.id}`);
                                    msgEl.textContent = 'Saving...';
                                    try {
                                        await request(`/safety/hydrants/${h.id}/service`, {
                                            method: 'PATCH',
                                            body: JSON.stringify({
                                                last_serviced_at: lastVal,
                                                next_service_due: nextVal
                                            })
                                        });
                                        msgEl.style.color = '#16a34a';
                                        msgEl.textContent = 'Updated!';
                                        await this.renderHydrants(map, role, target);
                                    } catch (err) {
                                        msgEl.style.color = '#dc2626';
                                        msgEl.textContent = err.message || 'Update failed';
                                    }
                                };
                            }, 50);
                        });
                    }
                });
                return target;
            },

            async renderCitizenFireIncidents(map, layerGroup) {
                const target = layerGroup || L.layerGroup().addTo(map);
                target.clearLayers();
                const res = await request('/safety/map', { method: 'GET' });
                const incidents = res?.data?.incidents || [];
                const icon = this.createPin('#dc2626', '🔥');

                incidents.forEach(inc => {
                    L.marker([inc.latitude, inc.longitude], { icon })
                        .addTo(target)
                        .bindPopup(`
                            <div style="font-size:12px;max-width:220px;">
                                <span style="background:#fee2e2;color:#b91c1c;padding:2px 6px;border-radius:4px;font-weight:700;">
                                    ${this.escapeHtml(inc.incident_type)} • ${this.escapeHtml(inc.severity)}
                                </span>
                                <h4 style="margin:6px 0 4px;">${this.escapeHtml(inc.title)}</h4>
                                <p style="margin:0 0 4px;color:#334155;">${this.escapeHtml(inc.description)}</p>
                                <small style="color:#64748b;">${this.escapeHtml(inc.block)} • ${this.escapeHtml(inc.status || 'Reported')}</small>
                            </div>
                        `);
                });
                return target;
            },

            async renderAllAuthorityReports(map, layerGroup) {
                const target = layerGroup || L.layerGroup().addTo(map);
                target.clearLayers();
                const res = await request('/reports/map/authority', { method: 'GET' });
                const reports = res?.data?.reports || [];
                const colors = {
                    Submitted: '#f59e0b',
                    Verified: '#3b82f6',
                    Escalated: '#8b5cf6',
                    'In Progress': '#0ea5e9',
                    Resolved: '#16a34a',
                    Rejected: '#64748b'
                };

                reports.forEach(rep => {
                    const color = colors[rep.status] || '#475569';
                    L.marker([rep.latitude, rep.longitude], { icon: this.createPin(color, '📍') })
                        .addTo(target)
                        .bindPopup(`
                            <div style="font-size:12px;max-width:230px;">
                                <strong>${this.escapeHtml(rep.tracking_code)}</strong>
                                <span style="float:right;background:${color};color:#fff;padding:1px 6px;border-radius:4px;">${this.escapeHtml(rep.status)}</span>
                                <h4 style="margin:6px 0 4px;">${this.escapeHtml(rep.title)}</h4>
                                <p style="margin:0 0 4px;color:#334155;">${this.escapeHtml(rep.category_name || '')} • ${this.escapeHtml(rep.block)}</p>
                                <small style="color:#64748b;">Assigned: <strong>${this.escapeHtml(rep.assigned_authority_code || 'Unassigned')}</strong></small>
                            </div>
                        `);
                });
                return target;
            }
        }
    };
})();

window.API = API;