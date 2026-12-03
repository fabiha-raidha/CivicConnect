const db = require('../config/db');

/**
 * Centralized Security & Administrative Audit Logging Service
 * Implements strict append-only semantics.
 * Intentionally contains ZERO update or delete functions.
 */
class AuditService {
  /**
   * Log an administrative or sensitive action
   * @param {Object} params
   * @param {string} params.userId - Verified user UUID initiating the action
   * @param {string} params.action - Standard action identifier (e.g. 'USER_PROFILE_SYNCED')
   * @param {string} params.entityType - Target entity (e.g. 'USERS', 'REPORTS', 'ROLES')
   * @param {string} [params.entityId] - Target entity UUID
   * @param {Object} [params.details] - Arbitrary JSON payload of action metadata
   * @param {Object} [params.req] - Express request object for IP and User-Agent extraction
   */
  static async logAction({ userId, action, entityType, entityId = null, details = {}, req = null }) {
    let ipAddress = 'unknown';
    let userAgent = 'unknown';

    if (req) {
      ipAddress = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || req.ip || 'unknown';
      userAgent = req.headers['user-agent'] || 'unknown';
    }

    const queryText = `
      INSERT INTO audit_logs (user_id, action, entity_type, entity_id, ip_address, user_agent, details)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id, created_at;
    `;

    const queryParams = [
      userId || null,
      action,
      entityType || null,
      entityId || null,
      ipAddress,
      userAgent,
      JSON.stringify(details)
    ];

    try {
      const result = await db.query(queryText, queryParams);
      return result.rows[0];
    } catch (err) {
      // Never let an audit logging failure silently pass unnoticed
      console.error(`[AUDIT LOG FAILURE] Failed to write audit record for action "${action}":`, err.message);
      // In production, we do not throw to prevent crashing the primary request, but log critical error
      return null;
    }
  }
}

module.exports = AuditService;
