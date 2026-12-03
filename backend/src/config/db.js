const { Pool } = require('pg');
const fs = require('fs');
const config = require('./env');

/**
 * PostgreSQL Connection Layer
 * Manages connection pooling, parameterized queries, and SSL verification.
 * Supports Supabase CA certificate verification and explicit development warnings.
 */

let pool = null;
let isDirectDbConnected = false;

// In-Memory Test/Development Store (active when DATABASE_URL is not yet configured)
const inMemoryStore = {
  roles: [
    { id: '00000000-0000-0000-0000-000000000001', name: 'CITIZEN', description: 'Registered resident of Bashundhara R/A' },
    { id: '00000000-0000-0000-0000-000000000002', name: 'BWA_ADMIN', description: 'Bashundhara Welfare Association moderator' },
    { id: '00000000-0000-0000-0000-000000000003', name: 'DNCC_OFFICER', description: 'City Corporation authority official' },
    { id: '00000000-0000-0000-0000-000000000004', name: 'PLATFORM_ADMIN', description: 'Super administrator' }
  ],
  authorities: [
    { id: '10000000-0000-0000-0000-000000000001', code: 'BWA', name: 'Bashundhara Welfare Association' },
    { id: '10000000-0000-0000-0000-000000000002', code: 'DNCC', name: 'Dhaka North City Corporation' }
  ],
  users: new Map(),
  userRoles: new Map(),
  auditLogs: [],
  reports: new Map()
};

/**
 * Build SSL configuration for PostgreSQL connection
 * Supports Supabase Root CA certificate and strict hostname validation.
 */
function buildSslConfig() {
  const dbUrl = config.database.url;
  if (!dbUrl) return false;

  const isLocalhost = dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');

  // Local database typically does not require TLS
  if (isLocalhost) {
    return false;
  }

  // Remote database (e.g. Supabase aws-0 pooler or direct host)
  let caCert = null;

  if (config.database.sslCaCert) {
    caCert = config.database.sslCaCert;
  } else if (config.database.sslCaPath && fs.existsSync(config.database.sslCaPath)) {
    try {
      caCert = fs.readFileSync(config.database.sslCaPath, 'utf8');
    } catch (err) {
      console.error('[DB SSL Warning]: Failed to read CA certificate from path:', err.message);
    }
  }

  // 1. Preferred Secure Mode: Full CA Certificate & Hostname Verification
  if (caCert) {
    console.log('[DB SSL]: Connecting with custom CA certificate and strict verification.');
    return {
      ca: caCert,
      rejectUnauthorized: true
    };
  }

  // 2. Production Mode: Require valid TLS certificate
  if (config.isProduction) {
    return {
      rejectUnauthorized: config.database.sslRejectUnauthorized
    };
  }

  // 3. Development-Only Override (Explicitly Opt-In via DATABASE_SSL_REJECT_UNAUTHORIZED=false)
  if (!config.database.sslRejectUnauthorized) {
    console.warn('\n⚠️  [SECURITY WARNING]: PostgreSQL connecting with rejectUnauthorized: false.');
    console.warn('⚠️  This development-only setting bypasses CA certificate verification against remote Supabase.');
    console.warn('⚠️  For production-grade security, download your Supabase Project Root CA and configure SUPABASE_DB_CA_PATH or SUPABASE_DB_CA_CERT.\n');
    return {
      rejectUnauthorized: false
    };
  }

  // Default for remote connections: Require SSL with rejectUnauthorized: true
  return {
    rejectUnauthorized: true
  };
}

if (config.database.url) {
  try {
    const sslConfig = buildSslConfig();

    pool = new Pool({
      connectionString: config.database.url,
      ssl: sslConfig,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000
    });

    pool.on('error', (err) => {
      console.error('[DB Pool Error]: Unexpected error on idle client', err);
    });

    isDirectDbConnected = true;
  } catch (err) {
    console.error('[DB Pool Initialization Error]:', err.message);
  }
}

