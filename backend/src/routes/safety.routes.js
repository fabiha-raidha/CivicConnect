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
  '/sos/active',
  requireRole(SAFETY_READ_ROLES),
  SafetyController.getActiveSos
);
router.post(
  '/sos',
  requireRole(['BWA_ADMIN', 'DNCC_OFFICER']),
  SafetyController.broadcastSos
);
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
router.get(
  '/hydrants',
  requireRole(SAFETY_READ_ROLES),
  SafetyController.getHydrants
);
router.patch(
  '/hydrants/:hydrantId/service',
  requireRole(['DNCC_OFFICER']),
  SafetyController.updateHydrantServiceDates
);

module.exports = router;