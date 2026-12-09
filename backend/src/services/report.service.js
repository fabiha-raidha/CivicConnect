
const crypto = require('crypto');
const db = require('../config/db');
const config = require('../config/env');
const AuditService = require('./auditService');

const MAX_REPORT_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REPORT_IMAGES = 5;

function workflowError(message, statusCode, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function getValidatedImageType(contentType, imageBuffer) {
  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    throw workflowError(
      'Choose a non-empty image file.',
      400,
      'INVALID_REPORT_IMAGE'
    );
  }

  if (imageBuffer.length > MAX_REPORT_IMAGE_BYTES) {
    throw workflowError(
      'Each report image must be 5 MB or smaller.',
      413,
      'REPORT_IMAGE_TOO_LARGE'
    );
  }

  const imageTypes = {
    'image/jpeg': {
      extension: 'jpg',
      matches: buffer =>
        buffer.length >= 3 &&
        buffer[0] === 0xff &&
        buffer[1] === 0xd8 &&
        buffer[2] === 0xff
    },
    'image/png': {
      extension: 'png',
      matches: buffer =>
        buffer.length >= 8 &&
        buffer.subarray(0, 8).equals(
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        )
    },
    'image/webp': {
      extension: 'webp',
      matches: buffer =>
        buffer.length >= 12 &&
        buffer.toString('ascii', 0, 4) === 'RIFF' &&
        buffer.toString('ascii', 8, 12) === 'WEBP'
    }
  };
  const imageType = imageTypes[contentType];

  if (!imageType || !imageType.matches(imageBuffer)) {
    throw workflowError(
      'Upload a valid JPEG, PNG, or WebP image.',
      415,
      'UNSUPPORTED_REPORT_IMAGE'
    );
  }

  return imageType;
}

class ReportService {
  /**
   * Retrieve all active report categories.
   */
  static async getActiveCategories() {
    const result = await db.query(`
      SELECT
        id,
        name,
        code,
        description
      FROM categories
      WHERE is_active = TRUE
      ORDER BY name ASC;
    `);

    return result.rows;
  }

  static async findNearbyDuplicates(
    { categoryId, latitude, longitude },
    client = db
  ) {
    const result = await client.query(`
      SELECT
        r.id,
        r.tracking_code,
        r.title,
        r.latitude,
        r.longitude,
        r.block,
        r.status,
        r.created_at
      FROM reports r
      WHERE r.category_id = $1
        AND r.deleted_at IS NULL
        AND r.status NOT IN ('Rejected', 'Closed', 'Resolved')
        AND ABS(r.latitude - $2) <= 0.0015
        AND ABS(r.longitude - $3) <= 0.0015
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 3;
    `, [categoryId, latitude, longitude]);

    return result.rows;
  }

  /**
   * Create a report, initial status-history entry and audit record
   * within one atomic transaction.
   */
  static async createReport({ userId, reportData, req }) {
    const {
      category_id,
      title,
      description,
      latitude,
      longitude,
      location_description,
      block
    } = reportData;

    return db.transaction(async (client) => {
      // Verify that the selected category exists and is active.
      const categoryResult = await client.query(`
        SELECT
          category.id,
          category.name,
          category.code,
          category.default_authority_id,
          authority.id AS configured_authority_id
        FROM categories category
        LEFT JOIN authorities authority
          ON authority.id = category.default_authority_id
        WHERE category.id = $1
          AND category.is_active = TRUE;
      `, [category_id]);

      if (categoryResult.rowCount === 0) {
        const error = new Error(
          'The selected report category does not exist or is inactive.'
        );
        error.statusCode = 400;
        error.code = 'INVALID_REPORT_CATEGORY';
        throw error;
      }

      const category = categoryResult.rows[0];
      const possibleDuplicates = await this.findNearbyDuplicates({
        categoryId: category.id,
        latitude,
        longitude
      }, client);

      if (
        !category.default_authority_id ||
        !category.configured_authority_id
      ) {
        throw workflowError(
          'The selected active report category has no valid default authority configured.',
          500,
          'CATEGORY_AUTHORITY_CONFIGURATION_ERROR'
        );
      }

      const reportId = crypto.randomUUID();
      const historyId = crypto.randomUUID();

      const datePart = new Date()
        .toISOString()
        .slice(0, 10)
        .replace(/-/g, '');

      const randomPart = crypto.randomBytes(4)
        .toString('hex')
        .toUpperCase();

      const trackingCode = `CC-${datePart}-${randomPart}`;

      // 1. Create the report.
      const reportResult = await client.query(`
        INSERT INTO reports (
          id,
          tracking_code,
          user_id,
          category_id,
          title,
          description,
          latitude,
          longitude,
          location_description,
          block,
          status,
          priority,
          assigned_authority_id,
          initial_assignment_recorded
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13, $14
        )
        RETURNING *;
      `, [
        reportId,
        trackingCode,
        userId,
        category.id,
        title,
        description,
        latitude,
        longitude,
        location_description || null,
        block,
        'Submitted',
        'Medium',
        category.default_authority_id,
        true
      ]);

      const report = reportResult.rows[0];

      // 2. Record the initial status transition.
      await client.query(`
        INSERT INTO report_status_history (
          id,
          report_id,
          previous_status,
          new_status,
          changed_by_user_id,
          change_reason
        )
        VALUES ($1, $2, $3, $4, $5, $6);
      `, [
        historyId,
        report.id,
        null,
        'Submitted',
        userId,
        'Initial report submission'
      ]);

      // 3. Record automatic routing without implying officer acceptance.
      await client.query(`
        INSERT INTO assignments (
          report_id,
          from_authority_id,
          to_authority_id,
          assigned_by_user_id,
          status,
          responded_at,
          superseded_at
        )
        VALUES ($1, NULL, $2, $3, $4, NULL, NULL);
      `, [
        report.id,
        category.default_authority_id,
        null,
        'AUTO_ASSIGNED'
      ]);

      // 4. Write a required audit record using the SAME transaction.
      await AuditService.logAction({
        userId,
        action: 'REPORT_CREATED',
        entityType: 'REPORTS',
        entityId: report.id,
        details: {
          trackingCode: report.tracking_code,
          categoryCode: category.code,
          block
        },
        req,
        required: true,
        client
      });

      return {
        ...report,
        category_name: category.name,
        category_code: category.code,
        possible_duplicates: possibleDuplicates
      };
    });
  }

