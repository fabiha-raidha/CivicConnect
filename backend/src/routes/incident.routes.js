const express = require('express');
const router = express.Router();

const SafetyController = require('../controllers/safety.controller');
const {
  authenticate,
  requireAuth,
  requireRole
} = require('../middleware/auth');

router.use(authenticate, requireAuth);

router.post(
  '/',
  requireRole(['CITIZEN']),
  SafetyController.createIncident
);
router.get(
  '/my',
  requireRole(['CITIZEN']),
  SafetyController.getMyIncidents
);

module.exports = router;
