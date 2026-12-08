
const { Pool } = require('pg');
const fs = require('fs');
const config = require('./env');

/**
 * PostgreSQL Connection Layer
 *
 * Responsibilities:
 * - PostgreSQL connection pooling.
 * - Parameterized query execution.
 * - Supabase CA certificate verification.
 * - Strict TLS verification in production.
 * - Atomic database transactions.
 * - Isolated in-memory fallback for development and tests.
 */

let pool = null;
let isDirectDbConnected = false;

const isTestMode = config.nodeEnv === 'test';

const SSL_CONNECTION_PARAMETERS = new Set([
  'ssl',
  'sslcert',
  'sslkey',
  'sslmode',
  'sslrootcert'
]);

// -----------------------------------------------------------------------------
// IN-MEMORY STORE
// -----------------------------------------------------------------------------
// Used only in development when no database connection is configured,
// and in isolated test mode.
//
// These records are test fixtures, not production database records.

const inMemoryStore = {
  roles: [
    {
      id: '00000000-0000-0000-0000-000000000001',
      name: 'CITIZEN',
      description: 'Registered resident of Bashundhara R/A'
    },
    {
      id: '00000000-0000-0000-0000-000000000002',
      name: 'BWA_ADMIN',
      description: 'Bashundhara Welfare Association moderator'
    },
    {
      id: '00000000-0000-0000-0000-000000000003',
      name: 'DNCC_OFFICER',
      description: 'City Corporation authority official'
    },
    {
      id: '00000000-0000-0000-0000-000000000004',
      name: 'PLATFORM_ADMIN',
      description: 'Super administrator'
    }
  ],

  authorities: [
    {
      id: '10000000-0000-0000-0000-000000000001',
      code: 'BWA',
      name: 'Bashundhara Welfare Association'
    },
    {
      id: '10000000-0000-0000-0000-000000000002',
      code: 'DNCC',
      name: 'Dhaka North City Corporation'
    }
  ],

  // Test category fixtures. Their IDs are local to the in-memory store.
  categories: [
    {
      id: '20000000-0000-0000-0000-000000000001',
      name: 'Waste Management & Garbage Collection',
      code: 'WASTE_MGMT',
      description: 'Waste collection and disposal issues',
      default_authority_id: '10000000-0000-0000-0000-000000000002',
      is_active: true
    },
    {
      id: '20000000-0000-0000-0000-000000000002',
      name: 'Road & Pavement Damage',
      code: 'ROAD_DAMAGE',
      description: 'Damaged roads and pavements',
      default_authority_id: '10000000-0000-0000-0000-000000000001',
      is_active: true
    },
    {
      id: '20000000-0000-0000-0000-000000000003',
      name: 'Street Lighting & Electrical Wiring',
      code: 'STREET_LIGHT',
      description: 'Street lighting and electrical wiring issues',
      default_authority_id: '10000000-0000-0000-0000-000000000001',
      is_active: true
    },
    {
      id: '20000000-0000-0000-0000-000000000004',
      name: 'Drainage & Waterlogging',
      code: 'DRAINAGE',
      description: 'Drainage blockages and waterlogging',
      default_authority_id: '10000000-0000-0000-0000-000000000002',
      is_active: true
    },
    {
      id: '20000000-0000-0000-0000-000000000005',
      name: 'Community Security & Noise',
      code: 'COMMUNITY_SECURITY',
      description: 'Community security and noise complaints',
      default_authority_id: '10000000-0000-0000-0000-000000000001',
      is_active: true
    },
    {
      id: '20000000-0000-0000-0000-000000000006',
      name: 'Public Safety & Fire Hazard',
      code: 'PUBLIC_SAFETY',
      description: 'Public safety and fire hazard reports',
      default_authority_id: '10000000-0000-0000-0000-000000000001',
      is_active: true
    }
  ],

  users: new Map(),
  userRoles: new Map(),
  auditLogs: [],
  reports: new Map(),
  reportImages: [],
  incidents: [],
  hazardZones: [],
  emergencyResources: [],
  reportStatusHistory: [],
  assignments: [],
  notifications: []
};

// -----------------------------------------------------------------------------
// SSL HELPERS
// -----------------------------------------------------------------------------

function normalizeCaCertificate(certificate) {
  return certificate
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n?/g, '\n')
    .trim();
}

function stripSslConnectionParameters(connectionString) {
  const parsedUrl = new URL(connectionString);

  for (const parameter of Array.from(parsedUrl.searchParams.keys())) {
    if (SSL_CONNECTION_PARAMETERS.has(parameter.toLowerCase())) {
      parsedUrl.searchParams.delete(parameter);
    }
  }

  return parsedUrl.toString();
}

/**
 * Build SSL configuration for PostgreSQL.
 *
 * Production always requires certificate verification.
 * A development-only verification bypass is available only when
 * DATABASE_SSL_REJECT_UNAUTHORIZED is explicitly set to false.
 */