  static async getBwaQueue(authorityId) {
    const result = await db.query(`
      SELECT
        r.id,
        r.tracking_code,
        r.title,
        r.description,
        r.latitude,
        r.longitude,
        r.block,
        r.status,
        r.priority,
        r.created_at,
        COALESCE(upv.upvote_count, 0)::int AS upvote_count,
        ROUND(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - r.created_at)) / 3600.0, 1) AS hours_open,
        (
          r.status NOT IN ('Resolved', 'Closed', 'Rejected')
          AND r.created_at <= CURRENT_TIMESTAMP - INTERVAL '48 hours'
        ) AS sla_overdue,
        c.name AS category_name,
        c.code AS category_code,
        assignment.id AS assignment_id,
        assignment.status AS assignment_status,
        assignment.reason AS assignment_reason,
        assignment.assignment_notes,
        assignment.assigned_at,
        assignment.responded_at,
        assignment.from_authority_code,
        assignment.to_authority_code
      FROM reports r
      LEFT JOIN categories c
        ON c.id = r.category_id
      LEFT JOIN (
        SELECT report_id, COUNT(*) AS upvote_count
        FROM report_upvotes
        GROUP BY report_id
      ) upv ON upv.report_id = r.id
      LEFT JOIN LATERAL (
        SELECT
          a.id,
          a.status,
          a.reason,
          a.assignment_notes,
          a.assigned_at,
          a.responded_at,
          source.code AS from_authority_code,
          target.code AS to_authority_code
        FROM assignments a
        LEFT JOIN authorities source
          ON source.id = a.from_authority_id
        JOIN authorities target
          ON target.id = a.to_authority_id
        WHERE a.report_id = r.id
          AND (
            a.from_authority_id = $1
            OR a.to_authority_id = $1
          )
        ORDER BY a.assigned_at DESC, a.id DESC
        LIMIT 1
      ) assignment ON TRUE
      WHERE r.deleted_at IS NULL
        AND r.assigned_authority_id = $1
      ORDER BY r.created_at ASC, r.id ASC;
    `, [authorityId]);

    return result.rows.map(report => ({
      ...report,
      coordinates: {
        latitude: Number(report.latitude),
        longitude: Number(report.longitude)
      }
    }));
  }

  static async getDnccQueue(authorityId) {
    const result = await db.query(`
      SELECT
        r.id,
        r.tracking_code,
        r.title,
        r.description,
        r.latitude,
        r.longitude,
        r.block,
        r.status,
        r.priority,
        r.created_at,
        COALESCE(upv.upvote_count, 0)::int AS upvote_count,
        ROUND(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - r.created_at)) / 3600.0, 1) AS hours_open,
        (
          r.status NOT IN ('Resolved', 'Closed', 'Rejected')
          AND r.created_at <= CURRENT_TIMESTAMP - INTERVAL '48 hours'
        ) AS sla_overdue,
        c.name AS category_name,
        c.code AS category_code,
        assignment.id AS assignment_id,
        assignment.status AS assignment_status,
        assignment.reason AS assignment_reason,
        assignment.assignment_notes,
        assignment.assigned_at,
        assignment.responded_at,
        assignment.from_authority_code,
        assignment.to_authority_code
      FROM reports r
      LEFT JOIN categories c
        ON c.id = r.category_id
      LEFT JOIN (
        SELECT report_id, COUNT(*) AS upvote_count
        FROM report_upvotes
        GROUP BY report_id
      ) upv ON upv.report_id = r.id
      LEFT JOIN LATERAL (
        SELECT
          a.id,
          a.status,
          a.reason,
          a.assignment_notes,
          a.assigned_at,
          a.responded_at,
          source.code AS from_authority_code,
          target.code AS to_authority_code
        FROM assignments a
        LEFT JOIN authorities source
          ON source.id = a.from_authority_id
        JOIN authorities target
          ON target.id = a.to_authority_id
        WHERE a.report_id = r.id
          AND a.to_authority_id = $1
        ORDER BY a.assigned_at DESC, a.id DESC
        LIMIT 1
      ) assignment ON TRUE
      WHERE r.deleted_at IS NULL
        AND r.assigned_authority_id = $1
      ORDER BY
        CASE WHEN assignment.status = 'PENDING_ACCEPTANCE' THEN 0 ELSE 1 END,
        r.created_at ASC,
        r.id ASC;
    `, [authorityId]);

    return result.rows.map(report => ({
      ...report,
      coordinates: {
        latitude: Number(report.latitude),
        longitude: Number(report.longitude)
      }
    }));
  }

