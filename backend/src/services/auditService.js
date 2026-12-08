
const db = require('../config/db');

/**
 * Centralized Security & Administrative Audit Logging Service.
 *
 * Provides append-only audit writes through the application service.
 * Database-level protections remain subject to privileged operators.
 *
 * Supports both:
 * - Ordinary database writes through db.query().
 * - Transaction-bound writes through a supplied PostgreSQL client.
 */
class AuditService {
  /**
   * Log an administrative or sensitive action.
   *
   * @param {Object} params
   * @param {string} params.userId
   *   Verified user UUID initiating the action.
   * @param {string} params.action
   *   Standard action identifier.
   * @param {string} params.entityType
   *   Target entity, e.g. USERS or REPORTS.
   * @param {string|null} [params.entityId]
   *   Target entity UUID.
   * @param {Object} [params.details]
   *   Arbitrary JSON metadata.
   * @param {Object|null} [params.req]
   *   Express request object for IP and User-Agent extraction.
   * @param {boolean} [params.required]
   *   Fail the parent operation if the audit write fails.
   * @param {Object|null} [params.client]
   *   Optional transaction client exposing query(text, params).
   */
  static async logAction({
    userId,
    action,
    entityType,
    entityId = null,
    details = {},
    req = null,
    required = false,
    client = null
  }) {
    let ipAddress = 'unknown';
    let userAgent = 'unknown';

    if (req) {
      ipAddress =
        req.headers['x-forwarded-for'] ||
        req.socket?.remoteAddress ||
        req.ip ||
        'unknown';

      userAgent = req.headers['user-agent'] || 'unknown';
    }

    // Use the supplied transaction client when available.
    // Otherwise retain the existing normal database query behaviour.
    const queryRunner = client || db;

    if (typeof queryRunner.query !== 'function') {
      throw new TypeError(
        'Audit query client must expose a query(text, params) method.'
      );
    }

    const queryText = `
      INSERT INTO audit_logs (
        user_id,
        action,
        entity_type,
        entity_id,
        ip_address,
        user_agent,
        details
      )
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
      const result = await queryRunner.query(
        queryText,
        queryParams
      );

      return result.rows?.[0] || null;
    } catch (err) {
      console.error(
        `[AUDIT LOG FAILURE] Failed to write audit record for action "${action}":`,
        err.message
      );

      if (required) {
        const auditError = new Error(
          'The operation could not be completed because audit logging is unavailable.'
        );

        auditError.name = 'AuditLogUnavailableError';
        auditError.statusCode = 503;
        auditError.code = 'AUDIT_LOG_UNAVAILABLE';
        auditError.cause = err;

        throw auditError;
      }

      // Preserve best-effort behaviour for ordinary audit events.
      return null;
    }
  }
}

module.exports = AuditService;
