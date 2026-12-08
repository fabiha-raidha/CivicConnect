const config = require('../config/env');
const db = require('../config/db');
const createJoseLoader = require('../utils/joseLoader');

const loadJose = createJoseLoader();
let remoteJWKS = null;

async function initializeRemoteJWKS() {
  if (remoteJWKS) {
    return remoteJWKS;
  }

  if (!config.supabase.jwksUri) {
    throw new Error('No JWKS key set configured on server');
  }

  const jose = await loadJose();
  remoteJWKS = jose.createRemoteJWKSet(new URL(config.supabase.jwksUri));
  return remoteJWKS;
}

// Custom JWKS resolver for testing or local simulation
let customJWKSResolver = null;
function setCustomJWKSResolver(resolver) {
  customJWKSResolver = resolver;
}

class TokenVerificationError extends Error {
  constructor(cause) {
    super('Token verification failed');
    this.name = 'TokenVerificationError';
    this.cause = cause;
  }
}

class AuthenticationUnavailableError extends Error {
  constructor(cause) {
    super('JWKS key resolution failed');
    this.name = 'AuthenticationUnavailableError';
    this.cause = cause;
  }
}

function logAuthenticationFailure(err) {
  const diagnostic = err instanceof TokenVerificationError ? err.cause : err;
  console.error('[AUTHENTICATION FAILURE]', {
    name: diagnostic?.name || 'Error',
    code: diagnostic?.code,
    message: diagnostic?.message || String(diagnostic)
  });
}

/**
 * Core JWT Extraction and Asymmetric Verification
 * Never trusts unverified claims. All claims are read only after cryptographic signature verification.
 */
async function verifyToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }

  const token = authHeader.substring(7).trim();
  if (!token) return null;

  let payload = null;

  // 1. Verify via Remote JWKS or Custom JWKS Resolver
  const keySet = customJWKSResolver || await initializeRemoteJWKS();
  const jose = await loadJose();
  const verifyOptions = {
  audience: 'authenticated'
 };

  if (config.supabase.issuer) {
  verifyOptions.issuer = config.supabase.issuer;
 }
  const resolveKey = async (...args) => {
    try {
      return await keySet(...args);
    } catch (err) {
      if (err?.code === 'ERR_JWKS_NO_MATCHING_KEY') {
        throw err;
      }
      throw new AuthenticationUnavailableError(err);
    }
  };
  let verifyResult;
  try {
    verifyResult = await jose.jwtVerify(token, resolveKey, verifyOptions);
  } catch (err) {
    if (err instanceof AuthenticationUnavailableError) {
      throw err;
    }
    throw new TokenVerificationError(err);
  }
  payload = verifyResult.payload;

  if (!payload || !payload.sub) {
    throw new TokenVerificationError(new Error('Token is missing its subject claim'));
  }

  // 2. Resolve Role and Authority strictly from trusted PostgreSQL database
  const queryText = `
    SELECT 
      u.id as user_id, 
      u.email, 
      u.full_name, 
      u.residential_block, 
      u.is_active,
      r.name as role,
      a.id as authority_id,
      a.code as authority_code,
      a.name as authority_name
    FROM users u
    LEFT JOIN user_roles ur ON u.id = ur.user_id
    LEFT JOIN roles r ON ur.role_id = r.id
    LEFT JOIN authorities a ON ur.authority_id = a.id
    WHERE u.id = $1
  `;

  const dbRes = await db.query(queryText, [payload.sub]);

  if (dbRes.rowCount > 0) {
    const dbUser = dbRes.rows[0];
    return {
      id: dbUser.user_id,
      email: dbUser.email || payload.email,
      fullName: dbUser.full_name,
      role: dbUser.role || 'CITIZEN',
      authorityId: dbUser.authority_id || null,
      authorityCode: dbUser.authority_code || null,
      authorityName: dbUser.authority_name || null,
      residentialBlock: dbUser.residential_block || null,
      isActive: dbUser.is_active !== false,
      isSynced: true
    };
  }

  // User exists in Supabase Auth but has not yet called /api/auth/sync
  // Guaranteed fallback role is CITIZEN. Elevated roles can NEVER be claimed from token payload.
  return {
    id: payload.sub,
    email: payload.email,
    fullName: payload.user_metadata?.full_name || 'Resident',
    role: 'CITIZEN',
    authorityId: null,
    authorityCode: null,
    residentialBlock: null,
    isActive: true,
    isSynced: false
  };
}