  static async transitionAssignedReport({
    reportId,
    userId,
    authorityId,
    allowedStatuses,
    newStatus,
    changeReason,
    action,
    details = {},
    req,
    beforeUpdate,
    notification
  }) {
    return db.transaction(async (client) => {
      const reportResult = await client.query(`
        SELECT
          id,
          tracking_code,
          user_id,
          assigned_authority_id,
          status,
          initial_assignment_recorded
        FROM reports
        WHERE id = $1
          AND deleted_at IS NULL
        FOR UPDATE;
      `, [reportId]);

      if (reportResult.rowCount === 0) {
        throw workflowError(
          'Report not found.',
          404,
          'REPORT_NOT_FOUND'
        );
      }

      const report = reportResult.rows[0];
      if (report.assigned_authority_id !== authorityId) {
        throw workflowError(
          'Report not found in this authority queue.',
          404,
          'REPORT_NOT_FOUND'
        );
      }

      if (!allowedStatuses.includes(report.status)) {
        throw workflowError(
          `Report cannot transition from ${report.status} to ${newStatus}.`,
          409,
          'INVALID_REPORT_STATUS'
        );
      }

      const operationDetails = beforeUpdate
        ? await beforeUpdate(client, report)
        : {};
      const nextAuthorityId =
        operationDetails.assignedAuthorityId || null;

      const updatedResult = await client.query(`
        UPDATE reports
        SET status = $1,
            assigned_authority_id = COALESCE($2, assigned_authority_id),
            updated_at = NOW()
        WHERE id = $3
        RETURNING id, tracking_code, status;
      `, [newStatus, nextAuthorityId, reportId]);

      await client.query(`
        INSERT INTO report_status_history (
          report_id,
          previous_status,
          new_status,
          changed_by_user_id,
          change_reason
        )
        VALUES ($1, $2, $3, $4, $5);
      `, [
        reportId,
        report.status,
        newStatus,
        userId,
        changeReason
      ]);

      if (notification) {
        await client.query(`
          INSERT INTO notifications (
            user_id,
            report_id,
            title,
            message,
            type
          )
          VALUES ($1, $2, $3, $4, $5);
        `, [
          report.user_id,
          reportId,
          notification.title,
          notification.message(report.tracking_code),
          'REPORT_STATUS'
        ]);
      }

      await AuditService.logAction({
        userId,
        action,
        entityType: 'REPORTS',
        entityId: reportId,
        details: {
          ...details,
          ...operationDetails,
          previousStatus: report.status,
          newStatus
        },
        req,
        required: true,
        client
      });

      return updatedResult.rows[0];
    });
  }

  static async verifyBwaReport({ reportId, userId, authorityId, req }) {
    return this.transitionAssignedReport({
      reportId,
      userId,
      authorityId,
      allowedStatuses: ['Submitted'],
      newStatus: 'Verified',
      changeReason: 'Report verified by BWA.',
      action: 'REPORT_VERIFIED',
      req,
      beforeUpdate: async (client) => {
        await client.query(`
          INSERT INTO report_verifications (
            report_id,
            moderator_id,
            decision
          )
          VALUES ($1, $2, $3);
        `, [reportId, userId, 'VERIFIED']);
        return {};
      },
      notification: {
        title: 'Report verified',
        message: trackingCode =>
          `Your report ${trackingCode} has been verified by BWA.`
      }
    });
  }

  static async rejectBwaReport({
    reportId,
    userId,
    authorityId,
    reason,
    req
  }) {
    return this.transitionAssignedReport({
      reportId,
      userId,
      authorityId,
      allowedStatuses: ['Submitted'],
      newStatus: 'Rejected',
      changeReason: reason,
      action: 'REPORT_REJECTED',
      details: { rejectionReason: reason },
      req,
      beforeUpdate: async (client) => {
        await client.query(`
          INSERT INTO report_verifications (
            report_id,
            moderator_id,
            decision,
            rejection_reason
          )
          VALUES ($1, $2, $3, $4);
        `, [reportId, userId, 'REJECTED', reason]);
        return {};
      },
      notification: {
        title: 'Report rejected',
        message: trackingCode =>
          `Your report ${trackingCode} was rejected. Reason: ${reason}`
      }
    });
  }

