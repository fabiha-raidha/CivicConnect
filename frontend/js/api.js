
/**
 * CivicConnect Centralized API Client
 * Handles API requests, Supabase sessions, token refresh and logout.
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

    /**
     * Retrieve and cache the shared Supabase client.
     */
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

    /**
     * Get a valid Supabase access token.
     * Refresh it when it is close to expiring.
     */
    async function getAccessToken() {
        const client = await getSupabaseClient();

        // Supabase is the single source of truth for authentication.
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

        // Refresh when the token expires within the next 60 seconds.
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

    /**
     * Internal API request helper.
     */
    async function request(endpoint, options = {}) {
        const url = `${BASE_URL}${endpoint}`;

        // skipAuth is internal and must not be passed to fetch().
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

    /**
     * Sign out from the current Supabase session and clear local token data.
     */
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

    /**
     * Retrieve public frontend configuration.
     * This request must not invoke getAccessToken(), otherwise
     * Supabase client initialization would become recursive.
     */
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
            request(endpoint, { ...options, method: 'DELETE' })
    };
})();

window.API = API;