function buildSslConfig() {
  const dbUrl = config.database.url;

  if (!dbUrl) {
    return false;
  }

  const parsedUrl = new URL(dbUrl);

  const isLocalhost =
    parsedUrl.hostname === 'localhost' ||
    parsedUrl.hostname === '127.0.0.1' ||
    parsedUrl.hostname === '::1';

  if (isLocalhost) {
    return false;
  }

  let caCert = null;

  if (config.database.sslCaCert) {
    caCert = normalizeCaCertificate(config.database.sslCaCert);
  } else if (
    config.database.sslCaPath &&
    fs.existsSync(config.database.sslCaPath)
  ) {
    try {
      caCert = normalizeCaCertificate(
        fs.readFileSync(config.database.sslCaPath, 'utf8')
      );
    } catch (err) {
      console.error(
        '[DB SSL Warning]: Failed to read CA certificate:',
        err.message
      );
    }
  }

  // Preferred configuration: supplied CA and strict verification.
  if (caCert) {
    console.log(
      '[DB SSL]: Connecting with custom CA certificate and strict verification.'
    );

    return {
      ca: caCert,
      rejectUnauthorized: true
    };
  }

  // Production must never disable certificate verification.
  if (config.isProduction) {
    return {
      rejectUnauthorized: true
    };
  }

  // Explicit development-only override.
  if (config.database.sslRejectUnauthorized === false) {
    console.warn(
      '\n[SECURITY WARNING]: PostgreSQL certificate verification is disabled.'
    );
    console.warn(
      'This setting is permitted only outside production.'
    );
    console.warn(
      'Configure the Supabase Root CA for normal secure operation.\n'
    );

    return {
      rejectUnauthorized: false
    };
  }

  // Default: strict verification.
  return {
    rejectUnauthorized: true
  };
}

// -----------------------------------------------------------------------------
// CONNECTION POOL INITIALIZATION
// -----------------------------------------------------------------------------

if (config.database.url && !isTestMode) {
  try {
    const sslConfig = buildSslConfig();

    pool = new Pool({
      connectionString: stripSslConnectionParameters(
        config.database.url
      ),
      ssl: sslConfig,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000
    });

    pool.on('error', (err) => {
      console.error(
        '[DB Pool Error]: Unexpected error on idle client',
        err
      );
    });

    // This indicates that the pool was initialized.
    // Actual reachability is checked separately by checkConnection().
    isDirectDbConnected = true;
  } catch (err) {
    console.error(
      '[DB Pool Initialization Error]:',
      err.message
    );

    pool = null;
    isDirectDbConnected = false;
  }
}

// -----------------------------------------------------------------------------
// DATABASE AVAILABILITY ERROR
// -----------------------------------------------------------------------------

function createDatabaseUnavailableError() {
  const error = new Error(
    'Database is not configured or unavailable.'
  );

  error.statusCode = 503;
  error.code = 'DATABASE_UNAVAILABLE';

  return error;
}

// -----------------------------------------------------------------------------
// NORMAL QUERY EXECUTION
// -----------------------------------------------------------------------------

/**
 * Execute a parameterized query.
 *
 * @param {string} text SQL statement using $1, $2 placeholders.
 * @param {Array} params Query parameters.
 * @returns {Promise<object>} PostgreSQL-compatible query result.
 */
async function query(text, params = []) {
  if (pool && isDirectDbConnected) {
    const start = Date.now();

    try {
      const result = await pool.query(text, params);
      const duration = Date.now() - start;

      if (!config.isProduction) {
        console.log(`[SQL Query] (${duration}ms):`, {
          text: text.trim().split('\n')[0],
          rows: result.rowCount
        });
      }

      return result;
    } catch (err) {
      console.error('[SQL Error]:', {
        query: text,
        error: err.message
      });

      throw err;
    }
  }

  // Production must never silently fall back to in-memory storage.
  if (config.isProduction) {
    throw createDatabaseUnavailableError();
  }

  return executeInMemoryQuery(text, params);
}

// -----------------------------------------------------------------------------
// TRANSACTION SUPPORT
// -----------------------------------------------------------------------------

/**
 * Execute multiple database operations atomically.
 *
 * PostgreSQL:
 * - Acquires one dedicated pool client.
 * - Begins a transaction.
 * - Executes every callback query using that same client.
 * - Commits on success.
 * - Rolls back on failure.
 * - Releases the client in all cases.
 *
 * In-memory mode:
 * - Takes a snapshot of the complete in-memory store.
 * - Executes callback queries against the same store.
 * - Restores the snapshot if the callback fails.
 *
 * @param {Function} callback Receives a transaction client with query().
 * @returns {Promise<*>} Callback result.
 */
