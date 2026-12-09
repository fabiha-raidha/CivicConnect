const EventService = require('../services/event.service');

const VALID_EVENT_TYPES = new Set([
  'COMMUNITY_EVENT',
  'FIRE_TRAINING',
  'EMERGENCY_DRILL',
  'AWARENESS_DRIVE'
]);

const VALID_BLOCKS = new Set([
  'All Blocks',
  ...Array.from({ length: 13 }, (_, i) => `Block ${String.fromCharCode(65 + i)}`)
]);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validationError(res, code, message) {
  return res.status(400).json({
    success: false,
    error: { code, message }
  });
}

class EventController {
  static async listEvents(req, res, next) {
    try {
      const events = await EventService.listEvents(req.user.id);
      return res.status(200).json({
        success: true,
        data: { events, count: events.length }
      });
    } catch (err) {
      next(err);
    }
  }

  static async createEvent(req, res, next) {
    const body = req.body || {};
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const eventType = body.event_type || 'COMMUNITY_EVENT';
    const description =
      typeof body.description === 'string' ? body.description.trim() : '';
    const block = body.block || 'All Blocks';
    const venue = typeof body.venue === 'string' ? body.venue.trim() : '';
    const eventDate = body.event_date ? new Date(body.event_date) : null;

    if (!title || title.length > 200) {
      return validationError(
        res,
        'INVALID_EVENT_TITLE',
        'Event title is required and must not exceed 200 characters.'
      );
    }
    if (!VALID_EVENT_TYPES.has(eventType)) {
      return validationError(
        res,
        'INVALID_EVENT_TYPE',
        'Select a valid event or training type.'
      );
    }
    if (!description || description.length > 3000) {
      return validationError(
        res,
        'INVALID_EVENT_DESCRIPTION',
        'Event description is required and must not exceed 3,000 characters.'
      );
    }
    if (!VALID_BLOCKS.has(block)) {
      return validationError(
        res,
        'INVALID_EVENT_BLOCK',
        'Select All Blocks or a valid Bashundhara block (A-M).'
      );
    }
    if (!venue || venue.length > 255) {
      return validationError(
        res,
        'INVALID_EVENT_VENUE',
        'Venue is required and must not exceed 255 characters.'
      );
    }
    if (!eventDate || Number.isNaN(eventDate.getTime())) {
      return validationError(
        res,
        'INVALID_EVENT_DATE',
        'Provide a valid date and time for the event or training.'
      );
    }

    try {
      const result = await EventService.createEventAndNotify({
        title,
        eventType,
        description,
        block,
        venue,
        eventDate: eventDate.toISOString(),
        userId: req.user.id,
        authorityId: req.user.authorityId,
        req
      });

      return res.status(201).json({
        success: true,
        message: `Event scheduled and ${result.notifiedCount} resident(s) notified.`,
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async cancelEvent(req, res, next) {
    const eventId = req.params.eventId;
    if (!UUID_PATTERN.test(eventId || '')) {
      return validationError(res, 'INVALID_EVENT_ID', 'Provide a valid event ID.');
    }

    try {
      const event = await EventService.cancelEvent({
        eventId,
        userId: req.user.id,
        authorityId: req.user.authorityId,
        req
      });
      return res.status(200).json({
        success: true,
        message: 'Event cancelled successfully.',
        data: { event }
      });
    } catch (err) {
      next(err);
    }
  }

  static async setEventRsvp(req, res, next) {
    const eventId = req.params.eventId;
    if (!UUID_PATTERN.test(eventId || '')) {
      return validationError(res, 'INVALID_EVENT_ID', 'Provide a valid event ID.');
    }
    const status = req.body && req.body.status;
    if (!['GOING', 'CANCELLED'].includes(status)) {
      return validationError(
        res,
        'INVALID_RSVP_STATUS',
        'RSVP status must be GOING or CANCELLED.'
      );
    }

    try {
      const rsvp = await EventService.setEventRsvp({
        eventId,
        userId: req.user.id,
        status
      });
      return res.status(200).json({
        success: true,
        message: status === 'GOING' ? 'RSVP confirmed.' : 'RSVP cancelled.',
        data: { rsvp }
      });
    } catch (err) {
      next(err);
    }
  }

  static async getMyNotifications(req, res, next) {
    try {
      const data = await EventService.getMyNotifications(req.user.id);
      return res.status(200).json({
        success: true,
        data
      });
    } catch (err) {
      next(err);
    }
  }

  static async markNotificationRead(req, res, next) {
    const notificationId = req.params.notificationId;
    if (!UUID_PATTERN.test(notificationId || '')) {
      return validationError(
        res,
        'INVALID_NOTIFICATION_ID',
        'Provide a valid notification ID.'
      );
    }

    try {
      const notification = await EventService.markNotificationRead({
        notificationId,
        userId: req.user.id
      });
      return res.status(200).json({
        success: true,
        data: { notification }
      });
    } catch (err) {
      next(err);
    }
  }

  static async markAllNotificationsRead(req, res, next) {
    try {
      const result = await EventService.markAllNotificationsRead(req.user.id);
      return res.status(200).json({
        success: true,
        data: result
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = EventController;