/**
 * Authentication Middleware
 * Validates JWT and populates req.user. Does not block unauthenticated requests.
 */
async function authenticate(req, res, next) {
  try {
    const userContext = await verifyToken(req);
    if (userContext) {
      req.user = userContext;
      req.accessToken = req.headers.authorization.substring(7).trim();
    }
    next();
  } catch (err) {
    logAuthenticationFailure(err);
    if (err instanceof TokenVerificationError) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'INVALID_TOKEN',
          message: 'Authentication token is invalid or expired.'
        }
      });
    }
    return res.status(503).json({
      success: false,
      error: {
        code: 'AUTHENTICATION_UNAVAILABLE',
        message: 'Authentication is temporarily unavailable. Please try again later.'
      }
    });
  }
}

/**
 * Mandatory Authentication Guard
 * Rejects requests without a valid, verified JWT.
 */
function requireAuth(req, res, next) {
  if (!req.user || !req.user.id) {
    return res.status(401).json({
      success: false,
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required. Please provide a valid Bearer token.'
      }
    });
  }
  if (!req.user.isActive) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'ACCOUNT_DEACTIVATED',
        message: 'This user account has been deactivated.'
      }
    });
  }
  next();
}

/**
 * Role-Based Access Control (RBAC) Guard
 * Restricts endpoint to specified system roles.
 * @param {Array<string>} allowedRoles - e.g. ['BWA_ADMIN', 'PLATFORM_ADMIN']
 */
function requireRole(allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication required.' }
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_ROLE',
          message: `Access denied. Endpoint requires one of the following roles: [${allowedRoles.join(', ')}]. Your role is '${req.user.role}'.`
        }
      });
    }

    next();
  };
}

/**
 * Authority Separation Guard
 * Restricts endpoint to officers belonging to a specific administrative authority (BWA vs DNCC).
 * @param {string} expectedAuthorityCode - 'BWA' or 'DNCC'
 */
function requireAuthority(expectedAuthorityCode) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication required.' }
      });
    }

    const requiredRoleByAuthority = {
      BWA: 'BWA_ADMIN',
      DNCC: 'DNCC_OFFICER'
    };
    const requiredRole = requiredRoleByAuthority[expectedAuthorityCode];

    if (!requiredRole || req.user.role !== requiredRole || req.user.authorityCode !== expectedAuthorityCode) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_AUTHORITY',
          message: `Access denied. This administrative action is restricted to ${expectedAuthorityCode} authority personnel.`
        }
      });
    }

    next();
  };
}

/**
 * Resource Ownership Guard
 * Verifies that the authenticated user owns the resource or has an authorized administrative override.
 */

function requireOwnershipOrRole(getOwnerId, allowedOverrideRoles = ['PLATFORM_ADMIN']) {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required.' }
        });
      }

      const ownerId = typeof getOwnerId === 'function'
        ? await getOwnerId(req)
        : getOwnerId;

      if (req.user.id === ownerId || allowedOverrideRoles.includes(req.user.role)) {
        return next();
      }

      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_OWNERSHIP',
          message: 'You do not have permission to modify or access this resource.'
        }
      });
    } catch (err) {
      return next(err);
    }
  };
}


module.exports = {
  authenticate,
  requireAuth,
  requireRole,
  requireAuthority,
  requireOwnershipOrRole,
  setCustomJWKSResolver
};