async function transaction(callback) {
  if (typeof callback !== 'function') {
    throw new TypeError(
      'Transaction callback must be a function.'
    );
  }

  // Real PostgreSQL transaction.
  if (pool && isDirectDbConnected) {
    const client = await pool.connect();

    let transactionStarted = false;

    try {
      await client.query('BEGIN');
      transactionStarted = true;

      const result = await callback(client);

      await client.query('COMMIT');
      transactionStarted = false;

      return result;
    } catch (err) {
      if (transactionStarted) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error(
            '[DB ROLLBACK FAILURE]:',
            rollbackError.message
          );
        }
      }

      throw err;
    } finally {
      client.release();
    }
  }

  // Never run simulated transactions in production.
  if (config.isProduction) {
    throw createDatabaseUnavailableError();
  }

  // Snapshot the store before executing the in-memory transaction.
  const snapshot = structuredClone(inMemoryStore);

  const transactionClient = {
    query: async (text, params = []) => {
      return executeInMemoryQuery(text, params);
    }
  };

  try {
    return await callback(transactionClient);
  } catch (err) {
    // Restore Maps, arrays and other store values in place where possible.
    // Keeping Map and Array references intact avoids breaking existing tests.
    for (const [key, savedValue] of Object.entries(snapshot)) {
      const currentValue = inMemoryStore[key];

      if (
        currentValue instanceof Map &&
        savedValue instanceof Map
      ) {
        currentValue.clear();

        for (const [mapKey, mapValue] of savedValue.entries()) {
          currentValue.set(mapKey, mapValue);
        }
      } else if (
        Array.isArray(currentValue) &&
        Array.isArray(savedValue)
      ) {
        currentValue.splice(
          0,
          currentValue.length,
          ...savedValue
        );
      } else {
        inMemoryStore[key] = savedValue;
      }
    }

    throw err;
  }
}

// -----------------------------------------------------------------------------
// IN-MEMORY QUERY EMULATOR
// -----------------------------------------------------------------------------

/**
 * Emulates supported query execution against the in-memory store.
 *
 * IMPORTANT:
 * This is a test/development adapter, not a PostgreSQL replacement.
 * Unsupported SQL returns an empty result and must be explicitly
 * implemented before a feature relies on it.
 */