/**
 * Execute a parameterized query
 * @param {string} text - SQL statement with $1, $2 parameter placeholders
 * @param {Array} params - Parameter array
 */
async function query(text, params = []) {
  if (pool && isDirectDbConnected) {
    const start = Date.now();
    try {
      const res = await pool.query(text, params);
      const duration = Date.now() - start;
      if (!config.isProduction) {
        console.log(`[SQL Query] (${duration}ms):`, { text: text.trim().split('\n')[0], rows: res.rowCount });
      }
      return res;
    } catch (err) {
      console.error('[SQL Error]:', { query: text, error: err.message });
      throw err;
    }
  }

  // Fallback In-Memory Executor for Testing / Local Preview before DB credentials
  return executeInMemoryQuery(text, params);
}

/**
 * Emulates query execution against in-memory store for isolated testing
 */
function executeInMemoryQuery(text, params) {
  const normalized = text.trim().toUpperCase();

  // 1. Audit Log Insertion
  if (normalized.startsWith('INSERT INTO AUDIT_LOGS')) {
    const entry = {
      id: 'audit-' + Date.now() + '-' + Math.random().toString(36).substr(2, 5),
      user_id: params[0] || null,
      action: params[1],
      entity_type: params[2] || null,
      entity_id: params[3] || null,
      ip_address: params[4] || null,
      user_agent: params[5] || null,
      details: params[6] || null,
      created_at: new Date().toISOString()
    };
    inMemoryStore.auditLogs.push(entry);
    return { rowCount: 1, rows: [entry] };
  }

  // 2. Select User by ID with Role and Authority
  if (normalized.includes('FROM USERS U') && (normalized.includes('USER_ROLES') || normalized.includes('JOIN ROLES'))) {
    const userId = params[0];
    const roleAssigned = inMemoryStore.userRoles.get(userId);
    const userObj = inMemoryStore.users.get(userId);

    if (!userObj) {
      return { rowCount: 0, rows: [] };
    }

    const roleObj = roleAssigned 
      ? inMemoryStore.roles.find(r => r.id === roleAssigned.role_id) 
      : inMemoryStore.roles.find(r => r.name === 'CITIZEN');

    const authObj = (roleAssigned && roleAssigned.authority_id)
      ? inMemoryStore.authorities.find(a => a.id === roleAssigned.authority_id)
      : null;

    return {
      rowCount: 1,
      rows: [{
        user_id: userObj.id,
        email: userObj.email,
        full_name: userObj.full_name,
        phone_number: userObj.phone_number,
        residential_block: userObj.residential_block,
        house_road_info: userObj.house_road_info,
        is_verified: userObj.is_verified,
        role_name: roleObj ? roleObj.name : 'CITIZEN',
        authority_id: authObj ? authObj.id : null,
        authority_code: authObj ? authObj.code : null,
        authority_name: authObj ? authObj.name : null
      }]
    };
  }

  // 3. User Upsert (Profile Sync)
  if (normalized.startsWith('INSERT INTO USERS')) {
    const id = params[0];
    const email = params[1];
    const full_name = params[2];
    const phone_number = params[3] || null;
    const residential_block = params[4] || null;
    const house_road_info = params[5] || null;

    const userObj = {
      id,
      email,
      full_name,
      phone_number,
      residential_block,
      house_road_info,
      is_verified: false,
      is_active: true,
      created_at: new Date().toISOString()
    };
    inMemoryStore.users.set(id, userObj);

    if (!inMemoryStore.userRoles.has(id)) {
      const citizenRoleId = inMemoryStore.roles.find(r => r.name === 'CITIZEN').id;
      inMemoryStore.userRoles.set(id, {
        id: 'ur-' + id,
        user_id: id,
        role_id: citizenRoleId,
        authority_id: null
      });
    }

    return { rowCount: 1, rows: [userObj] };
  }

  // 4. Update User Profile
  if (normalized.startsWith('UPDATE USERS')) {
    const id = params[params.length - 1];
    const userObj = inMemoryStore.users.get(id);
    if (!userObj) {
      return { rowCount: 0, rows: [] };
    }
    if (params[0] !== undefined) userObj.full_name = params[0];
    if (params[1] !== undefined) userObj.phone_number = params[1];
    if (params[2] !== undefined) userObj.residential_block = params[2];
    if (params[3] !== undefined) userObj.house_road_info = params[3];
    return { rowCount: 1, rows: [userObj] };
  }

  // 5. Select Report by ID
  if (normalized.includes('FROM REPORTS WHERE ID = $1')) {
    const report = inMemoryStore.reports.get(params[0]);
    return { rowCount: report ? 1 : 0, rows: report ? [report] : [] };
  }

  // 6. User Roles Insert / Assignment with Database Trigger Validation
  if (normalized.startsWith('INSERT INTO USER_ROLES')) {
    const userId = params[0];
    let roleId = params[1];
    let authorityId = params[2] || null;

    // Handle subquery: INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name = 'CITIZEN'
    if (!roleId && normalized.includes('CITIZEN')) {
      const citizenRole = inMemoryStore.roles.find(r => r.name === 'CITIZEN');
      roleId = citizenRole ? citizenRole.id : null;
      authorityId = null;
    }

    const roleObj = inMemoryStore.roles.find(r => r.id === roleId || r.name === roleId);
    if (!roleObj) {
      throw new Error(`Referenced role_id ${roleId} does not exist in roles table`);
    }

    const authObj = authorityId ? inMemoryStore.authorities.find(a => a.id === authorityId || a.code === authorityId) : null;
    if (authorityId && !authObj) {
      throw new Error(`Referenced authority_id ${authorityId} does not exist in authorities table`);
    }

    const roleName = roleObj.name;
    const authorityCode = authObj ? authObj.code : null;

    // Enforce Exact Database Trigger Rules:
    if (roleName === 'BWA_ADMIN') {
      if (!authorityId) {
        throw new Error('BWA_ADMIN role must be assigned to an authority (BWA authority is required)');
      }
      if (authorityCode !== 'BWA') {
        throw new Error(`Invalid authority mapping: BWA_ADMIN can only be assigned to the BWA authority (attempted: ${authorityCode})`);
      }
    } else if (roleName === 'DNCC_OFFICER') {
      if (!authorityId) {
        throw new Error('DNCC_OFFICER role must be assigned to an authority (DNCC authority is required)');
      }
      if (authorityCode !== 'DNCC') {
        throw new Error(`Invalid authority mapping: DNCC_OFFICER can only be assigned to the DNCC authority (attempted: ${authorityCode})`);
      }
    } else if (roleName === 'CITIZEN') {
      if (authorityId) {
        throw new Error('Invalid authority mapping: CITIZEN role cannot be assigned to an administrative authority');
      }
    } else if (roleName === 'PLATFORM_ADMIN') {
      if (authorityId) {
        throw new Error('Invalid authority mapping: PLATFORM_ADMIN role has platform-level scope and cannot be assigned to a specific residential or municipal authority');
      }
    }

    const userRoleEntry = {
      id: 'ur-' + Date.now() + '-' + Math.random().toString(36).substr(2, 4),
      user_id: userId,
      role_id: roleObj.id,
      authority_id: authObj ? authObj.id : null,
      assigned_at: new Date().toISOString()
    };
    inMemoryStore.userRoles.set(userId, userRoleEntry);
    return { rowCount: 1, rows: [userRoleEntry] };
  }

  return { rowCount: 0, rows: [] };
}

/**
 * Close PostgreSQL connection pool
 */
async function closePool() {
  if (pool) {
    await pool.end();
    isDirectDbConnected = false;
  }
}

module.exports = {
  query,
  closePool,
  isConfigured: () => Boolean(config.database.url),
  buildSslConfig,
  _inMemoryStore: inMemoryStore
};