  static async escalateBwaReport({
    reportId,
    userId,
    authorityId,
    reason,
    assignmentNotes,
    req
  }) {
    return this.transitionAssignedReport({
      reportId,
      userId,
      authorityId,
      allowedStatuses: ['Verified'],
      newStatus: 'Escalated',
      changeReason: reason,
      action: 'REPORT_ESCALATED_TO_DNCC',
      details: { reason },
      req,
      beforeUpdate: async (client, report) => {
        const assignmentsResult = await client.query(`
          SELECT
            id,
            from_authority_id,
            to_authority_id,
            status,
            assigned_at,
            responded_at
          FROM assignments
          WHERE report_id = $1
          ORDER BY assigned_at ASC, id ASC
          FOR UPDATE;
        `, [reportId]);

        const existingAssignments = assignmentsResult.rows;
        let currentBwaAssignment = null;

        if (existingAssignments.length === 0) {
          if (report.initial_assignment_recorded === true) {
            throw workflowError(
              'Report assignment history is inconsistent with its recorded initial assignment.',
              500,
              'ASSIGNMENT_HISTORY_INTEGRITY_ERROR'
            );
          }
        } else {
          const rootAssignments = existingAssignments.filter(
            assignment => assignment.from_authority_id === null
          );
          const currentAssignments = existingAssignments.filter(
            assignment => assignment.status !== 'SUPERSEDED'
          );

          if (
            report.initial_assignment_recorded !== true ||
            rootAssignments.length !== 1 ||
            existingAssignments.length !== 1 ||
            currentAssignments.length !== 1 ||
            rootAssignments[0].to_authority_id !== authorityId ||
            currentAssignments[0].id !== rootAssignments[0].id ||
            rootAssignments[0].status !== 'AUTO_ASSIGNED'
          ) {
            throw workflowError(
              'Report assignment history conflicts with its current BWA authority.',
              500,
              'ASSIGNMENT_HISTORY_INTEGRITY_ERROR'
            );
          }

          currentBwaAssignment = rootAssignments[0];
        }

        const authorityResult = await client.query(`
          SELECT id
          FROM authorities
          WHERE code = $1;
        `, ['DNCC']);

        if (authorityResult.rowCount === 0) {
          throw workflowError(
            'DNCC authority is not configured.',
            500,
            'AUTHORITY_CONFIGURATION_ERROR'
          );
        }

        const dnccAuthorityId = authorityResult.rows[0].id;
        if (currentBwaAssignment) {
          const supersededResult = await client.query(`
            UPDATE assignments
            SET status = 'SUPERSEDED',
                superseded_at = NOW()
            WHERE id = $1
              AND status = 'AUTO_ASSIGNED'
              AND superseded_at IS NULL
            RETURNING id;
          `, [currentBwaAssignment.id]);

          if (supersededResult.rowCount !== 1) {
            throw workflowError(
              'The current BWA assignment changed before escalation could be recorded.',
              409,
              'STALE_ASSIGNMENT'
            );
          }
        }

        const assignmentResult = await client.query(`
          INSERT INTO assignments (
            report_id,
            from_authority_id,
            to_authority_id,
            assigned_by_user_id,
            reason,
            assignment_notes,
            status
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          RETURNING id;
        `, [
          reportId,
          authorityId,
          dnccAuthorityId,
          userId,
          reason,
          assignmentNotes || reason,
          'PENDING_ACCEPTANCE'
        ]);

        return {
          assignedAuthorityId: dnccAuthorityId,
          assignmentId: assignmentResult.rows[0].id,
          toAuthorityCode: 'DNCC'
        };
      },
      notification: {
        title: 'Report escalated to DNCC',
        message: trackingCode =>
          `Your report ${trackingCode} has been escalated to DNCC.`
      }
    });
  }

  static async resolveBwaReport({
    reportId,
    userId,
    authorityId,
    resolutionNote,
    req
  }) {
    return this.transitionAssignedReport({
      reportId,
      userId,
      authorityId,
      allowedStatuses: ['Submitted', 'Verified'],
      newStatus: 'Resolved',
      changeReason: resolutionNote,
      action: 'REPORT_RESOLVED_BY_BWA',
      details: { resolutionNote },
      req,
      beforeUpdate: async (client) => {
        await client.query(`
          INSERT INTO comments (
            report_id,
            user_id,
            content,
            is_official_response,
            is_internal_note
          )
          VALUES ($1, $2, $3, TRUE, FALSE);
        `, [reportId, userId, resolutionNote]);
        return {};
      },
      notification: {
        title: 'Report resolved by BWA',
        message: trackingCode =>
          `Your report ${trackingCode} has been resolved by BWA.`
      }
    });
  }

  static async acceptDnccAssignment({
    reportId,
    userId,
    authorityId,
    req
  }) {
    return this.transitionAssignedReport({
      reportId,
      userId,
      authorityId,
      allowedStatuses: ['Escalated', 'Submitted'],
      newStatus: 'In Progress',
      changeReason: 'Assignment accepted by DNCC.',
      action: 'REPORT_ASSIGNMENT_ACCEPTED',
      req,
      beforeUpdate: async (client) => {
        const assignmentResult = await client.query(`
          SELECT id
          FROM assignments
          WHERE report_id = $1
            AND to_authority_id = $2
            AND status = 'PENDING_ACCEPTANCE'
          ORDER BY assigned_at DESC, id DESC
          LIMIT 1
          FOR UPDATE;
        `, [reportId, authorityId]);

        if (assignmentResult.rowCount === 0) {
          throw workflowError(
            'No pending DNCC assignment exists for this report.',
            409,
            'PENDING_ASSIGNMENT_NOT_FOUND'
          );
        }

        await client.query(`
          UPDATE assignments
          SET status = 'ACCEPTED',
              responded_at = NOW()
          WHERE id = $1;
        `, [assignmentResult.rows[0].id]);

        return { assignmentId: assignmentResult.rows[0].id };
      },
      notification: {
        title: 'Report accepted by DNCC',
        message: trackingCode =>
          `DNCC has accepted your report ${trackingCode} and work is in progress.`
      }
    });
  }