function executeInMemoryQuery(text, params = []) {
  const normalized = text.trim().replace(/\s+/g, ' ').toUpperCase();

  // 1. Audit log insertion.
  if (normalized.startsWith('INSERT INTO AUDIT_LOGS')) {
    const entry = {
      id:
        'audit-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2, 7),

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

    return {
      rowCount: 1,
      rows: [entry]
    };
  }

  // 2. Select user by ID with role and authority.
  if (
    normalized.includes('FROM USERS U') &&
    (
      normalized.includes('USER_ROLES') ||
      normalized.includes('JOIN ROLES')
    )
  ) {
    const userId = params[0];
    const roleAssigned = inMemoryStore.userRoles.get(userId);
    const userObj = inMemoryStore.users.get(userId);

    if (!userObj) {
      return {
        rowCount: 0,
        rows: []
      };
    }

    const roleObj = roleAssigned
      ? inMemoryStore.roles.find(
          role => role.id === roleAssigned.role_id
        )
      : inMemoryStore.roles.find(
          role => role.name === 'CITIZEN'
        );

    const authObj =
      roleAssigned && roleAssigned.authority_id
        ? inMemoryStore.authorities.find(
            authority =>
              authority.id === roleAssigned.authority_id
          )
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
        role: roleObj ? roleObj.name : 'CITIZEN',
        authority_id: authObj ? authObj.id : null,
        authority_code: authObj ? authObj.code : null,
        authority_name: authObj ? authObj.name : null
      }]
    };
  }

  // 3. User upsert (profile synchronisation).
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
      const citizenRole = inMemoryStore.roles.find(
        role => role.name === 'CITIZEN'
      );

      inMemoryStore.userRoles.set(id, {
        id: 'ur-' + id,
        user_id: id,
        role_id: citizenRole.id,
        authority_id: null
      });
    }

    return {
      rowCount: 1,
      rows: [userObj]
    };
  }

  // 4. Update user profile.
  if (normalized.startsWith('UPDATE USERS')) {
    const id = params[params.length - 1];
    const userObj = inMemoryStore.users.get(id);

    if (!userObj) {
      return {
        rowCount: 0,
        rows: []
      };
    }

    if (params[0] !== undefined) {
      userObj.full_name = params[0];
    }

    if (params[1] !== undefined) {
      userObj.phone_number = params[1];
    }

    if (params[2] !== undefined) {
      userObj.residential_block = params[2];
    }

    if (params[3] !== undefined) {
      userObj.house_road_info = params[3];
    }

    return {
      rowCount: 1,
      rows: [userObj]
    };
  }

  // 5. Select report by ID.

  // 5. Retrieve active report categories.
  if (
   normalized.includes('FROM CATEGORIES') &&
   normalized.includes('IS_ACTIVE = TRUE') &&
   !normalized.includes('ID = $1')
) {
    const categories = inMemoryStore.categories
      .filter(category => category.is_active === true)
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      rowCount: categories.length,
      rows: structuredClone(categories)
    };
  }

  // 6. Retrieve one active category by ID.
  if (
    normalized.includes('FROM CATEGORIES') &&
    normalized.includes('ID = $1')
  ) {
    const category = inMemoryStore.categories.find(
      item =>
        item.id === params[0] &&
        item.is_active === true
    );

    return {
      rowCount: category ? 1 : 0,
      rows: category
        ? [{
            ...structuredClone(category),
            configured_authority_id:
              inMemoryStore.authorities.find(
                authority =>
                  authority.id === category.default_authority_id
              )?.id || null
          }]
        : []
    };
  }

  // 7. Insert a new report.
  if (normalized.startsWith('INSERT INTO REPORTS')) {
    const [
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
    ] = params;

    if (inMemoryStore.reports.has(id)) {
      const error = new Error('Duplicate report ID');
      error.code = '23505';
      throw error;
    }

    if (
      Array.from(inMemoryStore.reports.values())
        .some(report => report.tracking_code === tracking_code)
    ) {
      const error = new Error('Duplicate tracking code');
      error.code = '23505';
      throw error;
    }

    if (!inMemoryStore.users.has(user_id)) {
      const error = new Error('Report user does not exist');
      error.code = '23503';
      throw error;
    }

    const category = inMemoryStore.categories.find(
      item => item.id === category_id && item.is_active
    );

    if (!category) {
      const error = new Error('Report category does not exist or is inactive');
      error.code = '23503';
      throw error;
    }

    const report = {
      id,
      tracking_code,
      user_id,
      category_id,
      title,
      description,
      latitude: String(latitude),
      longitude: String(longitude),
      location_description: location_description || null,
      block,
      status: status || 'Submitted',
      priority: priority || 'Medium',
      assigned_authority_id: assigned_authority_id || null,
      initial_assignment_recorded:
        initial_assignment_recorded === true,
      is_archived: false,
      deleted_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    inMemoryStore.reports.set(id, report);

    return {
      rowCount: 1,
      rows: [structuredClone(report)]
    };
  }

  // 8. Insert an initial automatic assignment or BWA escalation.
  if (normalized.startsWith('INSERT INTO ASSIGNMENTS')) {
    let report_id;
    let from_authority_id;
    let to_authority_id;
    let assigned_by_user_id;
    let reason = null;
    let assignment_notes = null;
    let status;

    if (params.length === 4) {
      [
        report_id,
        to_authority_id,
        assigned_by_user_id,
        status
      ] = params;
      from_authority_id = null;
    } else {
      [
        report_id,
        from_authority_id,
        to_authority_id,
        assigned_by_user_id,
        reason,
        assignment_notes,
        status
      ] = params;
    }

    if (!inMemoryStore.reports.has(report_id)) {
      const error = new Error('Referenced report does not exist');
      error.code = '23503';
      throw error;
    }

    if (
      assigned_by_user_id !== null &&
      !inMemoryStore.users.has(assigned_by_user_id)
    ) {
      const error = new Error('Assignment actor does not exist');
      error.code = '23503';
      throw error;
    }

    if (
      !inMemoryStore.authorities.some(
        authority => authority.id === to_authority_id
      ) ||
      (
        from_authority_id &&
        !inMemoryStore.authorities.some(
          authority => authority.id === from_authority_id
        )
      )
    ) {
      const error = new Error('Assignment authority does not exist');
      error.code = '23503';
      throw error;
    }

    if (
      from_authority_id === null &&
      inMemoryStore.assignments.some(
        assignment =>
          assignment.report_id === report_id &&
          assignment.from_authority_id === null
      )
    ) {
      const error = new Error('Duplicate root assignment');
      error.code = '23505';
      throw error;
    }

    const assignment = {
      id:
        'assignment-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2, 7),
      report_id,
      from_authority_id,
      to_authority_id,
      assigned_by_user_id,
      reason,
      assignment_notes,
      status,
      assigned_at: new Date().toISOString(),
      responded_at: null,
      superseded_at: null
    };

    inMemoryStore.assignments.push(assignment);

    return {
      rowCount: 1,
      rows: [structuredClone(assignment)]
    };
  }

  // 9. Lock/read assignment rows for workflow transitions.
  if (
    normalized.includes('FROM ASSIGNMENTS ASSIGNMENT') &&
    normalized.includes('WHERE ASSIGNMENT.REPORT_ID = $1')
  ) {
    const assignments = inMemoryStore.assignments
      .filter(assignment => assignment.report_id === params[0])
      .sort((left, right) => {
        const dateDifference =
          new Date(left.assigned_at) - new Date(right.assigned_at);
        return dateDifference || String(left.id).localeCompare(String(right.id));
      })
      .map(assignment => {
        const fromAuthority = inMemoryStore.authorities.find(
          authority => authority.id === assignment.from_authority_id
        );
        const toAuthority = inMemoryStore.authorities.find(
          authority => authority.id === assignment.to_authority_id
        );
        const actor = assignment.assigned_by_user_id
          ? inMemoryStore.users.get(assignment.assigned_by_user_id)
          : null;
        const actorRoleAssignment = assignment.assigned_by_user_id
          ? inMemoryStore.userRoles.get(assignment.assigned_by_user_id)
          : null;
        const actorRole = actorRoleAssignment
          ? inMemoryStore.roles.find(
              role => role.id === actorRoleAssignment.role_id
            )
          : null;
        const actorAuthority = actorRoleAssignment
          ? inMemoryStore.authorities.find(
              authority =>
                authority.id === actorRoleAssignment.authority_id
            )
          : null;

        return {
          id: assignment.id,
          from_authority_id: assignment.from_authority_id,
          from_authority_name: fromAuthority?.name || null,
          from_authority_code: fromAuthority?.code || null,
          to_authority_id: assignment.to_authority_id,
          to_authority_name: toAuthority?.name || null,
          to_authority_code: toAuthority?.code || null,
          assigned_by_user_id: assignment.assigned_by_user_id ?? null,
          actor_name: actor?.full_name || null,
          actor_role: actorRole?.name || null,
          actor_authority_code: actorAuthority?.code || null,
          status: assignment.status,
          reason: assignment.reason || null,
          assignment_notes: assignment.assignment_notes || null,
          assigned_at: assignment.assigned_at,
          responded_at: assignment.responded_at || null,
          superseded_at: assignment.superseded_at || null
        };
      });

    return {
      rowCount: assignments.length,
      rows: structuredClone(assignments)
    };
  }

  if (
    normalized.includes('FROM ASSIGNMENTS') &&
    normalized.includes('WHERE REPORT_ID = $1')
  ) {
    const reportId = params[0];
    let assignments = inMemoryStore.assignments.filter(
      assignment => assignment.report_id === reportId
    );

    if (normalized.includes('TO_AUTHORITY_ID = $2')) {
      assignments = assignments.filter(
        assignment => assignment.to_authority_id === params[1]
      );
    }

    if (normalized.includes("STATUS = 'PENDING_ACCEPTANCE'")) {
      assignments = assignments.filter(
        assignment => assignment.status === 'PENDING_ACCEPTANCE'
      );
    }

    assignments = assignments.sort((left, right) => {
      const dateDifference =
        new Date(left.assigned_at) - new Date(right.assigned_at);
      return dateDifference || String(left.id).localeCompare(String(right.id));
    });

    if (normalized.includes('LIMIT 1')) {
      assignments = assignments.slice(0, 1);
    }

    return {
      rowCount: assignments.length,
      rows: structuredClone(assignments)
    };
  }

  // 10. Update a prior assignment when it is superseded or accepted.
  if (normalized.startsWith('UPDATE ASSIGNMENTS')) {
    const assignment = inMemoryStore.assignments.find(
      entry => entry.id === params[0]
    );

    if (!assignment) {
      return { rowCount: 0, rows: [] };
    }

    if (normalized.includes("SET STATUS = 'SUPERSEDED'")) {
      if (
        assignment.status !== 'AUTO_ASSIGNED' ||
        assignment.superseded_at !== null
      ) {
        return { rowCount: 0, rows: [] };
      }

      assignment.status = 'SUPERSEDED';
      assignment.superseded_at = new Date().toISOString();
    } else if (normalized.includes("SET STATUS = 'ACCEPTED'")) {
      if (assignment.status !== 'PENDING_ACCEPTANCE') {
        return { rowCount: 0, rows: [] };
      }

      assignment.status = 'ACCEPTED';
      assignment.responded_at = new Date().toISOString();
    }

    return {
      rowCount: 1,
      rows: [{ id: assignment.id }]
    };
  }

  // 11. Resolve authorities by their configured code.
  if (
    normalized.includes('FROM AUTHORITIES') &&
    normalized.includes('WHERE CODE = $1')
  ) {
    const authority = inMemoryStore.authorities.find(
      entry => entry.code === params[0]
    );

    return {
      rowCount: authority ? 1 : 0,
      rows: authority ? [{ id: authority.id }] : []
    };
  }

  // 12. Apply the report status and current-authority transition.
  if (normalized.startsWith('UPDATE REPORTS')) {
    const [status, assignedAuthorityId, reportId] = params;
    const report = inMemoryStore.reports.get(reportId);

    if (!report) {
      return { rowCount: 0, rows: [] };
    }

    report.status = status;
    if (assignedAuthorityId) {
      report.assigned_authority_id = assignedAuthorityId;
    }
    report.updated_at = new Date().toISOString();

    return {
      rowCount: 1,
      rows: [{
        id: report.id,
        tracking_code: report.tracking_code,
        status: report.status
      }]
    };
  }

  // 13. Insert workflow notifications.
  if (normalized.startsWith('INSERT INTO NOTIFICATIONS')) {
    const [user_id, report_id, title, message, type] = params;
    const notification = {
      id:
        'notification-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2, 7),
      user_id,
      report_id,
      title,
      message,
      type,
      is_read: false,
      created_at: new Date().toISOString()
    };

    inMemoryStore.notifications.push(notification);

    return {
      rowCount: 1,
      rows: [structuredClone(notification)]
    };
  }

  if (normalized.startsWith('INSERT INTO REPORT_IMAGES')) {
    const [report_id, storage_path, caption] = params;
    const image = {
      id:
        'report-image-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2, 7),
      report_id,
      image_url: storage_path,
      storage_path,
      caption: caption || null,
      created_at: new Date().toISOString()
    };

    inMemoryStore.reportImages.push(image);
    return {
      rowCount: 1,
      rows: [{
        id: image.id,
        storage_path: image.storage_path,
        caption: image.caption,
        created_at: image.created_at
      }]
    };
  }

  if (
    normalized.includes('FROM REPORT_IMAGES') &&
    normalized.includes('WHERE REPORT_ID = $1')
  ) {
    const images = inMemoryStore.reportImages
      .filter(image => image.report_id === params[0])
      .sort((left, right) => {
        const dateDifference =
          new Date(left.created_at) - new Date(right.created_at);
        return dateDifference || String(left.id).localeCompare(String(right.id));
      });

    if (normalized.startsWith('SELECT COUNT(*)')) {
      return {
        rowCount: 1,
        rows: [{ image_count: String(images.length) }]
      };
    }

    return {
      rowCount: images.length,
      rows: images.map(image => ({
        id: image.id,
        storage_path: image.storage_path,
        caption: image.caption,
        created_at: image.created_at
      }))
    };
  }

  if (normalized.startsWith('INSERT INTO INCIDENTS')) {
    const [
      tracking_code,
      reporter_user_id,
      incident_type,
      severity,
      title,
      description,
      latitude,
      longitude,
      location_description,
      block,
      occurrence_time
    ] = params;
    const incident = {
      id:
        'incident-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2, 7),
      tracking_code,
      reporter_user_id,
      incident_type,
      severity,
      title,
      description,
      latitude,
      longitude,
      location_description,
      block,
      occurrence_time,
      status: 'Reported',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    inMemoryStore.incidents.push(incident);
    return {
      rowCount: 1,
      rows: [{
        id: incident.id,
        tracking_code: incident.tracking_code,
        incident_type: incident.incident_type,
        severity: incident.severity,
        title: incident.title,
        description: incident.description,
        latitude: incident.latitude,
        longitude: incident.longitude,
        location_description: incident.location_description,
        block: incident.block,
        occurrence_time: incident.occurrence_time,
        status: incident.status,
        created_at: incident.created_at
      }]
    };
  }

  if (
    normalized.includes('FROM INCIDENTS') &&
    normalized.includes('WHERE REPORTER_USER_ID = $1')
  ) {
    const incidents = inMemoryStore.incidents
      .filter(incident => incident.reporter_user_id === params[0])
      .sort((left, right) =>
        new Date(right.created_at) - new Date(left.created_at)
      );
    return {
      rowCount: incidents.length,
      rows: incidents.map(incident => ({
        id: incident.id,
        tracking_code: incident.tracking_code,
        incident_type: incident.incident_type,
        severity: incident.severity,
        title: incident.title,
        description: incident.description,
        latitude: incident.latitude,
        longitude: incident.longitude,
        location_description: incident.location_description,
        block: incident.block,
        occurrence_time: incident.occurrence_time,
        status: incident.status,
        created_at: incident.created_at,
        updated_at: incident.updated_at
      }))
    };
  }

  if (
    normalized.includes('FROM HAZARD_ZONES') &&
    normalized.includes('WHERE IS_ACTIVE IS TRUE')
  ) {
    const now = Date.now();
    const zones = inMemoryStore.hazardZones
      .filter(zone =>
        zone.is_active === true &&
        (!zone.expires_at || new Date(zone.expires_at).getTime() > now)
      )
      .sort((left, right) =>
        new Date(right.created_at || 0) - new Date(left.created_at || 0)
      )
      .map(zone => ({
        id: zone.id,
        title: zone.title,
        hazard_type: zone.hazard_type,
        severity: zone.severity,
        description: zone.description,
        radius_meters: zone.radius_meters,
        center_latitude: zone.center_latitude,
        center_longitude: zone.center_longitude,
        polygon_geojson: zone.polygon_geojson,
        block: zone.block,
        expires_at: zone.expires_at || null,
        created_at: zone.created_at
      }));
    return { rowCount: zones.length, rows: structuredClone(zones) };
  }

  if (normalized.includes('FROM EMERGENCY_RESOURCES')) {
    const resources = inMemoryStore.emergencyResources
      .filter(resource =>
        resource.is_verified === true &&
        resource.verification_status === 'VERIFIED' &&
        (
          !normalized.includes('LOWER(CATEGORY)') ||
          ['fire_hydrant', 'water_hydrant', 'hydrant']
            .includes(String(resource.category).toLowerCase())
        )
      )
      .sort((left, right) =>
        String(left.name).localeCompare(String(right.name))
      )
      .map(resource => normalized.includes('SECONDARY_PHONE')
        ? {
            id: resource.id,
            name: resource.name,
            category: resource.category,
            address: resource.address,
            block: resource.block,
            contact_phone: resource.contact_phone,
            secondary_phone: resource.secondary_phone || null,
            latitude: resource.latitude,
            longitude: resource.longitude,
            operational_hours: resource.operational_hours,
            verification_status: resource.verification_status,
            last_inspected_at: resource.last_inspected_at || null
          }
        : {
            id: resource.id,
            name: resource.name,
            address: resource.address,
            block: resource.block,
            contact_phone: resource.contact_phone,
            latitude: resource.latitude,
            longitude: resource.longitude,
            operational_hours: resource.operational_hours,
            last_inspected_at: resource.last_inspected_at || null
          });
    return { rowCount: resources.length, rows: structuredClone(resources) };
  }

  // 14. Insert initial or subsequent report status history.
  if (normalized.startsWith('INSERT INTO REPORT_STATUS_HISTORY')) {
    let id;
    let report_id;
    let previous_status;
    let new_status;
    let changed_by_user_id;
    let change_reason;

    if (/ID\s*,\s*REPORT_ID\s*,\s*PREVIOUS_STATUS/.test(normalized)) {
      [
        id,
        report_id,
        previous_status,
        new_status,
        changed_by_user_id,
        change_reason
      ] = params;
    } else {
      [
        report_id,
        previous_status,
        new_status,
        changed_by_user_id,
        change_reason
      ] = params;
      id =
        'history-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2, 7);
    }

    if (!inMemoryStore.reports.has(report_id)) {
      const error = new Error('Referenced report does not exist');
      error.code = '23503';
      throw error;
    }

    if (!inMemoryStore.users.has(changed_by_user_id)) {
      const error = new Error('Status-history user does not exist');
      error.code = '23503';
      throw error;
    }

    const historyEntry = {
      id,
      report_id,
      previous_status: previous_status || null,
      new_status,
      changed_by_user_id,
      change_reason: change_reason || null,
      created_at: new Date().toISOString()
    };

    inMemoryStore.reportStatusHistory.push(historyEntry);

    return {
      rowCount: 1,
      rows: [structuredClone(historyEntry)]
    };
  }

  if (
    normalized.includes('FROM REPORTS R') &&
    normalized.includes('R.IS_ARCHIVED') &&
    normalized.includes('JOIN CATEGORIES C')
  ) {
    const reports = Array.from(inMemoryStore.reports.values())
      .filter(report => {
        const category = inMemoryStore.categories.find(
          entry => entry.id === report.category_id
        );
        return report.deleted_at == null &&
          report.is_archived !== true &&
          report.status !== 'Rejected' &&
          category?.is_active === true;
      })
      .sort((left, right) =>
        new Date(right.created_at || 0) - new Date(left.created_at || 0)
      )
      .map(report => {
        const category = inMemoryStore.categories.find(
          entry => entry.id === report.category_id
        );
        return {
          id: report.id,
          tracking_code: report.tracking_code,
          title: report.title,
          latitude: report.latitude,
          longitude: report.longitude,
          status: report.status,
          category_id: report.category_id,
          category_name: category.name,
          block: report.block
        };
      });

    return {
      rowCount: reports.length,
      rows: structuredClone(reports)
    };
  }

  // Retrieve a non-deleted report's owner, current authority and provenance marker.
  if (
    normalized.includes('FROM REPORTS R') &&
    normalized.includes('INITIAL_ASSIGNMENT_RECORDED') &&
    normalized.includes('WHERE R.ID = $1')
  ) {
    const report = inMemoryStore.reports.get(params[0]);
    if (!report || report.deleted_at) {
      return { rowCount: 0, rows: [] };
    }

    const currentAuthority = inMemoryStore.authorities.find(
      authority => authority.id === report.assigned_authority_id
    );

    return {
      rowCount: 1,
      rows: [{
        id: report.id,
        user_id: report.user_id,
        assigned_authority_id: report.assigned_authority_id || null,
        initial_assignment_recorded:
          report.initial_assignment_recorded === true,
        current_authority_code: currentAuthority?.code || null
      }]
    };
  }

  // 15. Retrieve a citizen-owned report's status history.
  if (
    normalized.includes('FROM REPORTS R') &&
    normalized.includes('LEFT JOIN REPORT_STATUS_HISTORY H')
  ) {
    const [reportId, userId] = params;
    const report = inMemoryStore.reports.get(reportId);

    if (
      !report ||
      report.user_id !== userId ||
      report.deleted_at
    ) {
      return {
        rowCount: 0,
        rows: []
      };
    }

    const history = inMemoryStore.reportStatusHistory
      .filter(entry => entry.report_id === reportId)
      .sort((left, right) => {
        const dateDifference =
          new Date(left.created_at) - new Date(right.created_at);
        return dateDifference || String(left.id).localeCompare(String(right.id));
      })
      .map(entry => ({
        history_id: entry.id,
        previous_status: entry.previous_status,
        new_status: entry.new_status,
        created_at: entry.created_at,
        reason: ['Rejected', 'Resolved'].includes(entry.new_status)
          ? entry.change_reason
          : null
      }));

    if (history.length === 0) {
      history.push({
        history_id: null,
        previous_status: null,
        new_status: null,
        created_at: null,
        reason: null
      });
    }

    return {
      rowCount: history.length,
      rows: structuredClone(history)
    };
  }

  // 16. Retrieve reports belonging to one citizen.
  if (
    normalized.includes('FROM REPORTS R') &&
    normalized.includes('WHERE R.USER_ID = $1')
  ) {
    const userId = params[0];

    const reports = Array.from(inMemoryStore.reports.values())
      .filter(report =>
        report.user_id === userId &&
        report.deleted_at === null
      )
      .sort((a, b) =>
        new Date(b.created_at) - new Date(a.created_at)
      )
      .map(report => {
        const category = inMemoryStore.categories.find(
          item => item.id === report.category_id
        );

        const authority = inMemoryStore.authorities.find(
          item => item.id === report.assigned_authority_id
        );

        return {
          ...structuredClone(report),
          category_name: category?.name || null,
          category_code: category?.code || null,
          authority_name: authority?.name || null
        };
      });

    return {
      rowCount: reports.length,
      rows: reports
    };
  }

  if (
    normalized.includes('FROM REPORTS WHERE ID = $1')
  ) {
    const report = inMemoryStore.reports.get(params[0]);
    const visibleReport =
      report &&
      !(
        normalized.includes('DELETED_AT IS NULL') &&
        report.deleted_at
      )
        ? structuredClone(report)
        : null;

    return {
      rowCount: visibleReport ? 1 : 0,
      rows: visibleReport ? [visibleReport] : []
    };
  }

  // 6. User roles insertion and assignment with trigger validation.
  if (normalized.startsWith('INSERT INTO USER_ROLES')) {
    const userId = params[0];

    // Respect the NOT EXISTS condition used by profile synchronisation.
    // An existing administrative role must never be replaced by CITIZEN.
    if (
      normalized.includes('NOT EXISTS') &&
      inMemoryStore.userRoles.has(userId)
    ) {
      return {
        rowCount: 0,
        rows: []
      };
    }

    let roleId = params[1];
    let authorityId = params[2] || null;

    // Handle:
    // INSERT INTO user_roles (user_id, role_id)
    // SELECT $1, id FROM roles WHERE name = 'CITIZEN'
    if (!roleId && normalized.includes('CITIZEN')) {
      const citizenRole = inMemoryStore.roles.find(
        role => role.name === 'CITIZEN'
      );

      roleId = citizenRole ? citizenRole.id : null;
      authorityId = null;
    }

    const roleObj = inMemoryStore.roles.find(
      role => role.id === roleId || role.name === roleId
    );

    if (!roleObj) {
      throw new Error(
        `Referenced role_id ${roleId} does not exist in roles table`
      );
    }

    const authObj = authorityId
      ? inMemoryStore.authorities.find(
          authority =>
            authority.id === authorityId ||
            authority.code === authorityId
        )
      : null;

    if (authorityId && !authObj) {
      throw new Error(
        `Referenced authority_id ${authorityId} does not exist in authorities table`
      );
    }

    const roleName = roleObj.name;
    const authorityCode = authObj ? authObj.code : null;

    // Simulate the database role-authority trigger.
    if (roleName === 'BWA_ADMIN') {
      if (!authorityId) {
        throw new Error(
          'BWA_ADMIN role must be assigned to an authority (BWA authority is required)'
        );
      }

      if (authorityCode !== 'BWA') {
        throw new Error(
          `Invalid authority mapping: BWA_ADMIN can only be assigned to the BWA authority (attempted: ${authorityCode})`
        );
      }
    } else if (roleName === 'DNCC_OFFICER') {
      if (!authorityId) {
        throw new Error(
          'DNCC_OFFICER role must be assigned to an authority (DNCC authority is required)'
        );
      }

      if (authorityCode !== 'DNCC') {
        throw new Error(
          `Invalid authority mapping: DNCC_OFFICER can only be assigned to the DNCC authority (attempted: ${authorityCode})`
        );
      }
    } else if (roleName === 'CITIZEN') {
      if (authorityId) {
        throw new Error(
          'Invalid authority mapping: CITIZEN role cannot be assigned to an administrative authority'
        );
      }
    } else if (roleName === 'PLATFORM_ADMIN') {
      if (authorityId) {
        throw new Error(
          'Invalid authority mapping: PLATFORM_ADMIN role has platform-level scope and cannot be assigned to a specific residential or municipal authority'
        );
      }
    }

    // Simulate migration 006:
    // One system role per user.
    const existingUserRole = inMemoryStore.userRoles.get(userId);

    if (existingUserRole) {
      const handlesUserIdConflict =
        /ON CONFLICT\s*(?:\(\s*USER_ID\s*\))?\s+DO NOTHING/.test(
          normalized
        );

      if (handlesUserIdConflict) {
        return {
          rowCount: 0,
          rows: []
        };
      }

      const error = new Error(
        'duplicate key value violates unique constraint "uq_user_roles_one_role_per_user"'
      );

      error.code = '23505';
      error.constraint = 'uq_user_roles_one_role_per_user';

      throw error;
    }

    const userRoleEntry = {
      id:
        'ur-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2, 6),

      user_id: userId,
      role_id: roleObj.id,
      authority_id: authObj ? authObj.id : null,
      assigned_at: new Date().toISOString()
    };

    inMemoryStore.userRoles.set(userId, userRoleEntry);

    return {
      rowCount: 1,
      rows: [userRoleEntry]
    };
  }

  // Unsupported SQL must be implemented before a feature relies on it.
  return {
    rowCount: 0,
    rows: []
  };
}

// -----------------------------------------------------------------------------
// CONNECTION HEALTH
// -----------------------------------------------------------------------------

/**
 * Verify that PostgreSQL is actually reachable.
 *
 * Pool initialization alone does not establish database connectivity.
 */
async function checkConnection() {
  if (!pool || !isDirectDbConnected) {
    return false;
  }

  try {
    await pool.query('SELECT 1');
    return true;
  } catch (err) {
    console.error(
      '[DB Health Check Failed]:',
      err.message
    );

    return false;
  }
}

// -----------------------------------------------------------------------------
// POOL SHUTDOWN
// -----------------------------------------------------------------------------

/**
 * Close the PostgreSQL connection pool.
 */
async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
    isDirectDbConnected = false;
  }
}

// -----------------------------------------------------------------------------
// MODULE EXPORTS
// -----------------------------------------------------------------------------

module.exports = {
  query,
  transaction,
  closePool,
  checkConnection,

  isConfigured: () =>
    Boolean(config.database.url) && !isTestMode,

  buildSslConfig,

  // Exposed for isolated tests only.
  _inMemoryStore: inMemoryStore
};
