const db = require('../config/db');
const AuditService = require('../services/auditService');

// Validated Bashundhara Residential Area Blocks (Block A through Block M)
const VALID_BASHUNDHARA_BLOCKS = [
  'Block A', 'Block B', 'Block C', 'Block D', 'Block E', 'Block F',
  'Block G', 'Block H', 'Block I', 'Block J', 'Block K', 'Block L', 'Block M'
];

/**
 * Authentication & Profile Controller
 * Implements Phase 2 profile synchronization, role verification, and audit logging.
 */
class AuthController {
  /**
   * Sync User Profile after Supabase Auth Registration/Login
   * @route POST /api/auth/sync
   */
  static async syncProfile(req, res, next) {
    try {
      const userId = req.user.id; // Cryptographically verified from JWT sub claim
      const email = req.user.email;
      const { full_name, phone_number, residential_block, house_road_info, role, authority, authority_id } = req.body;

      // SECURITY RULE: Reject or discard any attempt to self-assign administrative roles
      if (role && role !== 'CITIZEN') {
        await AuditService.logAction({
          userId,
          action: 'SECURITY_ALERT_ROLE_SELF_SELECTION_REJECTED',
          entityType: 'USERS',
          entityId: userId,
          details: { attemptedRole: role, email },
          req,
          required: true
        });
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN_ROLE_SELF_SELECTION',
            message: 'Administrative roles cannot be self-selected. All registrations default to Citizen.'
          }
        });
      }

      // Validate Bashundhara Block if supplied
      if (residential_block && !VALID_BASHUNDHARA_BLOCKS.includes(residential_block)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_RESIDENTIAL_BLOCK',
            message: `Invalid block. Must be one of: ${VALID_BASHUNDHARA_BLOCKS.join(', ')}`
          }
        });
      }

      const safeFullName = full_name ? String(full_name).trim().substring(0, 150) : (req.user.fullName || 'Resident');
      const safePhone = phone_number ? String(phone_number).trim().substring(0, 20) : null;
      const safeBlock = residential_block || null;
      const safeHouse = house_road_info ? String(house_road_info).trim() : null;

      // Parameterized upsert into users table
      const upsertUserQuery = `
        INSERT INTO users (id, email, full_name, phone_number, residential_block, house_road_info, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
        ON CONFLICT (id) DO UPDATE SET
          full_name = EXCLUDED.full_name,
          phone_number = COALESCE(EXCLUDED.phone_number, users.phone_number),
          residential_block = COALESCE(EXCLUDED.residential_block, users.residential_block),
          house_road_info = COALESCE(EXCLUDED.house_road_info, users.house_road_info),
          updated_at = NOW()
        RETURNING id, email, full_name, phone_number, residential_block, house_road_info, is_verified, created_at;
      `;

      const userRes = await db.query(upsertUserQuery, [
        userId,
        email,
        safeFullName,
        safePhone,
        safeBlock,
        safeHouse
      ]);

      const user = userRes.rows[0];

      // Record audit event
      await AuditService.logAction({
        userId,
        action: 'USER_PROFILE_SYNCED',
        entityType: 'USERS',
        entityId: userId,
        details: { residentialBlock: safeBlock },
        req,
        required: true
      });

      // Assign CITIZEN only when the user has no existing role.
      // Never add a default role to an already-authorised administrator.
      const assignRoleQuery = `
        INSERT INTO user_roles (user_id, role_id)
        SELECT $1, r.id
        FROM roles r
        WHERE r.name = 'CITIZEN'
          AND NOT EXISTS (
            SELECT 1
            FROM user_roles existing
            WHERE existing.user_id = $1
          )
        ON CONFLICT (user_id) DO NOTHING;
      `;

      await db.query(assignRoleQuery, [userId]);

      // Fetch fresh role and authority context
      const profileQuery = `
        SELECT 
          u.id, u.email, u.full_name, u.phone_number, u.residential_block, u.house_road_info,
          r.name as role,
          a.code as authority_code,
          a.name as authority_name
        FROM users u
        LEFT JOIN user_roles ur ON u.id = ur.user_id
        LEFT JOIN roles r ON ur.role_id = r.id
        LEFT JOIN authorities a ON ur.authority_id = a.id
        WHERE u.id = $1
      `;
      const profileRes = await db.query(profileQuery, [userId]);
      const profile = profileRes.rows[0] || user;

      return res.status(200).json({
        success: true,
        message: 'User profile synchronized successfully.',
        data: {
          user: {
            id: profile.id,
            email: profile.email,
            fullName: profile.full_name,
            phoneNumber: profile.phone_number,
            residentialBlock: profile.residential_block,
            houseRoadInfo: profile.house_road_info,
            role: profile.role || 'CITIZEN',
            authority: profile.authority_code ? {
              code: profile.authority_code,
              name: profile.authority_name
            } : null
          }
        }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Retrieve Current Authenticated User Profile
   * @route GET /api/auth/me
   */
  static async getProfile(req, res, next) {
    try {
      const userId = req.user.id;

      const profileQuery = `
        SELECT 
          u.id, u.email, u.full_name, u.phone_number, u.residential_block, u.house_road_info, u.is_verified,
          r.name as role,
          a.code as authority_code,
          a.name as authority_name
        FROM users u
        LEFT JOIN user_roles ur ON u.id = ur.user_id
        LEFT JOIN roles r ON ur.role_id = r.id
        LEFT JOIN authorities a ON ur.authority_id = a.id
        WHERE u.id = $1
      `;

      const result = await db.query(profileQuery, [userId]);

      if (result.rowCount === 0) {
        // If authenticated via Supabase but record not yet written to DB
        return res.status(200).json({
          success: true,
          data: {
            user: {
              id: req.user.id,
              email: req.user.email,
              fullName: req.user.fullName || 'Resident',
              role: 'CITIZEN',
              authority: null,
              residentialBlock: null,
              isSynced: false
            }
          }
        });
      }

      const row = result.rows[0];

      return res.status(200).json({
        success: true,
        data: {
          user: {
            id: row.id,
            email: row.email,
            fullName: row.full_name,
            phoneNumber: row.phone_number,
            residentialBlock: row.residential_block,
            houseRoadInfo: row.house_road_info,
            isVerified: row.is_verified,
            role: row.role || 'CITIZEN',
            authority: row.authority_code ? {
              code: row.authority_code,
              name: row.authority_name
            } : null,
            isSynced: true
          }
        }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Update Profile Details (Citizens only, non-privileged fields)
   * @route PATCH /api/auth/profile
   */
  static async updateProfile(req, res, next) {
    try {
      const userId = req.user.id;
      const { full_name, phone_number, residential_block, house_road_info } = req.body;

      if (residential_block && !VALID_BASHUNDHARA_BLOCKS.includes(residential_block)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_RESIDENTIAL_BLOCK',
            message: `Invalid block. Must be one of: ${VALID_BASHUNDHARA_BLOCKS.join(', ')}`
          }
        });
      }

      const updateQuery = `
        UPDATE users
        SET 
          full_name = COALESCE($1, full_name),
          phone_number = COALESCE($2, phone_number),
          residential_block = COALESCE($3, residential_block),
          house_road_info = COALESCE($4, house_road_info),
          updated_at = NOW()
        WHERE id = $5
        RETURNING id, email, full_name, phone_number, residential_block, house_road_info;
      `;

      const result = await db.query(updateQuery, [
        full_name || null,
        phone_number || null,
        residential_block || null,
        house_road_info || null,
        userId
      ]);

      if (result.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'User record not found.' }
        });
      }

      await AuditService.logAction({
        userId,
        action: 'USER_PROFILE_UPDATED',
        entityType: 'USERS',
        entityId: userId,
        details: { updatedFields: Object.keys(req.body) },
        req
      });

      return res.status(200).json({
        success: true,
        message: 'Profile updated successfully.',
        data: { user: result.rows[0] }
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = AuthController;