  static async markDnccReportInProgress({
    reportId,
    userId,
    authorityId,
    req
  }) {
    return this.transitionAssignedReport({
      reportId,
      userId,
      authorityId,
      allowedStatuses: ['Submitted'],
      newStatus: 'In Progress',
      changeReason: 'Work marked In Progress by DNCC.',
      action: 'REPORT_MARKED_IN_PROGRESS',
      req,
      beforeUpdate: async (client) => {
        const pendingAssignmentResult = await client.query(`
          SELECT id
          FROM assignments
          WHERE report_id = $1
            AND to_authority_id = $2
            AND status = 'PENDING_ACCEPTANCE'
          LIMIT 1
          FOR UPDATE;
        `, [reportId, authorityId]);

        if (pendingAssignmentResult.rowCount > 0) {
          throw workflowError(
            'Accept the pending DNCC assignment before marking work In Progress.',
            409,
            'PENDING_ASSIGNMENT_REQUIRES_ACCEPTANCE'
          );
        }
        return {};
      },
      notification: {
        title: 'Work started on your report',
        message: trackingCode =>
          `DNCC has started work on your report ${trackingCode}.`
      }
    });
  }

  static async resolveDnccReport({
    reportId,
    userId,
    authorityId,
    resolutionNote,
    req
  }) {
    return this.transitionAssignedReport({
      reportId,
      userId,
      authorityId,
      allowedStatuses: ['In Progress'],
      newStatus: 'Resolved',
      changeReason: resolutionNote,
      action: 'REPORT_RESOLVED',
      details: { resolutionNote },
      req,
      beforeUpdate: async (client) => {
        await client.query(`
          INSERT INTO comments (
            report_id,
            user_id,
            content,
            is_official_response,
            is_internal_note
          )
          VALUES ($1, $2, $3, TRUE, FALSE);
        `, [reportId, userId, resolutionNote]);
        return {};
      },
      notification: {
        title: 'Report resolved',
        message: trackingCode =>
          `Your report ${trackingCode} has been resolved by DNCC.`
      }
    });
  }

  /**
   * Retrieve reports belonging exclusively to the specified citizen.
   */
  static async getMyReports(userId) {
    const result = await db.query(`
      SELECT
        r.*,
        c.name AS category_name,
        c.code AS category_code,
        a.name AS authority_name
      FROM reports r
      LEFT JOIN categories c
        ON r.category_id = c.id
      LEFT JOIN authorities a
        ON r.assigned_authority_id = a.id
      WHERE r.user_id = $1
        AND r.deleted_at IS NULL
      ORDER BY r.created_at DESC;
    `, [userId]);

    return result.rows;
  }

  static async getCitizenReportMap(userId = null) {
    const result = await db.query(`
      SELECT
        r.id,
        r.tracking_code,
        r.title,
        r.latitude,
        r.longitude,
        r.status,
        r.category_id,
        c.name AS category_name,
        r.block,
        COALESCE(upv.upvote_count, 0)::int AS upvote_count,
        (
          $1::uuid IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM report_upvotes mine
            WHERE mine.report_id = r.id
              AND mine.user_id = $1::uuid
          )
        ) AS user_upvoted
      FROM reports r
      JOIN categories c
        ON c.id = r.category_id
      LEFT JOIN (
        SELECT report_id, COUNT(*) AS upvote_count
        FROM report_upvotes
        GROUP BY report_id
      ) upv ON upv.report_id = r.id
      WHERE r.deleted_at IS NULL
        AND COALESCE(r.is_archived, FALSE) = FALSE
        AND r.status <> 'Rejected'
        AND c.is_active = TRUE
      ORDER BY r.created_at DESC, r.id DESC;
    `, [userId]);

    return result.rows
      .map(report => ({
        ...report,
        latitude: Number(report.latitude),
        longitude: Number(report.longitude)
      }))
      .filter(report =>
        Number.isFinite(report.latitude) &&
        Number.isFinite(report.longitude) &&
        report.latitude >= -90 &&
        report.latitude <= 90 &&
        report.longitude >= -180 &&
        report.longitude <= 180
      );
  }

