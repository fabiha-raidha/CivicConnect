const request = require('supertest');
const express = require('express');
const app = require('../app');
const db = require('../src/config/db');
const config = require('../src/config/env');
const createJoseLoader = require('../src/utils/joseLoader');
const { setCustomJWKSResolver, requireAuthority } = require('../src/middleware/auth');

/**
 * Phase 2 Automated Test Suite
 * Tests Asymmetric JWKS Verification, RBAC Guards, Authority Separation,
 * Role Self-Selection Rejection, Profile Retrieval, and Audit Logging.
 */
async function runTests() {
  console.log('===============================================================');
  console.log(' CivicConnect Phase 2: Authentication & Security Test Suite');
  console.log('===============================================================\n');

  let passedCount = 0;
  let totalCount = 0;

  function assert(condition, testName) {
    totalCount++;
    if (condition) {
      console.log(`[PASS] Test ${totalCount}: ${testName}`);
      passedCount++;
    } else {
      console.error(`[FAIL] Test ${totalCount}: ${testName}`);
      throw new Error(`Assertion failed: ${testName}`);
    }
  }

  console.log('--- Group 0: jose Module Loader ---');
  let joseImportAttempts = 0;
  const loadedJoseModule = {};
  const retryingJoseLoader = createJoseLoader(() => {
    joseImportAttempts++;
    if (joseImportAttempts === 1) {
      return Promise.reject(new Error('simulated jose import failure'));
    }
    return Promise.resolve(loadedJoseModule);
  });

  let firstJoseImportFailed = false;
  try {
    await retryingJoseLoader();
  } catch {
    firstJoseImportFailed = true;
  }
  assert(firstJoseImportFailed, 'A failed jose import is reported to its caller');
  assert(
    await retryingJoseLoader() === loadedJoseModule && joseImportAttempts === 2,
    'A later jose load retries after an import failure'
  );
  assert(
    await retryingJoseLoader() === loadedJoseModule && joseImportAttempts === 2,
    'A successful jose import is cached'
  );

  // Public routes must work before the ESM-only jose package is needed.
  console.log('--- Group 1: Public Endpoints ---');
  const healthResponse = await request(app).get('/api/health');
  assert(healthResponse.status === 200, 'GET /api/health runs without authentication');

  const configResponse = await request(app).get('/api/config');
  assert(configResponse.status === 200, 'GET /api/config runs without authentication');
  assert(
    Object.keys(configResponse.body.data).sort().join(',') === 'supabasePublishableKey,supabaseUrl',
    'GET /api/config returns only the public Supabase configuration fields'
  );
  assert(
    configResponse.body.data.supabaseUrl === (config.supabase.url || null) &&
    configResponse.body.data.supabasePublishableKey === (config.supabase.publishableKey || null),
    'GET /api/config maps the Supabase environment configuration correctly'
  );

  const jose = await import('jose');

  // 1. Generate Asymmetric RSA Key Pair for Cryptographic Testing
  console.log('--- Setting up Asymmetric Key Pair (RS256) & Local JWKS ---');
  const keyPair = await jose.generateKeyPair('RS256');
  const publicJwk = await jose.exportJWK(keyPair.publicKey);
  publicJwk.kid = 'civic-test-key-2026';
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';

  const testJWKS = jose.createLocalJWKSet({ keys: [publicJwk] });
  setCustomJWKSResolver(testJWKS);
  console.log('Local JWKS Resolver configured with key ID:', publicJwk.kid);

  // Helper to create valid signed tokens
  async function createSignedToken({
  sub,
  email,
  expiresIn = '1h',
  issuer = config.supabase.issuer
}) {
  const signer = new jose.SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'civic-test-key-2026' })
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime(expiresIn);

  if (issuer) {
    signer.setIssuer(issuer);
  }

  return await signer.sign(keyPair.privateKey);
}

  // --------------------------------------------------------------------------
  // TEST 1: Unauthenticated request to protected endpoint returns 401
  // --------------------------------------------------------------------------
  console.log('\n--- Group 1: Token Presence & Signature Checks ---');
  const res1 = await request(app).get('/api/auth/me');
  assert(res1.status === 401 && res1.body.error?.code === 'UNAUTHORIZED', 'Unauthenticated request to GET /api/auth/me returns 401 Unauthorized');

  // --------------------------------------------------------------------------
  // TEST 2: Invalid / Corrupted JWT returns 401
  // --------------------------------------------------------------------------
  const res2 = await request(app)
    .get('/api/auth/me')
    .set('Authorization', 'Bearer invalid.bogus.token');
  assert(
    res2.status === 401 &&
    res2.body.error?.code === 'INVALID_TOKEN' &&
    res2.body.error?.message === 'Authentication token is invalid or expired.',
    'Malformed Bearer token returns a generic 401 without verifier details'
  );

  // --------------------------------------------------------------------------
  // TEST 3: Expired JWT returns 401
  // --------------------------------------------------------------------------
  const expiredToken = await new jose.SignJWT({ email: 'resident@bashundhara.com' })
    .setProtectedHeader({ alg: 'RS256', kid: 'civic-test-key-2026' })
    .setSubject('usr-expired-001')
    .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
    .setExpirationTime(Math.floor(Date.now() / 1000) - 60) // Expired 1 min ago
    .sign(keyPair.privateKey);

  const res3 = await request(app)
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${expiredToken}`);
  assert(res3.status === 401 && res3.body.error?.code === 'INVALID_TOKEN', 'Expired JWT signature is rejected with 401 Invalid Token');

  const unknownKeyToken = await new jose.SignJWT({ email: 'resident@bashundhara.com' })
    .setProtectedHeader({ alg: 'RS256', kid: 'unknown-test-key' })
    .setSubject('usr-unknown-key-001')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(keyPair.privateKey);
  const unknownKeyResponse = await request(app)
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${unknownKeyToken}`);
  assert(
    unknownKeyResponse.status === 401 && unknownKeyResponse.body.error?.code === 'INVALID_TOKEN',
    'JWTs without a matching JWKS key remain 401 Invalid Token'
  );

  const originalJwksUri = config.supabase.jwksUri;
  let jwksInitializationFailure;
  try {
    setCustomJWKSResolver(null);
    config.supabase.jwksUri = 'invalid-jwks-uri';
    const token = await createSignedToken({ sub: 'usr-jwks-init-001', email: 'resident@bashundhara.com' });
    jwksInitializationFailure = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
  } finally {
    config.supabase.jwksUri = originalJwksUri;
    setCustomJWKSResolver(testJWKS);
  }
  assert(
    jwksInitializationFailure.status === 503 &&
    jwksInitializationFailure.body.error?.code === 'AUTHENTICATION_UNAVAILABLE',
    'JWKS initialization failures return 503 Authentication Unavailable'
  );

  let jwksResolverFailure;
  try {
    setCustomJWKSResolver(async () => {
      throw new Error('simulated JWKS resolver failure');
    });
    const token = await createSignedToken({ sub: 'usr-jwks-fetch-001', email: 'resident@bashundhara.com' });
    jwksResolverFailure = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
  } finally {
    setCustomJWKSResolver(testJWKS);
  }
  assert(
    jwksResolverFailure.status === 503 &&
    jwksResolverFailure.body.error?.code === 'AUTHENTICATION_UNAVAILABLE',
    'JWKS resolver failures return 503 Authentication Unavailable'
  );

  // --------------------------------------------------------------------------
  // TEST 4: Citizen Registration & Profile Synchronization
  // --------------------------------------------------------------------------
  console.log('\n--- Group 2: Registration, Profile Sync & Role Enforcement ---');
  const citizenId = 'usr-citizen-1001';
  const citizenEmail = 'resident.tanvir@bashundhara.com';
  const citizenToken = await createSignedToken({ sub: citizenId, email: citizenEmail });

  const res4 = await request(app)
    .post('/api/auth/sync')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      full_name: 'Tanvir Ahmed',
      phone_number: '+8801711000000',
      residential_block: 'Block D',
      house_road_info: 'House 42, Road 7'
    });

  assert(res4.status === 200 && res4.body.success === true, 'Citizen profile syncs successfully with status 200');
  assert(res4.body.data.user.role === 'CITIZEN', 'Synchronized user is guaranteed the CITIZEN role');
  assert(res4.body.data.user.residentialBlock === 'Block D', 'Residential block is correctly recorded');

  // --------------------------------------------------------------------------
  // TEST 5: Reject Administrative Role Self-Selection
  // --------------------------------------------------------------------------
  const rogueUserId = 'usr-rogue-2001';
  const rogueToken = await createSignedToken({ sub: rogueUserId, email: 'rogue@bashundhara.com' });

  const res5 = await request(app)
    .post('/api/auth/sync')
    .set('Authorization', `Bearer ${rogueToken}`)
    .send({
      full_name: 'Malicious User',
      role: 'PLATFORM_ADMIN', // Attempting to self-elevate!
      residential_block: 'Block A'
    });

  assert(res5.status === 403 && res5.body.error?.code === 'FORBIDDEN_ROLE_SELF_SELECTION', 'Attempt to self-select administrative role (PLATFORM_ADMIN) is strictly rejected with 403 Forbidden');

  // --------------------------------------------------------------------------
  // TEST 6: Profile Retrieval (GET /api/auth/me)
  // --------------------------------------------------------------------------
  const res6 = await request(app)
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${citizenToken}`);

  assert(res6.status === 200, 'GET /api/auth/me returns 200 OK');
  assert(res6.body.data.user.email === citizenEmail, 'Verified profile returns correct email');
  assert(res6.body.data.user.role === 'CITIZEN', 'Verified profile returns CITIZEN role');

  const originalAuthDbQuery = db.query;
  db.query = async () => {
    throw new Error('simulated private database connection detail');
  };

  let authDatabaseFailure;
  try {
    authDatabaseFailure = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${citizenToken}`);
  } finally {
    db.query = originalAuthDbQuery;
  }

  assert(
    authDatabaseFailure.status === 503 &&
    authDatabaseFailure.body.error?.code === 'AUTHENTICATION_UNAVAILABLE' &&
    !JSON.stringify(authDatabaseFailure.body).includes('simulated private database connection detail'),
    'Authentication database failures return a generic 503 without exposing backend details'
  );

  // --------------------------------------------------------------------------
  // TEST 7: Citizen Access to Administrative Endpoints is Rejected (403)
  // --------------------------------------------------------------------------
  console.log('\n--- Group 3: RBAC & Authority Separation ---');
  const res7a = await request(app)
    .get('/api/auth/test/bwa-only')
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(res7a.status === 403 && res7a.body.error?.code === 'FORBIDDEN_ROLE', 'Citizen blocked from BWA Moderator endpoint with 403 Forbidden');

  const res7b = await request(app)
    .get('/api/auth/test/dncc-only')
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(res7b.status === 403 && res7b.body.error?.code === 'FORBIDDEN_ROLE', 'Citizen blocked from DNCC Officer endpoint with 403 Forbidden');

  const res7c = await request(app)
    .get('/api/auth/test/admin-only')
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(res7c.status === 403 && res7c.body.error?.code === 'FORBIDDEN_ROLE', 'Citizen blocked from Platform Admin endpoint with 403 Forbidden');

  // --------------------------------------------------------------------------
  // TEST 8: BWA Moderator vs. DNCC Officer Authority Separation
  // --------------------------------------------------------------------------
  const bwaOfficerId = 'usr-bwa-3001';
  const bwaToken = await createSignedToken({ sub: bwaOfficerId, email: 'moderator@bwa-bashundhara.org' });

  // Provision BWA Admin in DB store with BWA authority
  db._inMemoryStore.users.set(bwaOfficerId, {
    id: bwaOfficerId,
    email: 'moderator@bwa-bashundhara.org',
    full_name: 'BWA Moderator 1',
    residential_block: 'Block B',
    is_active: true
  });
  db._inMemoryStore.userRoles.set(bwaOfficerId, {
    id: 'ur-bwa-1',
    user_id: bwaOfficerId,
    role_id: '00000000-0000-0000-0000-000000000002', // BWA_ADMIN
    authority_id: '10000000-0000-0000-0000-000000000001' // BWA
  });

  const res8a = await request(app)
    .get('/api/auth/test/bwa-only')
    .set('Authorization', `Bearer ${bwaToken}`);
  assert(res8a.status === 200 && res8a.body.success === true, 'BWA Moderator successfully accesses BWA-only workspace');

  const res8b = await request(app)
    .get('/api/auth/test/dncc-only')
    .set('Authorization', `Bearer ${bwaToken}`);
  assert(res8b.status === 403, 'BWA Moderator is blocked from City Corporation (DNCC) operations with 403 Forbidden');

  // --------------------------------------------------------------------------
  // TEST 9: DNCC Officer Access & Isolation
  // --------------------------------------------------------------------------
  const dnccOfficerId = 'usr-dncc-4001';
  const dnccToken = await createSignedToken({ sub: dnccOfficerId, email: 'engineer@dncc.gov.bd' });

  // Provision DNCC Officer in DB store with DNCC authority
  db._inMemoryStore.users.set(dnccOfficerId, {
    id: dnccOfficerId,
    email: 'engineer@dncc.gov.bd',
    full_name: 'Engr. Kamal (DNCC)',
    residential_block: null,
    is_active: true
  });
  db._inMemoryStore.userRoles.set(dnccOfficerId, {
    id: 'ur-dncc-1',
    user_id: dnccOfficerId,
    role_id: '00000000-0000-0000-0000-000000000003', // DNCC_OFFICER
    authority_id: '10000000-0000-0000-0000-000000000002' // DNCC
  });

  const res9a = await request(app)
    .get('/api/auth/test/dncc-only')
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(res9a.status === 200 && res9a.body.success === true, 'DNCC Officer successfully accesses City Corporation workspace');

  const res9b = await request(app)
    .get('/api/auth/test/bwa-only')
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(res9b.status === 403, 'DNCC Officer is blocked from BWA internal moderation with 403 Forbidden');

  // DNCC access to unassigned / BWA-only complaints being rejected
  const unassignedReportId = 'rep-bwa-only-991';
  db._inMemoryStore.reports.set(unassignedReportId, {
    id: unassignedReportId,
    title: 'Damaged local bench',
    assigned_authority_id: '10000000-0000-0000-0000-000000000001' // BWA internal only!
  });

  const res9c = await request(app)
    .patch(`/api/auth/test/complaints/${unassignedReportId}/dncc-resolve`)
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(res9c.status === 403 && res9c.body.error?.code === 'FORBIDDEN_UNASSIGNED_COMPLAINT', 'DNCC Officer attempt to resolve an unassigned / BWA-only complaint is rejected with 403 Forbidden');

  // DNCC access to officially assigned complaint succeeds
  const assignedReportId = 'rep-dncc-assigned-992';
  db._inMemoryStore.reports.set(assignedReportId, {
    id: assignedReportId,
    title: 'Main road storm drain desiltation',
    assigned_authority_id: '10000000-0000-0000-0000-000000000002' // DNCC Authority!
  });

  const res9d = await request(app)
    .patch(`/api/auth/test/complaints/${assignedReportId}/dncc-resolve`)
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(res9d.status === 200 && res9d.body.success === true, 'DNCC Officer successfully manages complaint officially assigned to DNCC');

  // --------------------------------------------------------------------------
  // TEST 10: Direct Authority Guard Enforces Role and Jurisdiction Together
  // --------------------------------------------------------------------------
  console.log('\n--- Group 4: Direct Authority Guard Checks ---');
  function checkAuthority(user, expectedAuthority) {
    let allowed = false;
    let statusCode = 200;
    const req = { user };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json() {
        return this;
      }
    };

    requireAuthority(expectedAuthority)(req, res, () => {
      allowed = true;
    });

    return { allowed, statusCode };
  }

  assert(checkAuthority({ role: 'BWA_ADMIN', authorityCode: 'BWA' }, 'BWA').allowed, 'BWA_ADMIN with BWA authority passes BWA guard');
  assert(checkAuthority({ role: 'BWA_ADMIN', authorityCode: 'BWA' }, 'DNCC').statusCode === 403, 'BWA_ADMIN is denied by DNCC guard');
  assert(checkAuthority({ role: 'DNCC_OFFICER', authorityCode: 'DNCC' }, 'DNCC').allowed, 'DNCC_OFFICER with DNCC authority passes DNCC guard');
  assert(checkAuthority({ role: 'DNCC_OFFICER', authorityCode: 'DNCC' }, 'BWA').statusCode === 403, 'DNCC_OFFICER is denied by BWA guard');
  assert(checkAuthority({ role: 'PLATFORM_ADMIN', authorityCode: null }, 'BWA').statusCode === 403, 'PLATFORM_ADMIN cannot bypass BWA authority guard');
  assert(checkAuthority({ role: 'PLATFORM_ADMIN', authorityCode: null }, 'DNCC').statusCode === 403, 'PLATFORM_ADMIN cannot bypass DNCC authority guard');
  assert(checkAuthority({ role: 'CITIZEN', authorityCode: 'BWA' }, 'BWA').statusCode === 403, 'CITIZEN is denied even with an administrative authority value');
  assert(checkAuthority({ role: 'BWA_ADMIN', authorityCode: 'BWA' }, 'UNKNOWN').statusCode === 403, 'Unknown authority codes are denied');

  // --------------------------------------------------------------------------
  // TEST 11: Platform Administrator Boundary Check
  // --------------------------------------------------------------------------
  const adminId = 'usr-admin-5001';
  const adminToken = await createSignedToken({ sub: adminId, email: 'admin@civicconnect.org' });

  db._inMemoryStore.users.set(adminId, {
    id: adminId,
    email: 'admin@civicconnect.org',
    full_name: 'System Administrator',
    is_active: true
  });
  db._inMemoryStore.userRoles.set(adminId, {
    id: 'ur-admin-1',
    user_id: adminId,
    role_id: '00000000-0000-0000-0000-000000000004', // PLATFORM_ADMIN
    authority_id: null
  });

  const res10 = await request(app)
    .get('/api/auth/test/admin-only')
    .set('Authorization', `Bearer ${adminToken}`);
  assert(res10.status === 200 && res10.body.success === true, 'Platform Administrator successfully accesses admin control endpoints');

  // --------------------------------------------------------------------------
  // TEST 12: Audit Logging Failure Policy
  // --------------------------------------------------------------------------
  console.log('\n--- Group 5: Audit Trail Verification ---');
  const originalDbQuery = db.query;
  const auditFailureUserId = 'usr-audit-failure-6001';
  const auditFailureToken = await createSignedToken({
    sub: auditFailureUserId,
    email: 'audit-failure@bashundhara.com'
  });
  db.query = async (text, params) => {
    if (text.trim().toUpperCase().startsWith('INSERT INTO AUDIT_LOGS')) {
      throw new Error('simulated internal database detail');
    }
    return originalDbQuery(text, params);
  };

  let requiredAuditFailure;
  try {
    requiredAuditFailure = await request(app)
      .post('/api/auth/sync')
      .set('Authorization', `Bearer ${auditFailureToken}`)
      .send({ full_name: 'Audit Failure User', residential_block: 'Block A' });
  } finally {
    db.query = originalDbQuery;
  }

  assert(
    requiredAuditFailure.status === 503 &&
    requiredAuditFailure.body.error?.code === 'AUDIT_LOG_UNAVAILABLE' &&
    !JSON.stringify(requiredAuditFailure.body).includes('simulated internal database detail'),
    'Security-sensitive profile sync fails closed without exposing audit database details'
  );

  const profileAuditFailureQuery = db.query;
  db.query = async (text, params) => {
    if (text.trim().toUpperCase().startsWith('INSERT INTO AUDIT_LOGS')) {
      throw new Error('simulated ordinary audit failure');
    }
    return profileAuditFailureQuery(text, params);
  };

  let ordinaryAuditFailure;
  try {
    ordinaryAuditFailure = await request(app)
      .patch('/api/auth/profile')
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({ phone_number: '+8801700000000' });
  } finally {
    db.query = profileAuditFailureQuery;
  }

  assert(ordinaryAuditFailure.status === 200, 'Ordinary profile updates continue when best-effort audit logging fails');

  // --------------------------------------------------------------------------
  // TEST 13: Test Harness Routes Are Not Registered in Production
  // --------------------------------------------------------------------------
  const authRoutesPath = require.resolve('../src/routes/auth.routes');
  const previousProductionSetting = config.isProduction;
  let productionAuthRoutes;
  let productionApp;
  let productionTestRoutes;
  let productionAuthRoute;

  try {
    config.isProduction = true;
    delete require.cache[authRoutesPath];
    productionAuthRoutes = require(authRoutesPath);
    productionApp = express();
    productionApp.use('/api/auth', productionAuthRoutes);

    const testRequests = [
      request(productionApp).get('/api/auth/test/citizen-only'),
      request(productionApp).get('/api/auth/test/bwa-only'),
      request(productionApp).get('/api/auth/test/dncc-only'),
      request(productionApp).get('/api/auth/test/admin-only'),
      request(productionApp).patch('/api/auth/test/complaints/test-id/dncc-resolve')
    ];
    productionTestRoutes = await Promise.all(testRequests);
    productionAuthRoute = await request(productionApp).get('/api/auth/me');
  } finally {
    config.isProduction = previousProductionSetting;
    delete require.cache[authRoutesPath];
    require(authRoutesPath);
  }

  assert(productionTestRoutes.every((response) => response.status === 404), 'All test harness routes are unavailable in production');
  assert(productionAuthRoute.status === 401, 'Normal authenticated endpoints remain registered in production');

  // --------------------------------------------------------------------------
  // TEST 14: Immutable Audit Log Generation
  // --------------------------------------------------------------------------
  const auditEntries = db._inMemoryStore.auditLogs;
  assert(auditEntries.length >= 2, 'Audit records were automatically generated for sensitive events');
  const syncAudit = auditEntries.find(e => e.action === 'USER_PROFILE_SYNCED');
  assert(syncAudit && syncAudit.user_id === citizenId, 'Audit log correctly attributes actor user_id to verified citizen');

  const securityAudit = auditEntries.find(e => e.action === 'SECURITY_ALERT_ROLE_SELF_SELECTION_REJECTED');
  assert(securityAudit && securityAudit.user_id === rogueUserId, 'Audit log captures security alert for rejected role self-selection');

  // --------------------------------------------------------------------------
  // TEST 15: Health Endpoint Reporting
  // --------------------------------------------------------------------------
  console.log('\n--- Group 6: Health & Diagnostic Status ---');
  const res12 = await request(app).get('/api/health');
  assert(res12.status === 200, 'GET /api/health returns 200 OK');
  assert(res12.body.data.geoRestriction.enforced === false, 'Health check truthfully reports geographic enforcement is false/disabled');
  assert(res12.body.data.geoRestriction.status.includes('Pending'), 'Health check reports boundary polygon status as Pending');

  // --------------------------------------------------------------------------
  // Group 6: Database-Level Exact Role-Authority Mapping Trigger Tests
  // --------------------------------------------------------------------------
  console.log('\n--- Group 6: Database-Level Role-Authority Mapping Trigger Tests ---');

  const bwaRoleId = '00000000-0000-0000-0000-000000000002';
  const dnccRoleId = '00000000-0000-0000-0000-000000000003';
  const citizenRoleId = '00000000-0000-0000-0000-000000000001';
  const adminRoleId = '00000000-0000-0000-0000-000000000004';

  const bwaAuthId = '10000000-0000-0000-0000-000000000001';
  const dnccAuthId = '10000000-0000-0000-0000-000000000002';

  // Test 27: Attempt BWA_ADMIN assigned to DNCC (Must be rejected at DB level)
  let test27Failed = false;
  try {
    await db.query('INSERT INTO user_roles (user_id, role_id, authority_id) VALUES ($1, $2, $3)', [
      'usr-invalid-map-1',
      bwaRoleId,
      dnccAuthId
    ]);
  } catch (err) {
    test27Failed = true;
    assert(err.message.includes('Invalid authority mapping') && err.message.includes('BWA_ADMIN'), 'DB Trigger rejects BWA_ADMIN assigned to DNCC authority');
  }
  assert(test27Failed, 'DB Trigger prevents BWA_ADMIN from being assigned to DNCC authority');

  // Test 28: Attempt DNCC_OFFICER assigned to BWA (Must be rejected at DB level)
  let test28Failed = false;
  try {
    await db.query('INSERT INTO user_roles (user_id, role_id, authority_id) VALUES ($1, $2, $3)', [
      'usr-invalid-map-2',
      dnccRoleId,
      bwaAuthId
    ]);
  } catch (err) {
    test28Failed = true;
    assert(err.message.includes('Invalid authority mapping') && err.message.includes('DNCC_OFFICER'), 'DB Trigger rejects DNCC_OFFICER assigned to BWA authority');
  }
  assert(test28Failed, 'DB Trigger prevents DNCC_OFFICER from being assigned to BWA authority');

  // Test 29: Attempt CITIZEN assigned administrative authority (Must be rejected at DB level)
  let test29Failed = false;
  try {
    await db.query('INSERT INTO user_roles (user_id, role_id, authority_id) VALUES ($1, $2, $3)', [
      'usr-invalid-map-3',
      citizenRoleId,
      bwaAuthId
    ]);
  } catch (err) {
    test29Failed = true;
    assert(err.message.includes('CITIZEN role cannot be assigned to an administrative authority'), 'DB Trigger rejects CITIZEN assigned to an administrative authority');
  }
  assert(test29Failed, 'DB Trigger prevents CITIZEN from receiving administrative authority');

  // Test 30: Attempt PLATFORM_ADMIN assigned an ordinary authority (Must be rejected at DB level)
  let test30Failed = false;
  try {
    await db.query('INSERT INTO user_roles (user_id, role_id, authority_id) VALUES ($1, $2, $3)', [
      'usr-invalid-map-4',
      adminRoleId,
      dnccAuthId
    ]);
  } catch (err) {
    test30Failed = true;
    assert(err.message.includes('PLATFORM_ADMIN role has platform-level scope'), 'DB Trigger rejects PLATFORM_ADMIN assigned to municipal authority');
  }
  assert(test30Failed, 'DB Trigger prevents PLATFORM_ADMIN from receiving municipal authority');

  // Test 31: Valid BWA_ADMIN assigned to BWA authority (Must succeed)
  const res31 = await db.query('INSERT INTO user_roles (user_id, role_id, authority_id) VALUES ($1, $2, $3)', [
    'usr-valid-bwa-1',
    bwaRoleId,
    bwaAuthId
  ]);
  assert(res31.rowCount === 1, 'DB Trigger permits valid BWA_ADMIN assigned to BWA authority');

  // Test 32: Valid DNCC_OFFICER assigned to DNCC authority (Must succeed)
  const res32 = await db.query('INSERT INTO user_roles (user_id, role_id, authority_id) VALUES ($1, $2, $3)', [
    'usr-valid-dncc-1',
    dnccRoleId,
    dnccAuthId
  ]);
  assert(res32.rowCount === 1, 'DB Trigger permits valid DNCC_OFFICER assigned to DNCC authority');

  console.log('\n===============================================================');
  console.log(` ALL ${passedCount}/${totalCount} PHASE 2 AUTHENTICATION & SECURITY TESTS PASSED!`);
  console.log('===============================================================\n');
}

runTests().catch((err) => {
  console.error('\n[FATAL TEST RUN ERROR]:', err);
  process.exit(1);
});
