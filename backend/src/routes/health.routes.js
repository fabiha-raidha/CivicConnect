const express = require('express');
const router = express.Router();
const config = require('../config/env');
const db = require('../config/db');

/**
 * @route   GET /api/health
 * @desc    System health check and diagnostic endpoint
 * @access  Public
 */
router.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      status: 'UP',
      service: 'CivicConnect REST API',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      environment: config.nodeEnv,
      database: {
        configured: db.isConfigured(),
        status: db.isConfigured() ? 'Connected / Pool Active' : 'Offline / In-Memory Mock Mode Active'
      },
      geoRestriction: {
        targetArea: config.targetArea.name,
        status: config.targetArea.status,
        enforced: config.enforceGeoRestriction
      }
    }
  });
});

module.exports = router;
