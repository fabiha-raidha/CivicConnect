const express = require('express');
const router = express.Router();
const config = require('../config/env');
const AuthController = require('../controllers/auth.controller');
const { authenticate, requireAuth, requireRole, requireAuthority } = require('../middleware/auth');

/**
 * Public & Authenticated Auth Routes
 */

// 1. Sync User Profile after Supabase Auth registration / sign-in
router.post('/sync', authenticate, requireAuth, AuthController.syncProfile);

// 2. Fetch authenticated user profile
router.get('/me', authenticate, requireAuth, AuthController.getProfile);

// 3. Update profile information (phone, block, road info)
router.patch('/profile', authenticate, requireAuth, AuthController.updateProfile);

/**
 * Role-Based Access Control (RBAC) Verification Endpoints
 * (Used for automated tests and permission verification)
 */

if (!config.isProduction) {
  // Citizen Only
  router.get('/test/citizen-only', authenticate, requireAuth, requireRole(['CITIZEN']), (req, res) => {
    res.status(200).json({
      success: true,
      message: 'Authorized for Citizen',
      user: { id: req.user.id, role: req.user.role }
    });
  });

  // BWA Moderator Only (Strict Authority Separation)
  router.get('/test/bwa-only', authenticate, requireAuth, requireRole(['BWA_ADMIN']), requireAuthority('BWA'), (req, res) => {
    res.status(200).json({
      success: true,
      message: 'Authorized for Bashundhara Welfare Association (BWA)',
      user: { id: req.user.id, role: req.user.role, authority: req.user.authorityCode }
    });
  });

  // DNCC Officer Only (Strict Authority Separation)
  router.get('/test/dncc-only', authenticate, requireAuth, requireRole(['DNCC_OFFICER']), requireAuthority('DNCC'), (req, res) => {
    res.status(200).json({
      success: true,
      message: 'Authorized for City Corporation (DNCC)',
      user: { id: req.user.id, role: req.user.role, authority: req.user.authorityCode }
    });
  });

  // DNCC Complaint Resolution Test (Verifies DNCC cannot touch unassigned or BWA-only complaints)
  router.patch('/test/complaints/:id/dncc-resolve', authenticate, requireAuth, requireRole(['DNCC_OFFICER']), requireAuthority('DNCC'), async (req, res, next) => {
    try {
      const reportId = req.params.id;
      const dbRes = await require('../config/db').query('SELECT * FROM reports WHERE id = $1', [reportId]);
      if (dbRes.rowCount === 0) {
        return res.status(404).json({ success: false, error: { code: 'REPORT_NOT_FOUND', message: 'Report not found' } });
      }
      const report = dbRes.rows[0];
      const dnccAuthorityId = req.user.authorityId;
      if (report.assigned_authority_id !== dnccAuthorityId) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN_UNASSIGNED_COMPLAINT',
            message: 'Access Denied: This complaint has not been officially assigned to the City Corporation (DNCC).'
          }
        });
      }
      res.status(200).json({ success: true, message: 'Complaint eligible for DNCC municipal resolution', reportId });
    } catch (err) {
      next(err);
    }
  });

  // Platform Admin Only
  router.get('/test/admin-only', authenticate, requireAuth, requireRole(['PLATFORM_ADMIN']), (req, res) => {
    res.status(200).json({
      success: true,
      message: 'Authorized for Platform Administrator',
      user: { id: req.user.id, role: req.user.role }
    });
  });
}

module.exports = router;
