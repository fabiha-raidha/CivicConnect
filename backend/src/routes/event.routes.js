const express = require('express');
const router = express.Router();

const EventController = require('../controllers/event.controller');
const {
  authenticate,
  requireAuth,
  requireRole,
  requireAuthority
} = require('../middleware/auth');

router.use(authenticate, requireAuth);

// Events & Trainings
router.get(
  '/',
  requireRole(['CITIZEN', 'BWA_ADMIN', 'DNCC_OFFICER', 'PLATFORM_ADMIN']),
  EventController.listEvents
);
router.post(
  '/',
  requireAuthority('BWA'),
  EventController.createEvent
);
router.patch(
  '/:eventId/cancel',
  requireAuthority('BWA'),
  EventController.cancelEvent
);

// Citizen Notifications
router.get(
  '/notifications/my',
  requireRole(['CITIZEN']),
  EventController.getMyNotifications
);
router.patch(
  '/notifications/read-all',
  requireRole(['CITIZEN']),
  EventController.markAllNotificationsRead
);
router.patch(
  '/notifications/:notificationId/read',
  requireRole(['CITIZEN']),
  EventController.markNotificationRead
);

router.post(
  '/:eventId/rsvp',
  requireRole(['CITIZEN']),
  EventController.setEventRsvp
);

module.exports = router;