  static async toggleReportUpvote({ reportId, userId }) {
    return db.transaction(async client => {
      const reportResult = await client.query(`
        SELECT id, status
        FROM reports
        WHERE id = $1
          AND deleted_at IS NULL
        FOR UPDATE;
      `, [reportId]);

      if (reportResult.rowCount === 0) {
        throw workflowError('Report not found.', 404, 'REPORT_NOT_FOUND');
      }
      if (reportResult.rows[0].status === 'Rejected') {
        throw workflowError(
          'Rejected reports cannot be upvoted.',
          409,
          'REPORT_NOT_UPVOTABLE'
        );
      }

      const existingUpvote = await client.query(`
        SELECT 1
        FROM report_upvotes
        WHERE report_id = $1 AND user_id = $2;
      `, [reportId, userId]);

      const upvoted = existingUpvote.rowCount === 0;
      if (upvoted) {
        await client.query(`
          INSERT INTO report_upvotes (report_id, user_id)
          VALUES ($1, $2);
        `, [reportId, userId]);
      } else {
        await client.query(`
          DELETE FROM report_upvotes
          WHERE report_id = $1 AND user_id = $2;
        `, [reportId, userId]);
      }

      const countResult = await client.query(`
        SELECT COUNT(*)::int AS upvote_count
        FROM report_upvotes
        WHERE report_id = $1;
      `, [reportId]);

      return {
        report_id: reportId,
        upvoted,
        upvote_count: countResult.rows[0].upvote_count
      };
    });
  }

  static async getAuthorityReportMap() {
    const result = await db.query(`
      SELECT
        r.id,
        r.tracking_code,
        r.title,
        r.description,
        r.latitude,
        r.longitude,
        r.status,
        r.priority,
        r.block,
        r.created_at,
        r.category_id,
        c.name AS category_name,
        c.code AS category_code,
        a.code AS assigned_authority_code,
        a.name AS assigned_authority_name
      FROM reports r
      LEFT JOIN categories c
        ON c.id = r.category_id
      LEFT JOIN authorities a
        ON a.id = r.assigned_authority_id
      WHERE r.deleted_at IS NULL
        AND COALESCE(r.is_archived, FALSE) = FALSE
      ORDER BY r.created_at DESC, r.id DESC;
    `);

    return result.rows
      .map(report => ({
        ...report,
        latitude: Number(report.latitude),
        longitude: Number(report.longitude)
      }))
      .filter(report =>
        Number.isFinite(report.latitude) &&
        Number.isFinite(report.longitude) &&
        report.latitude >= -90 &&
        report.latitude <= 90 &&
        report.longitude >= -180 &&
        report.longitude <= 180
      );
  }

  static async getAuthorityReportMap() {
    const result = await db.query(`
      SELECT
        r.id,
        r.tracking_code,
        r.title,
        r.description,
        r.latitude,
        r.longitude,
        r.status,
        r.priority,
        r.block,
        r.created_at,
        r.category_id,
        c.name AS category_name,
        c.code AS category_code,
        a.code AS assigned_authority_code,
        a.name AS assigned_authority_name
      FROM reports r
      LEFT JOIN categories c
        ON c.id = r.category_id
      LEFT JOIN authorities a
        ON a.id = r.assigned_authority_id
      WHERE r.deleted_at IS NULL
        AND COALESCE(r.is_archived, FALSE) = FALSE
      ORDER BY r.created_at DESC, r.id DESC;
    `);

    return result.rows
      .map(report => ({
        ...report,
        latitude: Number(report.latitude),
        longitude: Number(report.longitude)
      }))
      .filter(report =>
        Number.isFinite(report.latitude) &&
        Number.isFinite(report.longitude) &&
        report.latitude >= -90 &&
        report.latitude <= 90 &&
        report.longitude >= -180 &&
        report.longitude <= 180
      );
  }

