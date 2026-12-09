
const ReportService = require('../services/report.service');

const VALID_BASHUNDHARA_BLOCKS = [
  'Block A', 'Block B', 'Block C', 'Block D', 'Block E',
  'Block F', 'Block G', 'Block H', 'Block I', 'Block J',
  'Block K', 'Block L', 'Block M'
];

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MINIMUM_REASON_LENGTH = 10;
const MAXIMUM_REASON_LENGTH = 2000;

function sendValidationError(res, code, message) {
  return res.status(400).json({
    success: false,
    error: { code, message }
  });
}

function getValidatedReportId(req, res) {
  const reportId = req.params.reportId;
  if (typeof reportId !== 'string' || !UUID_PATTERN.test(reportId)) {
    sendValidationError(
      res,
      'INVALID_REPORT_ID',
      'Please provide a valid report ID.'
    );
    return null;
  }
  return reportId;
}

function getRequiredReason(req, res, field, label) {
  const value = req.body && req.body[field];
  if (
    typeof value !== 'string' ||
    value.trim().length < MINIMUM_REASON_LENGTH ||
    value.trim().length > MAXIMUM_REASON_LENGTH
  ) {
    sendValidationError(
      res,
      `INVALID_${field.toUpperCase()}`,
      `${label} must contain at least ${MINIMUM_REASON_LENGTH} characters and must not exceed ${MAXIMUM_REASON_LENGTH} characters.`
    );
    return null;
  }
  return value.trim();
}

function sendWorkflowSuccess(res, message, report) {
  return res.status(200).json({
    success: true,
    message,
    data: {
      report: {
        id: report.id,
        tracking_code: report.tracking_code,
        status: report.status
      }
    }
  });
}

