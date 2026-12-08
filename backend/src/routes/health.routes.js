
const express = require('express');
const router = express.Router();
const config = require('../config/env');
const db = require('../config/db');

/**
 * @route   GET /api/health
 * @desc    API health and actual database connectivity check
 * @access  Public
 */
router.get('/', async (req, res, next) => {
  try {
    const databaseConfigured = db.isConfigured();

    // Check actual PostgreSQL connectivity rather than assuming
    // that an initialized connection pool is connected.
    const databaseConnected = databaseConfigured
      ? await db.checkConnection()
      : false;

    const databaseStatus = databaseConnected
      ? 'CONNECTED'
      : databaseConfigured
        ? 'UNAVAILABLE'
        : 'IN_MEMORY_MOCK_MODE';

    // In-memory mode is acceptable for local development only.
    const ready = databaseConnected ||
      (!config.isProduction && !databaseConfigured);

    res.status(ready ? 200 : 503).json({
      success: ready,
      data: {
        status: ready ? 'UP' : 'DEGRADED',
        service: 'CivicConnect REST API',
        version: '1.0.0',
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.floor(process.uptime()),
        environment: config.nodeEnv,
        database: {
          configured: databaseConfigured,
          connected: databaseConnected,
          status: databaseStatus
        },
        geoRestriction: {
          targetArea: config.targetArea.name,
          status: config.targetArea.status,
          enforced: config.enforceGeoRestriction
        }
      }
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