  static async addReportImage({
    userId,
    reportId,
    accessToken,
    contentType,
    imageBuffer
  }) {
    const imageType = getValidatedImageType(contentType, imageBuffer);

    if (!config.supabase.url || !config.supabase.publishableKey) {
      throw workflowError(
        'Private image storage is not configured.',
        503,
        'IMAGE_STORAGE_UNAVAILABLE'
      );
    }

    if (typeof accessToken !== 'string' || !accessToken) {
      throw workflowError(
        'A valid session is required to upload report images.',
        401,
        'UNAUTHORIZED'
      );
    }

    return db.transaction(async client => {
      const reportResult = await client.query(`
        SELECT id, user_id
        FROM reports
        WHERE id = $1
          AND deleted_at IS NULL;
      `, [reportId]);

      if (
        reportResult.rowCount === 0 ||
        reportResult.rows[0].user_id !== userId
      ) {
        throw workflowError(
          'Report not found.',
          404,
          'REPORT_NOT_FOUND'
        );
      }

      const countResult = await client.query(`
        SELECT COUNT(*) AS image_count
        FROM report_images
        WHERE report_id = $1;
      `, [reportId]);
      if (Number(countResult.rows[0]?.image_count || 0) >= MAX_REPORT_IMAGES) {
        throw workflowError(
          `A report can have no more than ${MAX_REPORT_IMAGES} images.`,
          409,
          'REPORT_IMAGE_LIMIT_REACHED'
        );
      }

      const storagePath =
        `${userId}/${reportId}/${crypto.randomUUID()}.${imageType.extension}`;
      const imageResult = await client.query(`
        INSERT INTO report_images (
          report_id,
          image_url,
          storage_path,
          caption
        )
        VALUES ($1, $2, $2, NULL)
        RETURNING id, storage_path, caption, created_at;
      `, [reportId, storagePath]);

      const storageObjectUrl =
        `${config.supabase.url}/storage/v1/object/report-images/` +
        storagePath.split('/').map(encodeURIComponent).join('/');

      let storageResponse;
      try {
        storageResponse = await fetch(storageObjectUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            apikey: config.supabase.publishableKey,
            'Content-Type': contentType,
            'x-upsert': 'false'
          },
          body: imageBuffer,
          signal: AbortSignal.timeout(15000)
        });
      } catch (cause) {
        const error = workflowError(
          'Private image storage is temporarily unavailable.',
          503,
          'IMAGE_STORAGE_UNAVAILABLE'
        );
        error.cause = cause;
        throw error;
      }

      if (!storageResponse.ok) {
        throw workflowError(
          'The report image could not be stored securely.',
          502,
          'REPORT_IMAGE_STORAGE_FAILED'
        );
      }

      return imageResult.rows[0];
    });
  }

  static async getReportImages(userContext, reportId) {
    const role = userContext && userContext.role;
    const userId = userContext && userContext.id;
    const allowedRoles = ['CITIZEN', 'BWA_ADMIN', 'DNCC_OFFICER'];

    if (!userId || !allowedRoles.includes(role)) {
      throw workflowError(
        'You do not have permission to view report images.',
        403,
        'FORBIDDEN_ROLE'
      );
    }

    const reportResult = await db.query(`
      SELECT id, user_id, assigned_authority_id
      FROM reports
      WHERE id = $1
        AND deleted_at IS NULL;
    `, [reportId]);

    if (reportResult.rowCount === 0) {
      throw workflowError(
        'Report not found.',
        404,
        'REPORT_NOT_FOUND'
      );
    }

    const report = reportResult.rows[0];
    const canView =
      role === 'CITIZEN'
        ? report.user_id === userId
        : role === 'BWA_ADMIN'
          ? userContext.authorityCode === 'BWA' &&
            report.assigned_authority_id === userContext.authorityId
          : userContext.authorityCode === 'DNCC' &&
            report.assigned_authority_id === userContext.authorityId;

    if (!canView) {
      throw workflowError(
        'Report not found.',
        404,
        'REPORT_NOT_FOUND'
      );
    }

    const imageResult = await db.query(`
      SELECT id, storage_path, caption, created_at
      FROM report_images
      WHERE report_id = $1
      ORDER BY created_at ASC, id ASC;
    `, [reportId]);

    return imageResult.rows;
  }

  static async getMyReportHistory(userId, reportId) {
    // Rejection reasons are notified to citizens; resolution notes are official responses.
    // Other change_reason values can contain internal escalation details.
    const result = await db.query(`
      SELECT
        h.id AS history_id,
        h.previous_status,
        h.new_status,
        h.created_at,
        CASE
          WHEN h.new_status IN ('Rejected', 'Resolved')
            THEN h.change_reason
          ELSE NULL
        END AS reason
      FROM reports r
      LEFT JOIN report_status_history h
        ON h.report_id = r.id
      WHERE r.id = $1
        AND r.user_id = $2
        AND r.deleted_at IS NULL
      ORDER BY h.created_at ASC NULLS LAST, h.id ASC NULLS LAST;
    `, [reportId, userId]);

    if (result.rowCount === 0) {
      throw workflowError(
        'Report not found.',
        404,
        'REPORT_NOT_FOUND'
      );
    }

    return result.rows
      .filter(entry => entry.history_id !== null)
      .map(entry => {
        const citizenEntry = {
          previous_status: entry.previous_status,
          new_status: entry.new_status,
          created_at: entry.created_at
        };

        if (typeof entry.reason === 'string' && entry.reason.trim()) {
          citizenEntry.reason = entry.reason;
        }

        return citizenEntry;
      });
  }

  static async getAssignmentHistory(userContext, reportId) {
    const role = userContext && userContext.role;
    const userId = userContext && userContext.id;

    if (
      !userId ||
      ![
        'CITIZEN',
        'BWA_ADMIN',
        'DNCC_OFFICER',
        'PLATFORM_ADMIN'
      ].includes(role)
    ) {
      throw workflowError(
        'You do not have permission to view assignment history.',
        403,
        'FORBIDDEN_ROLE'
      );
    }

    let reportResult;
    try {
      reportResult = await db.query(`
        SELECT
          r.id,
          r.user_id,
          r.assigned_authority_id,
          r.initial_assignment_recorded,
          current_authority.code AS current_authority_code
        FROM reports r
        LEFT JOIN authorities current_authority
          ON current_authority.id = r.assigned_authority_id
        WHERE r.id = $1
          AND r.deleted_at IS NULL;
      `, [reportId]);
    } catch (err) {
      const error = workflowError(
        'Assignment history is temporarily unavailable.',
        503,
        'ASSIGNMENT_HISTORY_UNAVAILABLE'
      );
      error.cause = err;
      throw error;
    }

    if (reportResult.rowCount === 0) {
      throw workflowError(
        'Report not found.',
        404,
        'REPORT_NOT_FOUND'
      );
    }

    const report = reportResult.rows[0];
    let canViewReport = false;

    if (role === 'CITIZEN') {
      canViewReport = report.user_id === userId;
    } else if (role === 'BWA_ADMIN') {
      if (
        userContext.authorityCode !== 'BWA' ||
        !userContext.authorityId
      ) {
        throw workflowError(
          'You do not have permission to view assignment history.',
          403,
          'FORBIDDEN_AUTHORITY'
        );
      }

      canViewReport =
        report.assigned_authority_id === userContext.authorityId &&
        report.current_authority_code === 'BWA';
    } else if (role === 'DNCC_OFFICER') {
      if (
        userContext.authorityCode !== 'DNCC' ||
        !userContext.authorityId
      ) {
        throw workflowError(
          'You do not have permission to view assignment history.',
          403,
          'FORBIDDEN_AUTHORITY'
        );
      }

      canViewReport =
        report.assigned_authority_id === userContext.authorityId &&
        report.current_authority_code === 'DNCC';
    } else {
      canViewReport = role === 'PLATFORM_ADMIN';
    }

    if (!canViewReport) {
      throw workflowError(
        'Report not found.',
        404,
        'REPORT_NOT_FOUND'
      );
    }

    let assignmentResult;
    try {
      assignmentResult = await db.query(`
        SELECT
          assignment.id,
          assignment.from_authority_id,
          from_authority.name AS from_authority_name,
          from_authority.code AS from_authority_code,
          assignment.to_authority_id,
          to_authority.name AS to_authority_name,
          to_authority.code AS to_authority_code,
          assignment.assigned_by_user_id,
          actor.full_name AS actor_name,
          actor_role.name AS actor_role,
          actor_authority.code AS actor_authority_code,
          assignment.status,
          assignment.reason,
          assignment.assignment_notes,
          assignment.assigned_at,
          assignment.responded_at,
          assignment.superseded_at
        FROM assignments assignment
        LEFT JOIN authorities from_authority
          ON from_authority.id = assignment.from_authority_id
        LEFT JOIN authorities to_authority
          ON to_authority.id = assignment.to_authority_id
        LEFT JOIN users actor
          ON actor.id = assignment.assigned_by_user_id
        LEFT JOIN user_roles actor_user_role
          ON actor_user_role.user_id = actor.id
        LEFT JOIN roles actor_role
          ON actor_role.id = actor_user_role.role_id
        LEFT JOIN authorities actor_authority
          ON actor_authority.id = actor_user_role.authority_id
        WHERE assignment.report_id = $1
        ORDER BY assignment.assigned_at ASC, assignment.id ASC;
      `, [reportId]);
    } catch (err) {
      const error = workflowError(
        'Assignment history is temporarily unavailable.',
        503,
        'ASSIGNMENT_HISTORY_UNAVAILABLE'
      );
      error.cause = err;
      throw error;
    }

    const assignments = assignmentResult.rows;
    const rootAssignments = assignments.filter(
      assignment => assignment.from_authority_id === null
    );
    const historyGaps = [];

    if (report.initial_assignment_recorded !== true) {
      historyGaps.push(
        rootAssignments.length === 0
          ? 'INITIAL_ASSIGNMENT_NOT_RECORDED'
          : 'INITIAL_ASSIGNMENT_PROVENANCE_UNCONFIRMED'
      );
    } else if (rootAssignments.length === 0) {
      historyGaps.push('INITIAL_ASSIGNMENT_MISSING');
    } else if (rootAssignments.length > 1) {
      historyGaps.push('MULTIPLE_INITIAL_ASSIGNMENTS');
    } else if (
      assignments.length > 0 &&
      assignments[0].id !== rootAssignments[0].id
    ) {
      historyGaps.push('INITIAL_ASSIGNMENT_NOT_FIRST');
    }

    for (let index = 1; index < assignments.length; index++) {
      if (
        assignments[index].from_authority_id !==
        assignments[index - 1].to_authority_id
      ) {
        historyGaps.push('ASSIGNMENT_CHAIN_GAP');
        break;
      }
    }

    const isCitizen = role === 'CITIZEN';
    const canViewAssignmentNotes =
      role === 'BWA_ADMIN' || role === 'DNCC_OFFICER';
    const history = assignments.map(assignment => {
      let actor = null;
      if (
        assignment.assigned_by_user_id !== null &&
        assignment.assigned_by_user_id !== undefined
      ) {
        actor = isCitizen
          ? { display_name: 'Authority staff' }
          : {
              id: assignment.assigned_by_user_id,
              name: assignment.actor_name || null,
              role: assignment.actor_role || null,
              authority_code: assignment.actor_authority_code || null
            };
      }

      return {
        id: assignment.id,
        from_authority: assignment.from_authority_id === null
          ? null
          : {
              name: assignment.from_authority_name || null,
              code: assignment.from_authority_code || null
            },
        to_authority: {
          name: assignment.to_authority_name || null,
          code: assignment.to_authority_code || null
        },
        status: assignment.status,
        actor,
        reason: isCitizen ? null : assignment.reason || null,
        assignment_notes: !canViewAssignmentNotes
          ? null
          : assignment.assignment_notes || null,
        assigned_at: assignment.assigned_at,
        responded_at: assignment.responded_at || null,
        superseded_at: assignment.superseded_at || null
      };
    });

    return {
      history,
      historyComplete: historyGaps.length === 0,
      historyGaps
    };
  }
}

module.exports = ReportService;
