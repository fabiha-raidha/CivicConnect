/**
 * CivicConnect Centralized API Client (Fetch API Wrapper)
 * Handles standard requests, headers, environment-aware endpoint resolution,
 * and token session management.
 */
const API = (function() {
    const isLocalDevelopment = window.location.hostname === 'localhost' || 
                               window.location.hostname === '127.0.0.1' || 
                               window.location.protocol === 'file:';

    const BASE_URL = isLocalDevelopment ? 'http://localhost:5000/api' : '/api';
    const TOKEN_STORAGE_KEY = 'civicconnect_access_token';

    /**
     * Internal request helper
     */
    async function request(endpoint, options = {}) {
        const url = `${BASE_URL}${endpoint}`;
        const headers = {
            'Content-Type': 'application/json',
            ...(options.headers || {})
        };

        const token = getToken();
        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        }

        try {
            const response = await fetch(url, {
                ...options,
                headers
            });

            const data = await response.json();

            if (!response.ok) {
                const error = new Error(data.error?.message || `HTTP error! status: ${response.status}`);
                error.status = response.status;
                error.code = data.error?.code;
                error.details = data.error?.details;
                throw error;
            }

            return data;
        } catch (error) {
            console.error(`[API Error] ${options.method || 'GET'} ${url}:`, error.message);
            throw error;
        }
    }

    function getToken() {
        return localStorage.getItem(TOKEN_STORAGE_KEY);
    }

    function setToken(token) {
        if (token) {
            localStorage.setItem(TOKEN_STORAGE_KEY, token);
        } else {
            localStorage.removeItem(TOKEN_STORAGE_KEY);
        }
    }

    function clearToken() {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        localStorage.removeItem('civicconnect_user');
    }

    return {
        getBaseUrl: () => BASE_URL,
        getToken,
        setToken,
        clearToken,

        /**
         * System Health Check
         */
        checkHealth: () => request('/health', { method: 'GET' }),

        /**
         * Retrieve Public Frontend Configuration (Supabase URL & Publishable Key)
         */
        getConfig: async () => {
            if (window.SUPABASE_CONFIG?.url && window.SUPABASE_CONFIG?.publishableKey) {
                return window.SUPABASE_CONFIG;
            }
            try {
                const res = await request('/config', { method: 'GET' });
                if (res.success && res.data) {
                    window.SUPABASE_CONFIG = {
                        url: res.data.supabaseUrl,
                        publishableKey: res.data.supabasePublishableKey
                    };
                    return window.SUPABASE_CONFIG;
                }
            } catch (err) {
                console.warn('[API Config]: Could not retrieve remote public config:', err.message);
            }
            return window.SUPABASE_CONFIG || null;
        },

        /**
         * Authentication & Profile API
         */
        auth: {
            syncProfile: (profileData) => request('/auth/sync', { method: 'POST', body: JSON.stringify(profileData) }),
            getProfile: () => request('/auth/me', { method: 'GET' }),
            updateProfile: (profileData) => request('/auth/profile', { method: 'PATCH', body: JSON.stringify(profileData) })
        },

        /**
         * Standard HTTP helpers
         */
        get: (endpoint, options) => request(endpoint, { ...options, method: 'GET' }),
        post: (endpoint, body, options) => request(endpoint, { ...options, method: 'POST', body: JSON.stringify(body) }),
        patch: (endpoint, body, options) => request(endpoint, { ...options, method: 'PATCH', body: JSON.stringify(body) }),
        delete: (endpoint, options) => request(endpoint, { ...options, method: 'DELETE' })
    };
})();

// Export globally for browser scripts
window.API = API;
