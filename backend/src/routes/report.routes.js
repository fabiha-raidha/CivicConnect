
const express = require('express');
const router = express.Router();

const ReportController = require('../controllers/report.controller');
const {
  authenticate,
  requireAuth,
  requireRole,
  requireAuthority
} = require('../middleware/auth');

// Authentication is shared; role and authority checks are endpoint-specific.
router.use(authenticate, requireAuth);

router.get(
  '/map',
  requireRole(['CITIZEN']),
  ReportController.getCitizenReportMap
);

// List active report categories.
router.get(
  '/categories',
  requireRole(['CITIZEN']),
  ReportController.getCategories
);

// Submit a new community report.
router.post(
  '/',
  requireRole(['CITIZEN']),
  ReportController.createReport
);

// Retrieve only the authenticated citizen's own reports.
router.get(
  '/my',
  requireRole(['CITIZEN']),
  ReportController.getMyReports
);
router.get(
  '/my/:reportId/history',
  requireRole(['CITIZEN']),
  ReportController.getMyReportHistory
);
router.get(
  '/:reportId/images',
  requireRole(['CITIZEN', 'BWA_ADMIN', 'DNCC_OFFICER']),
  ReportController.getReportImages
);
router.post(
  '/:reportId/images',
  requireRole(['CITIZEN']),
  express.raw({
    type: ['image/jpeg', 'image/png', 'image/webp'],
    limit: '5mb'
  }),
  ReportController.uploadReportImage
);
router.get(
  '/:reportId/assignment-history',
  requireRole([
    'CITIZEN',
    'BWA_ADMIN',
    'DNCC_OFFICER',
    'PLATFORM_ADMIN'
  ]),
  ReportController.getAssignmentHistory
);

// BWA moderation and escalation.
router.get(
  '/bwa/queue',
  requireAuthority('BWA'),
  ReportController.getBwaQueue
);
router.patch(
  '/bwa/:reportId/verify',
  requireAuthority('BWA'),
  ReportController.verifyBwaReport
);
router.patch(
  '/bwa/:reportId/reject',
  requireAuthority('BWA'),
  ReportController.rejectBwaReport
);
router.post(
  '/bwa/:reportId/escalate',
  requireAuthority('BWA'),
  ReportController.escalateBwaReport
);

// DNCC assignment acceptance and resolution.
router.get(
  '/dncc/queue',
  requireAuthority('DNCC'),
  ReportController.getDnccQueue
);
router.patch(
  '/dncc/:reportId/accept',
  requireAuthority('DNCC'),
  ReportController.acceptDnccAssignment
);
router.patch(
  '/dncc/:reportId/progress',
  requireAuthority('DNCC'),
  ReportController.markDnccReportInProgress
);
router.patch(
  '/dncc/:reportId/resolve',
  requireAuthority('DNCC'),
  ReportController.resolveDnccReport
);

module.exports = router;
