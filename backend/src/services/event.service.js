const db = require('../config/db');
const AuditService = require('./auditService');

function eventError(message, statusCode, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

class EventService {
  static async listEvents(userId = null) {
    const result = await db.query(`
      SELECT
        e.id,
        e.title,
        e.event_type,
        e.description,
        e.block,
        e.venue,
        e.event_date,
        e.status,
        e.created_at,
        a.code AS authority_code,
        a.name AS authority_name,
        COALESCE(rsvp_counts.going_count, 0)::int AS rsvp_count,
        COALESCE(my_rsvp.status, 'NONE') AS user_rsvp_status
      FROM community_events e
      LEFT JOIN authorities a ON a.id = e.authority_id
      LEFT JOIN (
        SELECT event_id, COUNT(*) AS going_count
        FROM event_rsvps
        WHERE status = 'GOING'
        GROUP BY event_id
      ) rsvp_counts ON rsvp_counts.event_id = e.id
      LEFT JOIN event_rsvps my_rsvp
        ON my_rsvp.event_id = e.id AND my_rsvp.user_id = $1
      ORDER BY
        CASE WHEN e.status = 'SCHEDULED' AND e.event_date >= CURRENT_TIMESTAMP THEN 0 ELSE 1 END,
        e.event_date ASC,
        e.created_at DESC;
    `, [userId]);
    return result.rows;
  }

  static async setEventRsvp({ eventId, userId, status }) {
    return db.transaction(async client => {
      const eventCheck = await client.query(`
        SELECT id, status
        FROM community_events
        WHERE id = $1;
      `, [eventId]);

      if (eventCheck.rowCount === 0) {
        throw eventError('Event not found.', 404, 'EVENT_NOT_FOUND');
      }
      if (eventCheck.rows[0].status !== 'SCHEDULED') {
        throw eventError(
          'RSVPs are only open for scheduled events.',
          409,
          'EVENT_NOT_SCHEDULED'
        );
      }

      await client.query(`
        INSERT INTO event_rsvps (event_id, user_id, status, updated_at)
        VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
        ON CONFLICT (event_id, user_id)
        DO UPDATE SET status = EXCLUDED.status, updated_at = CURRENT_TIMESTAMP;
      `, [eventId, userId, status]);

      const countRes = await client.query(`
        SELECT COUNT(*)::int AS rsvp_count
        FROM event_rsvps
        WHERE event_id = $1 AND status = 'GOING';
      `, [eventId]);

      return {
        event_id: eventId,
        status,
        rsvp_count: countRes.rows[0].rsvp_count
      };
    });
  }

  static async createEventAndNotify({
    title,
    eventType,
    description,
    block,
    venue,
    eventDate,
    userId,
    authorityId,
    req
  }) {
    return db.transaction(async client => {
      const eventResult = await client.query(`
        INSERT INTO community_events (
          title,
          event_type,
          description,
          block,
          venue,
          event_date,
          status,
          created_by_user_id,
          authority_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, 'SCHEDULED', $7, $8)
        RETURNING
          id,
          title,
          event_type,
          description,
          block,
          venue,
          event_date,
          status,
          created_at;
      `, [title, eventType, description, block, venue, eventDate, userId, authorityId]);

      const event = eventResult.rows[0];
      const formattedDate = new Date(event.event_date).toLocaleString('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short'
      });

      const typeLabel =
        eventType === 'FIRE_TRAINING'
          ? 'Fire Safety Training'
          : eventType === 'EMERGENCY_DRILL'
            ? 'Emergency Drill'
            : 'Community Event';

      const notifTitle = `New ${typeLabel}: ${event.title}`;
      const notifMessage =
        `${event.description} | Venue: ${event.venue} (${event.block}) | Date: ${formattedDate}`;

      // Broadcast notification to all active citizens (or matching residential block)
      const recipientsResult = await client.query(`
        SELECT DISTINCT u.id
        FROM users u
        JOIN user_roles ur ON ur.user_id = u.id
        JOIN roles recipient_role ON recipient_role.id = ur.role_id
        WHERE recipient_role.name = 'CITIZEN'
          AND COALESCE(u.is_active, TRUE) = TRUE
          AND (
            $1 = 'All Blocks'
            OR LOWER(TRIM(REGEXP_REPLACE(
              COALESCE(u.residential_block, ''),
              '^Block[[:space:]]+',
              '',
              'i'
            ))) = LOWER(TRIM(REGEXP_REPLACE(
              $1,
              '^Block[[:space:]]+',
              '',
              'i'
            )))
          );
      `, [block]);

      let notifiedCount = 0;
      if (recipientsResult.rowCount > 0) {
        const userIds = recipientsResult.rows.map(r => r.id);
        const insertNotifResult = await client.query(`
          INSERT INTO notifications (user_id, report_id, title, message, type)
          SELECT uid, NULL, $1, $2, $3
          FROM UNNEST($4::uuid[]) AS uid;
        `, [notifTitle, notifMessage, eventType, userIds]);
        notifiedCount = insertNotifResult.rowCount;
      }

      await AuditService.logAction({
        userId,
        action: 'COMMUNITY_EVENT_CREATED',
        entityType: 'COMMUNITY_EVENTS',
        entityId: event.id,
        details: {
          title: event.title,
          eventType,
          block,
          notifiedCount
        },
        req,
        required: true,
        client
      });

      return { event, notifiedCount };
    });
  }

  static async cancelEvent({ eventId, userId, authorityId, req }) {
    return db.transaction(async client => {
      const result = await client.query(`
        UPDATE community_events
        SET status = 'CANCELLED',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
          AND authority_id = $2
          AND status = 'SCHEDULED'
        RETURNING id, title, status;
      `, [eventId, authorityId]);

      if (result.rowCount === 0) {
        throw eventError(
          'Scheduled event not found.',
          404,
          'EVENT_NOT_FOUND'
        );
      }

      await AuditService.logAction({
        userId,
        action: 'COMMUNITY_EVENT_CANCELLED',
        entityType: 'COMMUNITY_EVENTS',
        entityId: eventId,
        details: { title: result.rows[0].title },
        req,
        required: true,
        client
      });

      return result.rows[0];
    });
  }

  static async getMyNotifications(userId) {
    const result = await db.query(`
      SELECT
        id,
        report_id,
        title,
        message,
        type,
        COALESCE(is_read, FALSE) AS is_read,
        created_at
      FROM notifications
      WHERE user_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 50;
    `, [userId]);

    const unreadCount = result.rows.filter(n => !n.is_read).length;
    return { notifications: result.rows, unreadCount };
  }

  static async markNotificationRead({ notificationId, userId }) {
    const result = await db.query(`
      UPDATE notifications
      SET is_read = TRUE
      WHERE id = $1
        AND user_id = $2
      RETURNING id, is_read;
    `, [notificationId, userId]);

    if (result.rowCount === 0) {
      throw eventError('Notification not found.', 404, 'NOTIFICATION_NOT_FOUND');
    }
    return result.rows[0];
  }

  static async markAllNotificationsRead(userId) {
    const result = await db.query(`
      UPDATE notifications
      SET is_read = TRUE
      WHERE user_id = $1
        AND COALESCE(is_read, FALSE) = FALSE;
    `, [userId]);

    return { updatedCount: result.rowCount };
  }
}

module.exports = EventService;