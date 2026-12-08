const express = require('express');
const router = express.Router();

const SafetyController = require('../controllers/safety.controller');
const {
  authenticate,
  requireAuth,
  requireRole
} = require('../middleware/auth');

const SAFETY_READ_ROLES = [
  'CITIZEN',
  'BWA_ADMIN',
  'DNCC_OFFICER',
  'PLATFORM_ADMIN'
];

router.use(authenticate, requireAuth);

router.get(
  '/map',
  requireRole(SAFETY_READ_ROLES),
  SafetyController.getSafetyMap
);
router.get(
  '/resources',
  requireRole(SAFETY_READ_ROLES),
  SafetyController.getEmergencyResources
);

module.exports = router;
