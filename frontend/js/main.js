/**
 * CivicConnect Homepage & Health Monitor Logic
 */
document.addEventListener('DOMContentLoaded', () => {
    const healthIndicator = document.getElementById('health-indicator');
    const apiService = document.getElementById('api-service');
    const apiVersion = document.getElementById('api-version');
    const apiUptime = document.getElementById('api-uptime');
    const apiEnv = document.getElementById('api-env');
    const apiGeo = document.getElementById('api-geo');
    const apiDb = document.getElementById('api-db');
    const apiTimestamp = document.getElementById('api-timestamp');
    const btnRefresh = document.getElementById('btn-refresh-health');

    async function loadHealthStatus() {
        if (!healthIndicator) return;

        healthIndicator.className = 'status-badge badge-pending';
        healthIndicator.textContent = 'Checking...';

        try {
            const response = await window.API.checkHealth();
            if (response.success && response.data) {
                const data = response.data;
                healthIndicator.className = 'status-badge badge-online';
                healthIndicator.textContent = 'API Online (HTTP 200)';

                apiService.textContent = data.service || 'CivicConnect REST API';
                apiVersion.textContent = `v${data.version || '1.0.0'}`;
                apiUptime.textContent = `${data.uptimeSeconds}s`;
                apiEnv.textContent = data.environment || 'development';
                apiGeo.textContent = data.geoRestriction?.enforced 
                    ? `Enforced (${data.geoRestriction.targetArea})` 
                    : 'Disabled';
                apiDb.textContent = data.database?.status || 'Pending Credentials';
                apiTimestamp.textContent = `Last Checked: ${new Date(data.timestamp).toLocaleTimeString()}`;
            }
        } catch (error) {
            healthIndicator.className = 'status-badge badge-offline';
            healthIndicator.textContent = 'API Offline';
            apiService.textContent = 'Unable to reach backend';
            apiDb.textContent = 'Make sure backend server is running on port 5000';
            apiTimestamp.textContent = `Error: ${error.message}`;
        }
    }

    if (btnRefresh) {
        btnRefresh.addEventListener('click', loadHealthStatus);
    }

    // Initial check on load
    loadHealthStatus();
});