class ReportController {
  /**
   * GET /api/reports/categories
   * Retrieve all active report categories.
   */
  static async getCategories(req, res, next) {
    try {
      const categories = await ReportService.getActiveCategories();

      return res.status(200).json({
        success: true,
        data: { categories }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/reports/map
   * Retrieve privacy-limited, non-archived reports for the citizen map.
   */
  static async getCitizenReportMap(req, res, next) {
    try {
      const reports = await ReportService.getCitizenReportMap(req.user.id);
      return res.status(200).json({
        success: true,
        data: { reports, count: reports.length }
      });
    } catch (err) {
      next(err);
    }
  }

  static async getAuthorityReportMap(req, res, next) {
    try {
      const reports = await ReportService.getAuthorityReportMap();
      return res.status(200).json({
        success: true,
        data: { reports, count: reports.length }
      });
    } catch (err) {
      next(err);
    }
  }


  /**
   * POST /api/reports
   * Submit a community report.
   */
  static async createReport(req, res, next) {
    try {
      // A synchronized database profile is required.
      if (req.user.isSynced !== true) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'PROFILE_SYNC_REQUIRED',
            message:
              'Please synchronize your citizen profile before submitting a report.'
          }
        });
      }

      const {
        category_id,
        title,
        description,
        latitude,
        longitude,
        location_description,
        block
      } = req.body || {};

      // Validate the required category.
      if (
        typeof category_id !== 'string' ||
        !category_id.trim()
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'CATEGORY_REQUIRED',
            message: 'Please select a report category.'
          }
        });
      }

      // Validate category UUID format before querying PostgreSQL.
      if (!UUID_PATTERN.test(category_id.trim())) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_REPORT_CATEGORY',
            message: 'Please select a valid report category.'
          }
        });
      }

      // Validate the report title.
      if (
        typeof title !== 'string' ||
        !title.trim() ||
        title.trim().length > 200
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_REPORT_TITLE',
            message:
              'A report title is required and must not exceed 200 characters.'
          }
        });
      }

      // Validate the report description.
      if (
        typeof description !== 'string' ||
        !description.trim()
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_REPORT_DESCRIPTION',
            message:
              'Please provide a description of the community issue.'
          }
        });
      }

      // Ensure both coordinates are supplied.
      if (
        latitude === undefined ||
        latitude === null ||
        latitude === '' ||
        longitude === undefined ||
        longitude === null ||
        longitude === ''
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'COORDINATES_REQUIRED',
            message:
              'Please provide the location coordinates of the issue.'
          }
        });
      }

      // Reject whitespace-only coordinate strings.
      if (
        (typeof latitude === 'string' && !latitude.trim()) ||
        (typeof longitude === 'string' && !longitude.trim())
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_COORDINATES',
            message:
              'The supplied latitude or longitude is invalid.'
          }
        });
      }

      const parsedLatitude = Number(latitude);
      const parsedLongitude = Number(longitude);

      // Validate numeric coordinates and geographic ranges.
      if (
        !Number.isFinite(parsedLatitude) ||
        !Number.isFinite(parsedLongitude) ||
        parsedLatitude < -90 ||
        parsedLatitude > 90 ||
        parsedLongitude < -180 ||
        parsedLongitude > 180
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_COORDINATES',
            message:
              'The supplied latitude or longitude is invalid.'
          }
        });
      }

      // Validate the Bashundhara residential block.
      if (!VALID_BASHUNDHARA_BLOCKS.includes(block)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_REPORT_BLOCK',
            message:
              'Please select a valid Bashundhara residential block (A-M).'
          }
        });
      }

      // Validate the optional location description.
      if (
        location_description !== undefined &&
        location_description !== null &&
        typeof location_description !== 'string'
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_LOCATION_DESCRIPTION',
            message:
              'The location description must be text.'
          }
        });
      }

      // Create the report using the verified authenticated identity.
      // Never accept the report owner from the request body.
      const report = await ReportService.createReport({
        userId: req.user.id,
        reportData: {
          category_id: category_id.trim(),
          title: title.trim(),
          description: description.trim(),
          latitude: parsedLatitude,
          longitude: parsedLongitude,
          location_description:
            typeof location_description === 'string' &&
            location_description.trim()
              ? location_description.trim()
              : null,
          block
        },
        req
      });

      return res.status(201).json({
        success: true,
        message: 'Community report submitted successfully.',
        data: { report }
      });
    } catch (err) {
      next(err);
    }
  }

  static async toggleUpvote(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;

    try {
      const result = await ReportService.toggleReportUpvote({
        reportId,
        userId: req.user.id
      });
      return res.status(200).json({
        success: true,
        message: result.upvoted ? 'Report upvoted.' : 'Upvote removed.',
        data: { upvote: result }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/reports/my
   * Retrieve only reports belonging to the authenticated citizen.
   */
  static async getMyReports(req, res, next) {
    try {
      if (req.user.isSynced !== true) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'PROFILE_SYNC_REQUIRED',
            message:
              'Please synchronize your citizen profile to view your reports.'
          }
        });
      }

      // Ownership is determined exclusively by the verified identity.
      const reports = await ReportService.getMyReports(req.user.id);

      return res.status(200).json({
        success: true,
        data: {
          reports,
          count: reports.length
        }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/reports/:reportId/images
   * Retrieve private image object paths for an authorized report viewer.
   */
  static async getReportImages(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;

    try {
      if (
        req.user.role === 'CITIZEN' &&
        req.user.isSynced !== true
      ) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'PROFILE_SYNC_REQUIRED',
            message:
              'Please synchronize your citizen profile to view report images.'
          }
        });
      }

      const images = await ReportService.getReportImages(
        req.user,
        reportId
      );

      return res.status(200).json({
        success: true,
        data: { images, count: images.length }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/reports/:reportId/images
   * Upload a validated image to private Supabase Storage for an owned report.
   */
  static async uploadReportImage(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;

    if (req.user.isSynced !== true) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'PROFILE_SYNC_REQUIRED',
          message:
            'Please synchronize your citizen profile before uploading report images.'
        }
      });
    }

    if (!Buffer.isBuffer(req.body)) {
      return sendValidationError(
        res,
        'INVALID_REPORT_IMAGE',
        'Upload a JPEG, PNG, or WebP image file.'
      );
    }

    try {
      const contentType = String(req.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const image = await ReportService.addReportImage({
        userId: req.user.id,
        reportId,
        accessToken: req.accessToken,
        contentType,
        imageBuffer: req.body
      });

      return res.status(201).json({
        success: true,
        message: 'Report image uploaded securely.',
        data: { image }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/reports/my/:reportId/history
   * Retrieve the status history of a report owned by the authenticated citizen.
   */
  static async getMyReportHistory(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;

    try {
      if (req.user.isSynced !== true) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'PROFILE_SYNC_REQUIRED',
            message:
              'Please synchronize your citizen profile to view report history.'
          }
        });
      }

      const history = await ReportService.getMyReportHistory(
        req.user.id,
        reportId
      );

      return res.status(200).json({
        success: true,
        data: {
          history,
          count: history.length
        }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/reports/:reportId/assignment-history
   * Retrieve the authorized assignment timeline for a report.
   */
  static async getAssignmentHistory(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;

    try {
      if (
        req.user.role === 'CITIZEN' &&
        req.user.isSynced !== true
      ) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'PROFILE_SYNC_REQUIRED',
            message:
              'Please synchronize your citizen profile to view assignment history.'
          }
        });
      }

      const result = await ReportService.getAssignmentHistory(
        req.user,
        reportId
      );

      return res.status(200).json({
        success: true,
        data: {
          history: result.history,
          count: result.history.length,
          history_complete: result.historyComplete,
          history_gaps: result.historyGaps
        }
      });
    } catch (err) {
      next(err);
    }
  }

  static async getBwaQueue(req, res, next) {
    try {
      const reports = await ReportService.getBwaQueue(req.user.authorityId);
      return res.status(200).json({
        success: true,
        data: { reports, count: reports.length }
      });
    } catch (err) {
      next(err);
    }
  }

  static async verifyBwaReport(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;

    try {
      const report = await ReportService.verifyBwaReport({
        reportId,
        userId: req.user.id,
        authorityId: req.user.authorityId,
        req
      });
      return sendWorkflowSuccess(
        res,
        'Report verified successfully.',
        report
      );
    } catch (err) {
      next(err);
    }
  }

  static async rejectBwaReport(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;
    const reason = getRequiredReason(
      req,
      res,
      'rejection_reason',
      'Rejection reason'
    );
    if (!reason) return;

    try {
      const report = await ReportService.rejectBwaReport({
        reportId,
        userId: req.user.id,
        authorityId: req.user.authorityId,
        reason,
        req
      });
      return sendWorkflowSuccess(
        res,
        'Report rejected successfully.',
        report
      );
    } catch (err) {
      next(err);
    }
  }

  static async escalateBwaReport(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;
    const reason = getRequiredReason(req, res, 'reason', 'Escalation reason');
    if (!reason) return;

    const notesValue = req.body && req.body.assignment_notes;
    if (
      notesValue !== undefined &&
      (
        typeof notesValue !== 'string' ||
        notesValue.trim().length > MAXIMUM_REASON_LENGTH
      )
    ) {
      return sendValidationError(
        res,
        'INVALID_ASSIGNMENT_NOTES',
        `Assignment notes must be text and must not exceed ${MAXIMUM_REASON_LENGTH} characters.`
      );
    }

    try {
      const report = await ReportService.escalateBwaReport({
        reportId,
        userId: req.user.id,
        authorityId: req.user.authorityId,
        reason,
        assignmentNotes:
          typeof notesValue === 'string' && notesValue.trim()
            ? notesValue.trim()
            : null,
        req
      });
      return sendWorkflowSuccess(
        res,
        'Report escalated to DNCC successfully.',
        report
      );
    } catch (err) {
      next(err);
    }
  }

  static async resolveBwaReport(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;
    const resolutionNote = getRequiredReason(
      req,
      res,
      'resolution_note',
      'Resolution note'
    );
    if (!resolutionNote) return;

    try {
      const report = await ReportService.resolveBwaReport({
        reportId,
        userId: req.user.id,
        authorityId: req.user.authorityId,
        resolutionNote,
        req
      });
      return sendWorkflowSuccess(
        res,
        'Report resolved by BWA successfully.',
        report
      );
    } catch (err) {
      next(err);
    }
  }

  static async getDnccQueue(req, res, next) {
    try {
      const reports = await ReportService.getDnccQueue(req.user.authorityId);
      return res.status(200).json({
        success: true,
        data: { reports, count: reports.length }
      });
    } catch (err) {
      next(err);
    }
  }

  static async acceptDnccAssignment(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;

    try {
      const report = await ReportService.acceptDnccAssignment({
        reportId,
        userId: req.user.id,
        authorityId: req.user.authorityId,
        req
      });
      return sendWorkflowSuccess(
        res,
        'DNCC assignment accepted successfully.',
        report
      );
    } catch (err) {
      next(err);
    }
  }

  static async markDnccReportInProgress(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;

    try {
      const report = await ReportService.markDnccReportInProgress({
        reportId,
        userId: req.user.id,
        authorityId: req.user.authorityId,
        req
      });
      return sendWorkflowSuccess(
        res,
        'Report marked In Progress.',
        report
      );
    } catch (err) {
      next(err);
    }
  }

  static async resolveDnccReport(req, res, next) {
    const reportId = getValidatedReportId(req, res);
    if (!reportId) return;
    const resolutionNote = getRequiredReason(
      req,
      res,
      'resolution_note',
      'Resolution note'
    );
    if (!resolutionNote) return;

    try {
      const report = await ReportService.resolveDnccReport({
        reportId,
        userId: req.user.id,
        authorityId: req.user.authorityId,
        resolutionNote,
        req
      });
      return sendWorkflowSuccess(
        res,
        'Report resolved successfully.',
        report
      );
    } catch (err) {
      next(err);
    }
  }
}

module.exports = ReportController;
