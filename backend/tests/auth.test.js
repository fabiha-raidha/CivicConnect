const request = require('supertest');
const express = require('express');
const pg = require('pg');
const app = require('../app');
const db = require('../src/config/db');
const ReportService = require('../src/services/report.service');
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

  console.log('--- Group 0: PostgreSQL TLS Configuration ---');
  const dbModulePath = require.resolve('../src/config/db');
  const originalDbModule = require.cache[dbModulePath];
  const originalPool = pg.Pool;
  const originalDatabase = { ...config.database };
  const originalNodeEnv = config.nodeEnv;
  const originalIsProduction = config.isProduction;
  let capturedPoolOptions;

  class CapturingPool {
    constructor(options) {
      capturedPoolOptions = options;
    }

    on() {}
  }

  try {
    pg.Pool = CapturingPool;
    config.nodeEnv = 'production';
    config.isProduction = true;
    Object.assign(config.database, {
      url: 'postgresql://fixture:placeholder@db.example.invalid:5432/civicconnect?ssl=true&sslcert=%2Fignored-cert&sslkey=%2Fignored-key&sslmode=require&sslrootcert=%2Fnot-read-by-pg&uselibpqcompat=true&application_name=civicconnect',
      sslCaCert: '-----BEGIN CERTIFICATE-----\\nRkFLRQ==\\n-----END CERTIFICATE-----',
      sslCaPath: null
    });

    delete require.cache[dbModulePath];
    require('../src/config/db');

    const ConnectionParameters = require('pg/lib/connection-parameters');
    const effectiveConnectionParameters = new ConnectionParameters(capturedPoolOptions);
    const connectionParameters = new URL(capturedPoolOptions.connectionString).searchParams;
    assert(
      ['ssl', 'sslcert', 'sslkey', 'sslmode', 'sslrootcert']
        .every(parameter => !connectionParameters.has(parameter)),
      'SSL URL parameters cannot replace the explicit application SSL configuration'
    );
    assert(
      effectiveConnectionParameters.host === 'db.example.invalid' &&
      effectiveConnectionParameters.database === 'civicconnect' &&
      effectiveConnectionParameters.user === 'fixture' &&
      effectiveConnectionParameters.password === 'placeholder' &&
      effectiveConnectionParameters.application_name === 'civicconnect',
      'Non-SSL connection parameters remain intact'
    );
    assert(
      connectionParameters.get('uselibpqcompat') === 'true',
      'The pg-connection-string compatibility parameter is preserved'
    );
    assert(
      capturedPoolOptions.ssl.ca === '-----BEGIN CERTIFICATE-----\nRkFLRQ==\n-----END CERTIFICATE-----' &&
      effectiveConnectionParameters.ssl.ca === capturedPoolOptions.ssl.ca,
      'SSL URL parameters do not override the explicit CA configuration'
    );
    assert(
      capturedPoolOptions.ssl.rejectUnauthorized === true &&
      effectiveConnectionParameters.ssl.rejectUnauthorized === true,
      'Certificate verification remains strict'
    );
    assert(
      !capturedPoolOptions.ssl.checkServerIdentity &&
      !effectiveConnectionParameters.ssl.checkServerIdentity,
      'Hostname verification remains enabled'
    );
  } finally {
    delete require.cache[dbModulePath];
    if (originalDbModule) {
      require.cache[dbModulePath] = originalDbModule;
    }
    pg.Pool = originalPool;
    Object.assign(config.database, originalDatabase);
    config.nodeEnv = originalNodeEnv;
    config.isProduction = originalIsProduction;
  }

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
  issuer = config.supabase.issuer,
  audience = 'authenticated'
}) {
  const signer = new jose.SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'civic-test-key-2026' })
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime(expiresIn);
  if (issuer) {
  signer.setIssuer(issuer);
}

  if (audience !== null) {
  signer.setAudience(audience);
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

  // Reject a correctly signed token with the wrong audience.
const wrongAudienceToken = await createSignedToken({
  sub: 'usr-wrong-audience-001',
  email: 'wrong-audience@example.com',
  audience: 'some-other-service'
});

const wrongAudienceResponse = await request(app)
  .get('/api/auth/me')
  .set('Authorization', `Bearer ${wrongAudienceToken}`);

assert(
  wrongAudienceResponse.status === 401 &&
  wrongAudienceResponse.body.error?.code === 'INVALID_TOKEN',
  'JWT with an incorrect audience is rejected'
);

// Reject a correctly signed token without an audience claim.
const missingAudienceToken = await createSignedToken({
  sub: 'usr-missing-audience-001',
  email: 'missing-audience@example.com',
  audience: null
});

const missingAudienceResponse = await request(app)
  .get('/api/auth/me')
  .set('Authorization', `Bearer ${missingAudienceToken}`);

assert(
  missingAudienceResponse.status === 401 &&
  missingAudienceResponse.body.error?.code === 'INVALID_TOKEN',
  'JWT without an audience claim is rejected'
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

  const citizenBwaQueue = await request(app)
    .get('/api/reports/bwa/queue')
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(
    citizenBwaQueue.status === 403,
    'Citizen is blocked from the BWA report queue'
  );

  const citizenDnccQueue = await request(app)
    .get('/api/reports/dncc/queue')
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(
    citizenDnccQueue.status === 403,
    'Citizen is blocked from the DNCC report queue'
  );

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

    // Regression: profile sync must preserve an existing BWA administrator role.
  const res8sync = await request(app)
    .post('/api/auth/sync')
    .set('Authorization', `Bearer ${bwaToken}`)
    .send({
      full_name: 'BWA Moderator 1 Updated',
      residential_block: 'Block B'
    });

  assert(
    res8sync.status === 200 &&
    res8sync.body.data?.user?.role === 'BWA_ADMIN' &&
    res8sync.body.data?.user?.authority?.code === 'BWA',
    'BWA profile sync preserves BWA_ADMIN role and BWA authority'
  );

  assert(
    db._inMemoryStore.userRoles.get(bwaOfficerId)?.role_id === '00000000-0000-0000-0000-000000000002' &&
    db._inMemoryStore.userRoles.get(bwaOfficerId)?.authority_id === '10000000-0000-0000-0000-000000000001',
    'BWA profile sync does not overwrite the existing database role assignment'
  );

  const res8a = await request(app)
    .get('/api/auth/test/bwa-only')
    .set('Authorization', `Bearer ${bwaToken}`);
  assert(res8a.status === 200 && res8a.body.success === true, 'BWA Moderator successfully accesses BWA-only workspace');

  const res8b = await request(app)
    .get('/api/auth/test/dncc-only')
    .set('Authorization', `Bearer ${bwaToken}`);
  assert(res8b.status === 403, 'BWA Moderator is blocked from City Corporation (DNCC) operations with 403 Forbidden');

  const bwaDnccQueue = await request(app)
    .get('/api/reports/dncc/queue')
    .set('Authorization', `Bearer ${bwaToken}`);
  assert(
    bwaDnccQueue.status === 403,
    'BWA Moderator is blocked from the DNCC report queue'
  );

  const malformedBwaReportId = await request(app)
    .patch('/api/reports/bwa/not-a-uuid/verify')
    .set('Authorization', `Bearer ${bwaToken}`);
  assert(
    malformedBwaReportId.status === 400 &&
    malformedBwaReportId.body.error?.code === 'INVALID_REPORT_ID',
    'BWA mutation routes reject malformed report UUIDs'
  );

  const missingBwaRejectionReason = await request(app)
    .patch('/api/reports/bwa/00000000-0000-0000-0000-000000000001/reject')
    .set('Authorization', `Bearer ${bwaToken}`)
    .send({ rejection_reason: '  ' });
  assert(
    missingBwaRejectionReason.status === 400 &&
    missingBwaRejectionReason.body.error?.code === 'INVALID_REJECTION_REASON',
    'BWA rejection requires a meaningful reason'
  );

  const missingBwaEscalationReason = await request(app)
    .post('/api/reports/bwa/00000000-0000-0000-0000-000000000001/escalate')
    .set('Authorization', `Bearer ${bwaToken}`)
    .send({ reason: 'short' });
  assert(
    missingBwaEscalationReason.status === 400 &&
    missingBwaEscalationReason.body.error?.code === 'INVALID_REASON',
    'BWA escalation requires a meaningful reason'
  );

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

    // Regression: profile sync must preserve an existing DNCC officer role.
  const res9sync = await request(app)
    .post('/api/auth/sync')
    .set('Authorization', `Bearer ${dnccToken}`)
    .send({
      full_name: 'Engr. Kamal (DNCC) Updated'
    });

  assert(
    res9sync.status === 200 &&
    res9sync.body.data?.user?.role === 'DNCC_OFFICER' &&
    res9sync.body.data?.user?.authority?.code === 'DNCC',
    'DNCC profile sync preserves DNCC_OFFICER role and DNCC authority'
  );

  assert(
    db._inMemoryStore.userRoles.get(dnccOfficerId)?.role_id === '00000000-0000-0000-0000-000000000003' &&
    db._inMemoryStore.userRoles.get(dnccOfficerId)?.authority_id === '10000000-0000-0000-0000-000000000002',
    'DNCC profile sync does not overwrite the existing database role assignment'
  );

  const res9a = await request(app)
    .get('/api/auth/test/dncc-only')
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(res9a.status === 200 && res9a.body.success === true, 'DNCC Officer successfully accesses City Corporation workspace');

  const res9b = await request(app)
    .get('/api/auth/test/bwa-only')
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(res9b.status === 403, 'DNCC Officer is blocked from BWA internal moderation with 403 Forbidden');

  const dnccBwaQueue = await request(app)
    .get('/api/reports/bwa/queue')
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(
    dnccBwaQueue.status === 403,
    'DNCC Officer is blocked from the BWA report queue'
  );

  const malformedDnccReportId = await request(app)
    .patch('/api/reports/dncc/not-a-uuid/resolve')
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(
    malformedDnccReportId.status === 400 &&
    malformedDnccReportId.body.error?.code === 'INVALID_REPORT_ID',
    'DNCC mutation routes reject malformed report UUIDs'
  );

  const missingDnccResolutionNote = await request(app)
    .patch('/api/reports/dncc/00000000-0000-0000-0000-000000000001/resolve')
    .set('Authorization', `Bearer ${dnccToken}`)
    .send({ resolution_note: 'Short' });
  assert(
    missingDnccResolutionNote.status === 400 &&
    missingDnccResolutionNote.body.error?.code === 'INVALID_RESOLUTION_NOTE',
    'DNCC resolution requires a meaningful resolution note'
  );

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
    // Test 33: First role assignment succeeds
  const res33 = await db.query(
    'INSERT INTO user_roles (user_id, role_id, authority_id) VALUES ($1, $2, $3)',
    ['usr-one-role-test', citizenRoleId, null]
  );

  assert(
    res33.rowCount === 1,
    'First system role assignment succeeds'
  );

  // Test 34: A second, different role for the same user is rejected
  let test34Rejected = false;

  try {
    await db.query(
      'INSERT INTO user_roles (user_id, role_id, authority_id) VALUES ($1, $2, $3)',
      ['usr-one-role-test', bwaRoleId, bwaAuthId]
    );
  } catch (err) {
    test34Rejected = true;

    assert(
      err.code === '23505',
      'Second role assignment returns PostgreSQL unique-violation code'
    );

    assert(
      err.constraint === 'uq_user_roles_one_role_per_user',
      'Unique violation identifies the one-role-per-user constraint'
    );
  }

  assert(
    test34Rejected,
    'A user cannot receive a second, different system role'
  );

  // Test 35: Rejected assignment does not replace the original role
  const retainedRole = db._inMemoryStore.userRoles.get('usr-one-role-test');

  assert(
    retainedRole && retainedRole.role_id === citizenRoleId,
    'Original CITIZEN role remains unchanged after rejected assignment'
  );


  // --------------------------------------------------------------------------
  // GROUP 7: CITIZEN REPORT SUBMISSION & OWNERSHIP
  // --------------------------------------------------------------------------
  console.log('\n--- Group 7: Citizen Report Submission & Ownership ---');

  const reportCategoryId = '20000000-0000-0000-0000-000000000001';
  const roadCategoryId = '20000000-0000-0000-0000-000000000002';
  const bwaAuthorityId = '10000000-0000-0000-0000-000000000001';
  const dnccAuthorityId = '10000000-0000-0000-0000-000000000002';

  const reportPayload = {
    category_id: reportCategoryId,
    title: 'Garbage accumulation near community entrance',
    description: 'Garbage has accumulated near the entrance and needs collection.',
    latitude: 23.8103,
    longitude: 90.4125,
    location_description: 'Near the main community entrance',
    block: 'Block D'
  };

  // Test 77: Report categories require authentication.
  const reportCategoriesUnauthenticated = await request(app)
    .get('/api/reports/categories');

  assert(
    reportCategoriesUnauthenticated.status === 401,
    'Unauthenticated users cannot retrieve report categories'
  );

  // Test 78: Authenticated citizens can retrieve active categories.
  const reportCategoriesResponse = await request(app)
    .get('/api/reports/categories')
    .set('Authorization', `Bearer ${citizenToken}`);

  assert(
    reportCategoriesResponse.status === 200 &&
    reportCategoriesResponse.body.success === true,
    'Authenticated citizen retrieves report categories successfully'
  );

  assert(
    reportCategoriesResponse.body.data.categories.length === 6,
    'Category endpoint returns all six active report categories'
  );

  assert(
    reportCategoriesResponse.body.data.categories.every(
      category => category.id && category.name && category.code
    ),
    'Every returned report category contains its identifying fields'
  );

  // Test 79: Successful report submission.
  const reportsBeforeSubmission = db._inMemoryStore.reports.size;
  const historyBeforeSubmission = db._inMemoryStore.reportStatusHistory.length;
  const assignmentsBeforeSubmission = db._inMemoryStore.assignments.length;
  const auditBeforeSubmission = db._inMemoryStore.auditLogs.length;

  const reportResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...reportPayload,
      // A client-supplied owner must never override the authenticated user.
      user_id: 'usr-rogue-2001'
    });

  assert(
    reportResponse.status === 201 &&
    reportResponse.body.success === true,
    'Citizen successfully submits a community report with status 201'
  );

  const createdReport = reportResponse.body.data.report;

  assert(
    typeof createdReport.id === 'string' &&
    createdReport.id.length > 0,
    'Created report receives a unique report ID'
  );

  assert(
    /^CC-\d{8}-[A-F0-9]{8}$/.test(createdReport.tracking_code),
    'Created report receives a correctly formatted tracking code'
  );

  assert(
    createdReport.user_id === citizenId,
    'Report ownership is assigned from the verified JWT, not the request body'
  );

  assert(
    createdReport.category_id === reportCategoryId &&
    createdReport.category_code === 'WASTE_MGMT',
    'Report is associated with the selected category'
  );

  assert(
    createdReport.assigned_authority_id === dnccAuthorityId,
    'Report is assigned to the category default authority'
  );

  assert(
    createdReport.initial_assignment_recorded === true,
    'New report records that its initial assignment history was created'
  );

  const initialAssignment = db._inMemoryStore.assignments.find(
    assignment => assignment.report_id === createdReport.id
  );
  assert(
    initialAssignment &&
    initialAssignment.from_authority_id === null &&
    initialAssignment.to_authority_id === dnccAuthorityId &&
    initialAssignment.status === 'AUTO_ASSIGNED',
    'New report creates one AUTO_ASSIGNED root assignment to its default authority'
  );
  assert(
    initialAssignment &&
    initialAssignment.assigned_by_user_id === null &&
    initialAssignment.responded_at === null &&
    initialAssignment.superseded_at === null,
    'Automatic assignment has no human actor, response, or supersession timestamp'
  );
  assert(
    db._inMemoryStore.assignments.length === assignmentsBeforeSubmission + 1,
    'Successful report submission creates exactly one initial assignment'
  );

  assert(
    createdReport.status === 'Submitted' &&
    createdReport.priority === 'Medium',
    'New report receives the expected initial status and priority'
  );

  assert(
    createdReport.block === 'Block D' &&
    Number(createdReport.latitude) === reportPayload.latitude &&
    Number(createdReport.longitude) === reportPayload.longitude,
    'Report preserves the submitted incident location'
  );

  assert(
    db._inMemoryStore.reports.size === reportsBeforeSubmission + 1,
    'Successful submission creates exactly one report record'
  );

  // Test 80: Initial status-history record.
  const initialHistory = db._inMemoryStore.reportStatusHistory.find(
    entry => entry.report_id === createdReport.id
  );

  assert(
    Boolean(initialHistory),
    'Report submission creates an initial status-history record'
  );

  assert(
    initialHistory &&
    initialHistory.previous_status === null &&
    initialHistory.new_status === 'Submitted' &&
    initialHistory.changed_by_user_id === citizenId,
    'Initial status history records the correct status transition and actor'
  );

  assert(
    db._inMemoryStore.reportStatusHistory.length === historyBeforeSubmission + 1,
    'Successful submission creates exactly one initial history entry'
  );

  // Active categories without a valid default authority must fail closed.
  const routingCategory = db._inMemoryStore.categories.find(
    category => category.id === reportCategoryId
  );
  const originalDefaultAuthorityId = routingCategory.default_authority_id;
  const assignmentConfigurationReportCount =
    db._inMemoryStore.reports.size;
  const assignmentConfigurationHistoryCount =
    db._inMemoryStore.reportStatusHistory.length;
  const assignmentConfigurationAssignmentCount =
    db._inMemoryStore.assignments.length;
  const assignmentConfigurationAuditCount =
    db._inMemoryStore.auditLogs.length;
  const invalidDefaultAuthorities = [
    null,
    '10000000-0000-0000-0000-000000000999'
  ];

  try {
    for (const invalidDefaultAuthorityId of invalidDefaultAuthorities) {
      const categoryToMisconfigure =
        db._inMemoryStore.categories.find(
          category => category.id === reportCategoryId
        );
      categoryToMisconfigure.default_authority_id =
        invalidDefaultAuthorityId;

      let configurationError;
      try {
        await ReportService.createReport({
          userId: citizenId,
          reportData: reportPayload,
          req: null
        });
      } catch (error) {
        configurationError = error;
      }

      assert(
        configurationError &&
        configurationError.code ===
          'CATEGORY_AUTHORITY_CONFIGURATION_ERROR' &&
        configurationError.statusCode === 500,
        'Missing or invalid category authority produces a clear server configuration error'
      );
      assert(
        db._inMemoryStore.reports.size ===
          assignmentConfigurationReportCount &&
        db._inMemoryStore.reportStatusHistory.length ===
          assignmentConfigurationHistoryCount &&
        db._inMemoryStore.assignments.length ===
          assignmentConfigurationAssignmentCount &&
        db._inMemoryStore.auditLogs.length ===
          assignmentConfigurationAuditCount,
        'Invalid category authority leaves no partial report transaction writes'
      );
    }
  } finally {
    db._inMemoryStore.categories.find(
      category => category.id === reportCategoryId
    ).default_authority_id = originalDefaultAuthorityId;
  }

  // An assignment insert failure must roll back every earlier report write.
  const reportsBeforeAssignmentFailure = db._inMemoryStore.reports.size;
  const historyBeforeAssignmentFailure =
    db._inMemoryStore.reportStatusHistory.length;
  const assignmentsBeforeAssignmentFailure =
    db._inMemoryStore.assignments.length;
  const auditsBeforeAssignmentFailure =
    db._inMemoryStore.auditLogs.length;
  const transactionBeforeAssignmentFailure = db.transaction;

  db.transaction = async (callback) => {
    return transactionBeforeAssignmentFailure((client) => {
      const failingClient = {
        query: async (text, params = []) => {
          if (
            text.trim().toUpperCase().startsWith('INSERT INTO ASSIGNMENTS')
          ) {
            throw new Error('simulated initial assignment insert failure');
          }

          return client.query(text, params);
        }
      };

      return callback(failingClient);
    });
  };

  let assignmentInsertFailure;
  try {
    await ReportService.createReport({
      userId: citizenId,
      reportData: {
        ...reportPayload,
        title: 'Report must roll back when initial assignment insertion fails'
      },
      req: null
    });
  } catch (error) {
    assignmentInsertFailure = error;
  } finally {
    db.transaction = transactionBeforeAssignmentFailure;
  }

  assert(
    assignmentInsertFailure &&
    assignmentInsertFailure.message ===
      'simulated initial assignment insert failure',
    'Initial assignment insertion failure is surfaced to the caller'
  );
  assert(
    db._inMemoryStore.reports.size === reportsBeforeAssignmentFailure &&
    db._inMemoryStore.reportStatusHistory.length ===
      historyBeforeAssignmentFailure &&
    db._inMemoryStore.assignments.length ===
      assignmentsBeforeAssignmentFailure &&
    db._inMemoryStore.auditLogs.length === auditsBeforeAssignmentFailure,
    'Initial assignment insertion failure rolls back report, status history, assignment, and audit writes'
  );

  // Test 81: Required audit record.
  const reportAudit = db._inMemoryStore.auditLogs.find(
    entry =>
      entry.action === 'REPORT_CREATED' &&
      entry.entity_id === createdReport.id
  );

  assert(
    Boolean(reportAudit),
    'Successful report submission generates a REPORT_CREATED audit record'
  );

  assert(
    reportAudit &&
    reportAudit.user_id === citizenId &&
    reportAudit.entity_type === 'REPORTS',
    'Report audit record correctly identifies the verified actor and entity'
  );

  assert(
    db._inMemoryStore.auditLogs.length === auditBeforeSubmission + 1,
    'Successful report submission generates exactly one audit record'
  );

  // Test 82: Citizen can retrieve their own reports.
  const myReportsResponse = await request(app)
    .get('/api/reports/my')
    .set('Authorization', `Bearer ${citizenToken}`);

  assert(
    myReportsResponse.status === 200 &&
    myReportsResponse.body.success === true,
    'Citizen retrieves their own reports successfully'
  );

  assert(
    myReportsResponse.body.data.reports.some(
      report => report.id === createdReport.id
    ),
    'Citizen report list includes the newly submitted report'
  );

  assert(
    myReportsResponse.body.data.count ===
      myReportsResponse.body.data.reports.length,
    'My Reports response count matches the returned report list'
  );

  // Test 83: Query parameters cannot change report ownership filtering.
  const spoofedReportsResponse = await request(app)
    .get('/api/reports/my?user_id=usr-rogue-2001')
    .set('Authorization', `Bearer ${citizenToken}`);

  assert(
    spoofedReportsResponse.status === 200 &&
    spoofedReportsResponse.body.data.reports.every(
      report => report.user_id === citizenId
    ),
    'My Reports ignores client-supplied user IDs and uses the authenticated identity'
  );

  // Test 84: A second citizen cannot see the first citizen's reports.
  const secondCitizenId = 'usr-citizen-report-2002';
  const secondCitizenEmail = 'second.resident@bashundhara.com';

  const secondCitizenToken = await createSignedToken({
    sub: secondCitizenId,
    email: secondCitizenEmail
  });

  const secondCitizenSync = await request(app)
    .post('/api/auth/sync')
    .set('Authorization', `Bearer ${secondCitizenToken}`)
    .send({
      full_name: 'Second Test Resident',
      phone_number: '+8801711000002',
      residential_block: 'Block F',
      house_road_info: 'House 20, Road 3'
    });

  assert(
    secondCitizenSync.status === 200,
    'Second citizen profile synchronizes successfully'
  );

  // Submit a report as the second citizen.
  const secondCitizenReportResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${secondCitizenToken}`)
    .send({
      ...reportPayload,
      category_id: roadCategoryId,
      title: 'Damaged road surface near Block F',
      block: 'Block F'
    });

  assert(
    secondCitizenReportResponse.status === 201,
    'Second citizen can submit an independent report'
  );

  const secondCitizenReport =
    secondCitizenReportResponse.body.data.report;

  assert(
    secondCitizenReport.user_id === secondCitizenId,
    'Second citizen report is assigned to the second citizen'
  );

  // Escalation supersedes the current BWA row without changing its timestamps.
  const reportForEscalation = db._inMemoryStore.reports.get(
    secondCitizenReport.id
  );
  reportForEscalation.status = 'Verified';
  const bwaInitialAssignment = db._inMemoryStore.assignments.find(
    assignment => assignment.report_id === secondCitizenReport.id
  );
  const originalAssignedAt = bwaInitialAssignment.assigned_at;
  const originalRespondedAt = bwaInitialAssignment.responded_at;

  const escalatedReport = await ReportService.escalateBwaReport({
    reportId: secondCitizenReport.id,
    userId: bwaOfficerId,
    authorityId: bwaAuthorityId,
    reason: 'Municipal infrastructure requires DNCC action.',
    assignmentNotes: 'Escalate for municipal maintenance.',
    req: null
  });

  const assignmentsAfterEscalation =
    db._inMemoryStore.assignments.filter(
      assignment => assignment.report_id === secondCitizenReport.id
    );
  const supersededBwaAssignment = assignmentsAfterEscalation.find(
    assignment => assignment.id === bwaInitialAssignment.id
  );
  const pendingDnccAssignment = assignmentsAfterEscalation.find(
    assignment => assignment.from_authority_id === bwaAuthorityId
  );

  assert(
    supersededBwaAssignment.status === 'SUPERSEDED' &&
    Boolean(supersededBwaAssignment.superseded_at),
    'BWA escalation supersedes the current automatic assignment with a timestamp'
  );
  assert(
    supersededBwaAssignment.assigned_at === originalAssignedAt &&
    supersededBwaAssignment.responded_at === originalRespondedAt,
    'Supersession preserves the prior assignment timestamps'
  );
  assert(
    pendingDnccAssignment &&
    pendingDnccAssignment.to_authority_id === dnccAuthorityId &&
    pendingDnccAssignment.assigned_by_user_id === bwaOfficerId &&
    pendingDnccAssignment.status === 'PENDING_ACCEPTANCE' &&
    pendingDnccAssignment.responded_at === null,
    'BWA escalation records its authenticated officer and creates a pending DNCC assignment'
  );
  assert(
    escalatedReport.status === 'Escalated' &&
    db._inMemoryStore.reports.get(secondCitizenReport.id)
      .assigned_authority_id === dnccAuthorityId,
    'Escalation updates the report status and current authority transactionally'
  );

  const staleAssignmentReport = await ReportService.createReport({
    userId: citizenId,
    reportData: {
      ...reportPayload,
      category_id: secondCitizenReport.category_id,
      title: 'Stale BWA assignment must not be escalated'
    },
    req: null
  });
  const staleAssignmentRecord =
    db._inMemoryStore.assignments.find(
      assignment => assignment.report_id === staleAssignmentReport.id
    );
  db._inMemoryStore.reports.get(staleAssignmentReport.id).status = 'Verified';
  assert(
    staleAssignmentRecord &&
    db._inMemoryStore.reports.get(staleAssignmentReport.id)
      .assigned_authority_id === bwaAuthorityId,
    'Stale-assignment fixture has a BWA-routed report and root assignment'
  );
  const transactionBeforeStaleAssignment = db.transaction;
  let staleAssignmentUpdateIntercepted = false;
  db.transaction = async (callback) => {
    return transactionBeforeStaleAssignment((client) => {
      const staleClient = {
        query: async (text, params = []) => {
          if (
            text.trim().toUpperCase().startsWith('UPDATE ASSIGNMENTS')
          ) {
            staleAssignmentUpdateIntercepted = true;
            return { rowCount: 0, rows: [] };
          }

          return client.query(text, params);
        }
      };

      return callback(staleClient);
    });
  };

  let staleAssignmentError;
  try {
    await ReportService.escalateBwaReport({
      reportId: staleAssignmentReport.id,
      userId: bwaOfficerId,
      authorityId: bwaAuthorityId,
      reason: 'Stale assignment must be rejected safely.',
      assignmentNotes: null,
      req: null
    });
  } catch (error) {
    staleAssignmentError = error;
  } finally {
    db.transaction = transactionBeforeStaleAssignment;
  }

  assert(
    staleAssignmentUpdateIntercepted &&
    staleAssignmentError &&
    staleAssignmentError.code === 'STALE_ASSIGNMENT',
    'Escalation rejects a stale BWA assignment update'
  );
  assert(
    staleAssignmentRecord.status === 'AUTO_ASSIGNED' &&
    staleAssignmentRecord.superseded_at === null &&
    db._inMemoryStore.reports.get(staleAssignmentReport.id).status ===
      'Verified',
    'Stale assignment rejection leaves the report and assignment unchanged'
  );

  const rollbackEscalationReport = await ReportService.createReport({
    userId: citizenId,
    reportData: {
      ...reportPayload,
      category_id: secondCitizenReport.category_id,
      title: 'Escalation must roll back if DNCC assignment insertion fails'
    },
    req: null
  });
  const rollbackEscalationRecord =
    db._inMemoryStore.assignments.find(
      assignment => assignment.report_id === rollbackEscalationReport.id
    );
  const rollbackEscalationHistoryCount =
    db._inMemoryStore.reportStatusHistory.length;
  const rollbackEscalationAuditCount =
    db._inMemoryStore.auditLogs.length;
  const rollbackEscalationNotificationCount =
    db._inMemoryStore.notifications.length;
  db._inMemoryStore.reports.get(rollbackEscalationReport.id).status =
    'Verified';

  const transactionBeforeEscalationRollback = db.transaction;
  db.transaction = async (callback) => {
    return transactionBeforeEscalationRollback((client) => {
      const failingClient = {
        query: async (text, params = []) => {
          if (
            text.trim().toUpperCase().startsWith('INSERT INTO ASSIGNMENTS') &&
            params.length === 7
          ) {
            throw new Error('simulated DNCC assignment insertion failure');
          }

          return client.query(text, params);
        }
      };

      return callback(failingClient);
    });
  };

  let escalationInsertFailure;
  try {
    await ReportService.escalateBwaReport({
      reportId: rollbackEscalationReport.id,
      userId: bwaOfficerId,
      authorityId: bwaAuthorityId,
      reason: 'Escalation transaction must remain atomic.',
      assignmentNotes: null,
      req: null
    });
  } catch (error) {
    escalationInsertFailure = error;
  } finally {
    db.transaction = transactionBeforeEscalationRollback;
  }

  const restoredEscalationReport =
    db._inMemoryStore.reports.get(rollbackEscalationReport.id);
  const restoredEscalationAssignment =
    db._inMemoryStore.assignments.find(
      assignment =>
        assignment.report_id === rollbackEscalationReport.id
    );
  assert(
    escalationInsertFailure &&
    escalationInsertFailure.message ===
      'simulated DNCC assignment insertion failure',
    'DNCC assignment insertion failure is surfaced during escalation'
  );
  assert(
    restoredEscalationAssignment.status === 'AUTO_ASSIGNED' &&
    restoredEscalationAssignment.superseded_at === null &&
    db._inMemoryStore.assignments.filter(
      assignment =>
        assignment.report_id === rollbackEscalationReport.id
    ).length === 1 &&
    restoredEscalationReport.status === 'Verified' &&
    restoredEscalationReport.assigned_authority_id === bwaAuthorityId &&
    db._inMemoryStore.reportStatusHistory.length ===
      rollbackEscalationHistoryCount &&
    db._inMemoryStore.auditLogs.length === rollbackEscalationAuditCount &&
    db._inMemoryStore.notifications.length ===
      rollbackEscalationNotificationCount,
    'Failed escalation rolls back supersession, authority/status changes, history, audit, and notification writes'
  );

  // Legacy report with no assignment rows records only the actual handoff.
  const legacyReportId = '50000000-0000-0000-0000-000000000001';
  db._inMemoryStore.reports.set(legacyReportId, {
    id: legacyReportId,
    tracking_code: 'CC-LEGACY-0001',
    user_id: citizenId,
    assigned_authority_id: bwaAuthorityId,
    initial_assignment_recorded: false,
    status: 'Verified',
    deleted_at: null,
    created_at: '2025-01-01T00:00:00.000Z',
    updated_at: '2025-01-01T00:00:00.000Z'
  });

  await ReportService.escalateBwaReport({
    reportId: legacyReportId,
    userId: bwaOfficerId,
    authorityId: bwaAuthorityId,
    reason: 'Legacy municipal issue requires escalation.',
    assignmentNotes: null,
    req: null
  });

  const legacyAssignments = db._inMemoryStore.assignments.filter(
    assignment => assignment.report_id === legacyReportId
  );
  assert(
    legacyAssignments.length === 1 &&
    legacyAssignments[0].from_authority_id === bwaAuthorityId &&
    legacyAssignments[0].to_authority_id === dnccAuthorityId &&
    legacyAssignments[0].status === 'PENDING_ACCEPTANCE',
    'Legacy escalation records only the real BWA-to-DNCC event'
  );
  assert(
    db._inMemoryStore.reports.get(legacyReportId)
      .initial_assignment_recorded === false,
    'Legacy escalation leaves initial-assignment provenance false'
  );

  // Contradictory assignment history is rejected rather than guessed.
  const contradictoryReportId = '50000000-0000-0000-0000-000000000002';
  db._inMemoryStore.reports.set(contradictoryReportId, {
    id: contradictoryReportId,
    tracking_code: 'CC-LEGACY-0002',
    user_id: citizenId,
    assigned_authority_id: bwaAuthorityId,
    initial_assignment_recorded: true,
    status: 'Verified',
    deleted_at: null,
    created_at: '2025-01-02T00:00:00.000Z',
    updated_at: '2025-01-02T00:00:00.000Z'
  });
  db._inMemoryStore.assignments.push({
    id: 'assignment-contradictory-root',
    report_id: contradictoryReportId,
    from_authority_id: null,
    to_authority_id: dnccAuthorityId,
    assigned_by_user_id: null,
    status: 'AUTO_ASSIGNED',
    assigned_at: '2025-01-02T00:00:00.000Z',
    responded_at: null,
    superseded_at: null
  });

  let contradictoryHistoryError;
  try {
    await ReportService.escalateBwaReport({
      reportId: contradictoryReportId,
      userId: bwaOfficerId,
      authorityId: bwaAuthorityId,
      reason: 'Contradictory assignment must not be escalated.',
      assignmentNotes: null,
      req: null
    });
  } catch (error) {
    contradictoryHistoryError = error;
  }

  assert(
    contradictoryHistoryError &&
    contradictoryHistoryError.code ===
      'ASSIGNMENT_HISTORY_INTEGRITY_ERROR',
    'Contradictory assignment history is rejected with an integrity error'
  );

  const acceptedDnccReport = await ReportService.acceptDnccAssignment({
    reportId: secondCitizenReport.id,
    userId: dnccOfficerId,
    authorityId: dnccAuthorityId,
    req: null
  });
  const acceptedDnccAssignment = db._inMemoryStore.assignments.find(
    assignment =>
      assignment.report_id === secondCitizenReport.id &&
      assignment.to_authority_id === dnccAuthorityId
  );
  assert(
    acceptedDnccReport.status === 'In Progress' &&
    acceptedDnccAssignment.status === 'ACCEPTED' &&
    Boolean(acceptedDnccAssignment.responded_at),
    'DNCC explicitly accepts its pending assignment and records responded_at'
  );

  const secondCitizenReports = await request(app)
    .get('/api/reports/my')
    .set('Authorization', `Bearer ${secondCitizenToken}`);

  assert(
    secondCitizenReports.status === 200 &&
    secondCitizenReports.body.data.reports.some(
      report => report.id === secondCitizenReport.id
    ),
    'Second citizen can retrieve their own report'
  );

  assert(
    secondCitizenReports.body.data.reports.every(
      report => report.user_id === secondCitizenId
    ),
    'Second citizen cannot retrieve reports belonging to another citizen'
  );

  assert(
    !secondCitizenReports.body.data.reports.some(
      report => report.id === createdReport.id
    ),
    'First citizen report is excluded from the second citizen report list'
  );

  // Test 85: Citizen-owned status history is ordered and excludes private data.
  const firstReportHistory = db._inMemoryStore.reportStatusHistory.find(
    entry => entry.report_id === createdReport.id
  );
  firstReportHistory.created_at = '2026-01-01T10:00:00.000Z';
  db._inMemoryStore.reportStatusHistory.push(
    {
      id: '40000000-0000-0000-0000-000000000001',
      report_id: createdReport.id,
      previous_status: 'Submitted',
      new_status: 'Verified',
      changed_by_user_id: bwaOfficerId,
      change_reason: 'Report verified by BWA.',
      created_at: '2026-01-02T10:00:00.000Z'
    },
    {
      id: '40000000-0000-0000-0000-000000000002',
      report_id: createdReport.id,
      previous_status: 'Verified',
      new_status: 'Escalated',
      changed_by_user_id: bwaOfficerId,
      change_reason: 'Private BWA escalation rationale.',
      created_at: '2026-01-03T10:00:00.000Z'
    },
    {
      id: '40000000-0000-0000-0000-000000000003',
      report_id: createdReport.id,
      previous_status: 'Escalated',
      new_status: 'In Progress',
      changed_by_user_id: dnccOfficerId,
      change_reason: 'Assignment accepted by DNCC.',
      created_at: '2026-01-04T10:00:00.000Z'
    },
    {
      id: '40000000-0000-0000-0000-000000000004',
      report_id: createdReport.id,
      previous_status: 'In Progress',
      new_status: 'Resolved',
      changed_by_user_id: dnccOfficerId,
      change_reason: 'Drainage was cleared and the roadway restored.',
      created_at: '2026-01-05T10:00:00.000Z'
    }
  );

  const unauthenticatedHistory = await request(app)
    .get(`/api/reports/my/${createdReport.id}/history`);
  assert(
    unauthenticatedHistory.status === 401,
    'Unauthenticated requests cannot retrieve report history'
  );

  const invalidHistoryId = await request(app)
    .get('/api/reports/my/not-a-uuid/history')
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(
    invalidHistoryId.status === 400 &&
    invalidHistoryId.body.error?.code === 'INVALID_REPORT_ID',
    'Malformed report UUID is rejected by the history endpoint'
  );

  const ownHistoryResponse = await request(app)
    .get(`/api/reports/my/${createdReport.id}/history`)
    .set('Authorization', `Bearer ${citizenToken}`);
  const ownHistory = ownHistoryResponse.body.data?.history || [];

  assert(
    ownHistoryResponse.status === 200 &&
    ownHistoryResponse.body.success === true,
    'Citizen retrieves their own report status history'
  );
  assert(
    ownHistory.map(entry => entry.new_status).join(',') ===
      'Submitted,Verified,Escalated,In Progress,Resolved',
    'Report history is returned chronologically from oldest to newest'
  );
  assert(
    ownHistory[0].previous_status === null &&
    ownHistory[1].previous_status === 'Submitted' &&
    ownHistory[4].previous_status === 'In Progress',
    'Timeline entries include previous status only when available'
  );
  assert(
    !Object.prototype.hasOwnProperty.call(ownHistory[2], 'reason') &&
    ownHistory[4].reason ===
      'Drainage was cleared and the roadway restored.',
    'Private reasons are omitted while an official resolution note is returned'
  );
  assert(
    ownHistory.every(entry =>
      Object.keys(entry).every(key =>
        ['created_at', 'new_status', 'previous_status', 'reason'].includes(key)
      )
    ) &&
    !JSON.stringify(ownHistory).includes('Private BWA escalation rationale') &&
    !JSON.stringify(ownHistory).includes('changed_by_user_id'),
    'History response omits internal reasons, actor IDs, and private fields'
  );

  const anotherCitizensHistory = await request(app)
    .get(`/api/reports/my/${secondCitizenReport.id}/history`)
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(
    anotherCitizensHistory.status === 404 &&
    anotherCitizensHistory.body.error?.code === 'REPORT_NOT_FOUND',
    'Citizen cannot distinguish another citizen report from a missing report'
  );

  const missingHistoryReport = await request(app)
    .get('/api/reports/my/00000000-0000-0000-0000-000000000999/history')
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(
    missingHistoryReport.status === 404 &&
    missingHistoryReport.body.error?.code === 'REPORT_NOT_FOUND',
    'Missing reports return 404 from the status-history endpoint'
  );

  const bwaHistoryResponse = await request(app)
    .get(`/api/reports/my/${createdReport.id}/history`)
    .set('Authorization', `Bearer ${bwaToken}`);
  const dnccHistoryResponse = await request(app)
    .get(`/api/reports/my/${createdReport.id}/history`)
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(
    bwaHistoryResponse.status === 403 &&
    dnccHistoryResponse.status === 403,
    'Non-citizen roles cannot access the citizen report-history endpoint'
  );

  // Test 86: Soft-deleted reports are excluded from My Reports.
  const storedFirstReport = db._inMemoryStore.reports.get(createdReport.id);
  storedFirstReport.deleted_at = new Date().toISOString();

  const afterSoftDeleteResponse = await request(app)
    .get('/api/reports/my')
    .set('Authorization', `Bearer ${citizenToken}`);

  assert(
    afterSoftDeleteResponse.status === 200 &&
    !afterSoftDeleteResponse.body.data.reports.some(
      report => report.id === createdReport.id
    ),
    'Soft-deleted reports are excluded from the citizen report list'
  );

  const deletedHistoryResponse = await request(app)
    .get(`/api/reports/my/${createdReport.id}/history`)
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(
    deletedHistoryResponse.status === 404 &&
    deletedHistoryResponse.body.error?.code === 'REPORT_NOT_FOUND',
    'Deleted reports return 404 from the status-history endpoint'
  );

  // Test 87: Unsynchronized profiles cannot submit or retrieve reports.
  const unsyncedCitizenToken = await createSignedToken({
    sub: 'usr-unsynced-report-3001',
    email: 'unsynced.report@example.com'
  });

  const unsyncedSubmitResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${unsyncedCitizenToken}`)
    .send(reportPayload);

  assert(
    unsyncedSubmitResponse.status === 403 &&
    unsyncedSubmitResponse.body.error?.code === 'PROFILE_SYNC_REQUIRED',
    'Unsynchronized citizen cannot submit a report'
  );

  const unsyncedListResponse = await request(app)
    .get('/api/reports/my')
    .set('Authorization', `Bearer ${unsyncedCitizenToken}`);

  assert(
    unsyncedListResponse.status === 403 &&
    unsyncedListResponse.body.error?.code === 'PROFILE_SYNC_REQUIRED',
    'Unsynchronized citizen cannot retrieve their report list'
  );

  // Test 88: Required report fields are validated.
  const missingTitleResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...reportPayload,
      title: ''
    });

  assert(
    missingTitleResponse.status === 400 &&
    missingTitleResponse.body.error?.code === 'INVALID_REPORT_TITLE',
    'Report submission rejects a missing title'
  );

  const missingDescriptionResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...reportPayload,
      description: ''
    });

  assert(
    missingDescriptionResponse.status === 400 &&
    missingDescriptionResponse.body.error?.code === 'INVALID_REPORT_DESCRIPTION',
    'Report submission rejects a missing description'
  );

  const missingCoordinatesResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...reportPayload,
      latitude: null
    });

  assert(
    missingCoordinatesResponse.status === 400 &&
    missingCoordinatesResponse.body.error?.code === 'COORDINATES_REQUIRED',
    'Report submission rejects missing coordinates'
  );

  const invalidCoordinatesResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...reportPayload,
      latitude: 95
    });

  assert(
    invalidCoordinatesResponse.status === 400 &&
    invalidCoordinatesResponse.body.error?.code === 'INVALID_COORDINATES',
    'Report submission rejects coordinates outside valid geographic ranges'
  );

  const invalidBlockResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...reportPayload,
      block: 'Block Z'
    });

  assert(
    invalidBlockResponse.status === 400 &&
    invalidBlockResponse.body.error?.code === 'INVALID_REPORT_BLOCK',
    'Report submission rejects blocks outside Bashundhara A-M'
  );

  const invalidCategoryResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...reportPayload,
      category_id: '00000000-0000-0000-0000-000000000999'
    });

  assert(
    invalidCategoryResponse.status === 400 &&
    invalidCategoryResponse.body.error?.code === 'INVALID_REPORT_CATEGORY',
    'Report submission rejects nonexistent or inactive categories'
  );

  // --------------------------------------------------------------------------
  // GROUP 8: Role-Scoped Assignment History
  // --------------------------------------------------------------------------
  console.log('\n--- Group 8: Role-Scoped Assignment History ---');

  const bwaHistoryReportId = '50000000-0000-4000-8000-000000000001';
  const dnccHistoryReportId = '50000000-0000-4000-8000-000000000002';
  const emptyLegacyReportId = '50000000-0000-4000-8000-000000000003';
  const partialLegacyReportId = '50000000-0000-4000-8000-000000000004';
  const deletedHistoryReportId = '50000000-0000-4000-8000-000000000005';

  function addAssignmentHistoryReport({
    id,
    userId,
    authorityId,
    initialAssignmentRecorded,
    deletedAt = null,
    assignments = []
  }) {
    db._inMemoryStore.reports.set(id, {
      id,
      user_id: userId,
      assigned_authority_id: authorityId,
      initial_assignment_recorded: initialAssignmentRecorded,
      deleted_at: deletedAt,
      status: 'Submitted'
    });
    db._inMemoryStore.assignments.push(...assignments);
  }

  addAssignmentHistoryReport({
    id: bwaHistoryReportId,
    userId: secondCitizenId,
    authorityId: bwaAuthorityId,
    initialAssignmentRecorded: true,
    assignments: [{
      id: '60000000-0000-4000-8000-000000000001',
      report_id: bwaHistoryReportId,
      from_authority_id: null,
      to_authority_id: bwaAuthorityId,
      assigned_by_user_id: null,
      status: 'AUTO_ASSIGNED',
      reason: null,
      assignment_notes: null,
      assigned_at: '2026-02-01T10:00:00.000Z',
      responded_at: null,
      superseded_at: null
    }]
  });

  addAssignmentHistoryReport({
    id: dnccHistoryReportId,
    userId: citizenId,
    authorityId: dnccAuthorityId,
    initialAssignmentRecorded: true,
    assignments: [
      {
        id: '60000000-0000-4000-8000-000000000002',
        report_id: dnccHistoryReportId,
        from_authority_id: null,
        to_authority_id: bwaAuthorityId,
        assigned_by_user_id: null,
        status: 'SUPERSEDED',
        reason: null,
        assignment_notes: null,
        assigned_at: '2026-02-02T10:00:00.000Z',
        responded_at: null,
        superseded_at: '2026-02-03T10:00:00.000Z'
      },
      {
        id: '60000000-0000-4000-8000-000000000003',
        report_id: dnccHistoryReportId,
        from_authority_id: bwaAuthorityId,
        to_authority_id: dnccAuthorityId,
        assigned_by_user_id: bwaOfficerId,
        status: 'PENDING_ACCEPTANCE',
        reason: 'Verified report requires DNCC action.',
        assignment_notes: 'Internal operational handoff details.',
        assigned_at: '2026-02-03T10:00:00.000Z',
        responded_at: null,
        superseded_at: null
      }
    ]
  });

  addAssignmentHistoryReport({
    id: emptyLegacyReportId,
    userId: secondCitizenId,
    authorityId: dnccAuthorityId,
    initialAssignmentRecorded: false
  });

  addAssignmentHistoryReport({
    id: partialLegacyReportId,
    userId: secondCitizenId,
    authorityId: dnccAuthorityId,
    initialAssignmentRecorded: false,
    assignments: [{
      id: '60000000-0000-4000-8000-000000000004',
      report_id: partialLegacyReportId,
      from_authority_id: bwaAuthorityId,
      to_authority_id: dnccAuthorityId,
      assigned_by_user_id: bwaOfficerId,
      status: 'PENDING_ACCEPTANCE',
      reason: 'A real legacy escalation event.',
      assignment_notes: 'Existing handoff note.',
      assigned_at: '2026-02-04T10:00:00.000Z',
      responded_at: null,
      superseded_at: null
    }]
  });

  addAssignmentHistoryReport({
    id: deletedHistoryReportId,
    userId: citizenId,
    authorityId: bwaAuthorityId,
    initialAssignmentRecorded: false,
    deletedAt: '2026-02-05T10:00:00.000Z'
  });

  const assignmentHistoryUrl = reportId =>
    `/api/reports/${reportId}/assignment-history`;

  const unauthenticatedAssignmentHistory = await request(app)
    .get(assignmentHistoryUrl(dnccHistoryReportId));
  assert(
    unauthenticatedAssignmentHistory.status === 401,
    'Assignment history requires an authenticated user'
  );

  const citizenAssignmentHistory = await request(app)
    .get(assignmentHistoryUrl(dnccHistoryReportId))
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(
    citizenAssignmentHistory.status === 200 &&
    citizenAssignmentHistory.body.data?.history.length === 2,
    'Citizen retrieves assignment history for their own non-deleted report'
  );
  assert(
    citizenAssignmentHistory.body.data.history[0].actor === null &&
    citizenAssignmentHistory.body.data.history[0].assigned_at ===
      '2026-02-02T10:00:00.000Z' &&
    citizenAssignmentHistory.body.data.history[0].superseded_at ===
      '2026-02-03T10:00:00.000Z',
    'Automatic assignment preserves a null actor and assignment timestamps'
  );
  assert(
    citizenAssignmentHistory.body.data.history[1].actor?.display_name ===
      'Authority staff' &&
    citizenAssignmentHistory.body.data.history[1].reason === null &&
    citizenAssignmentHistory.body.data.history[1].assignment_notes === null &&
    !JSON.stringify(citizenAssignmentHistory.body.data.history)
      .includes(bwaOfficerId) &&
    !JSON.stringify(citizenAssignmentHistory.body.data.history)
      .includes('Internal operational handoff details'),
    'Citizen history redacts officer identifiers, internal reasons and notes'
  );

  const originalAuthorizationHistoryQuery = db.query;
  let queriedAssignmentsBeforeAuthorization;
  db.query = async (text, params) => {
    if (text.includes('FROM assignments assignment')) {
      queriedAssignmentsBeforeAuthorization = true;
    }
    return originalAuthorizationHistoryQuery(text, params);
  };

  let citizenOtherAssignmentHistory;
  try {
    citizenOtherAssignmentHistory = await request(app)
      .get(assignmentHistoryUrl(bwaHistoryReportId))
      .set('Authorization', `Bearer ${citizenToken}`);
  } finally {
    db.query = originalAuthorizationHistoryQuery;
  }
  assert(
    citizenOtherAssignmentHistory.status === 404 &&
    citizenOtherAssignmentHistory.body.error?.code === 'REPORT_NOT_FOUND' &&
    queriedAssignmentsBeforeAuthorization !== true,
    'Citizen is denied another report before its assignment rows are retrieved'
  );

  const bwaAssignmentHistory = await request(app)
    .get(assignmentHistoryUrl(bwaHistoryReportId))
    .set('Authorization', `Bearer ${bwaToken}`);
  assert(
    bwaAssignmentHistory.status === 200 &&
    bwaAssignmentHistory.body.data.history[0].to_authority.code === 'BWA',
    'BWA can retrieve history for a report currently assigned to BWA'
  );

  const bwaDeniedDnccHistory = await request(app)
    .get(assignmentHistoryUrl(dnccHistoryReportId))
    .set('Authorization', `Bearer ${bwaToken}`);
  assert(
    bwaDeniedDnccHistory.status === 404 &&
    bwaDeniedDnccHistory.body.error?.code === 'REPORT_NOT_FOUND',
    'BWA cannot retrieve history for a report currently assigned to DNCC'
  );

  const dnccAssignmentHistory = await request(app)
    .get(assignmentHistoryUrl(dnccHistoryReportId))
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(
    dnccAssignmentHistory.status === 200 &&
    dnccAssignmentHistory.body.data.history[1].actor?.id === bwaOfficerId &&
    dnccAssignmentHistory.body.data.history[1].actor?.role === 'BWA_ADMIN' &&
    dnccAssignmentHistory.body.data.history[1].reason ===
      'Verified report requires DNCC action.' &&
    dnccAssignmentHistory.body.data.history[1].assignment_notes ===
      'Internal operational handoff details.',
    'DNCC sees authorized actor details and operational assignment notes'
  );

  const dnccDeniedBwaHistory = await request(app)
    .get(assignmentHistoryUrl(bwaHistoryReportId))
    .set('Authorization', `Bearer ${dnccToken}`);
  assert(
    dnccDeniedBwaHistory.status === 404 &&
    dnccDeniedBwaHistory.body.error?.code === 'REPORT_NOT_FOUND',
    'DNCC cannot retrieve history for a report currently assigned to BWA'
  );

  const assignmentCountBeforeAdminRead =
    db._inMemoryStore.assignments.length;
  const adminAssignmentHistory = await request(app)
    .get(assignmentHistoryUrl(dnccHistoryReportId))
    .set('Authorization', `Bearer ${adminToken}`);
  assert(
    adminAssignmentHistory.status === 200 &&
    adminAssignmentHistory.body.data.history.length === 2 &&
    adminAssignmentHistory.body.data.history[1].actor?.id === bwaOfficerId &&
    adminAssignmentHistory.body.data.history[1].reason ===
      'Verified report requires DNCC action.' &&
    adminAssignmentHistory.body.data.history[1].assignment_notes === null &&
    !JSON.stringify(adminAssignmentHistory.body.data.history)
      .includes(citizenId) &&
    !JSON.stringify(adminAssignmentHistory.body.data.history)
      .includes(citizenEmail),
    'Platform Admin receives read-only assignment oversight without citizen profile data'
  );
  const adminMutationAttempt = await request(app)
    .patch(assignmentHistoryUrl(dnccHistoryReportId))
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ assigned_authority_id: bwaAuthorityId });
  assert(
    adminMutationAttempt.status === 404 &&
    db._inMemoryStore.assignments.length === assignmentCountBeforeAdminRead,
    'Assignment history endpoint exposes no Platform Admin mutation operation'
  );

  const missingAssignmentHistory = await request(app)
    .get(assignmentHistoryUrl('50000000-0000-4000-8000-000000000099'))
    .set('Authorization', `Bearer ${adminToken}`);
  assert(
    missingAssignmentHistory.status === 404 &&
    missingAssignmentHistory.body.error?.code === 'REPORT_NOT_FOUND',
    'Nonexistent reports return 404 without assignment history'
  );

  const deletedAssignmentHistory = await request(app)
    .get(assignmentHistoryUrl(deletedHistoryReportId))
    .set('Authorization', `Bearer ${adminToken}`);
  assert(
    deletedAssignmentHistory.status === 404 &&
    deletedAssignmentHistory.body.error?.code === 'REPORT_NOT_FOUND',
    'Soft-deleted reports are not available through assignment history'
  );

  const emptyLegacyHistory = await request(app)
    .get(assignmentHistoryUrl(emptyLegacyReportId))
    .set('Authorization', `Bearer ${adminToken}`);
  assert(
    emptyLegacyHistory.status === 200 &&
    emptyLegacyHistory.body.data.history.length === 0 &&
    emptyLegacyHistory.body.data.history_complete === false &&
    emptyLegacyHistory.body.data.history_gaps.includes(
      'INITIAL_ASSIGNMENT_NOT_RECORDED'
    ),
    'Empty legacy history is returned as incomplete without a fabricated event'
  );

  const partialLegacyHistory = await request(app)
    .get(assignmentHistoryUrl(partialLegacyReportId))
    .set('Authorization', `Bearer ${adminToken}`);
  assert(
    partialLegacyHistory.status === 200 &&
    partialLegacyHistory.body.data.history.length === 1 &&
    partialLegacyHistory.body.data.history[0].id ===
      '60000000-0000-4000-8000-000000000004' &&
    partialLegacyHistory.body.data.history_complete === false &&
    partialLegacyHistory.body.data.history_gaps.includes(
      'INITIAL_ASSIGNMENT_NOT_RECORDED'
    ),
    'Incomplete legacy history returns only the real escalation record'
  );

  const originalAssignmentHistoryQuery = db.query;
  db.query = async (text, params) => {
    if (text.includes('FROM assignments assignment')) {
      throw new Error('simulated private assignment database detail');
    }
    return originalAssignmentHistoryQuery(text, params);
  };

  let assignmentHistoryDatabaseFailure;
  try {
    assignmentHistoryDatabaseFailure = await request(app)
      .get(assignmentHistoryUrl(dnccHistoryReportId))
      .set('Authorization', `Bearer ${adminToken}`);
  } finally {
    db.query = originalAssignmentHistoryQuery;
  }
  assert(
    assignmentHistoryDatabaseFailure.status === 503 &&
    assignmentHistoryDatabaseFailure.body.error?.code ===
      'ASSIGNMENT_HISTORY_UNAVAILABLE' &&
    !JSON.stringify(assignmentHistoryDatabaseFailure.body)
      .includes('simulated private assignment database detail'),
    'Assignment-history database failures return a safe service-unavailable response'
  );

  // Test 89: Required audit failure rolls back the complete report transaction.
  const reportsBeforeAuditFailure = db._inMemoryStore.reports.size;
  const historyBeforeAuditFailure =
    db._inMemoryStore.reportStatusHistory.length;
  const assignmentsBeforeAuditFailure =
    db._inMemoryStore.assignments.length;
  const auditBeforeFailure = db._inMemoryStore.auditLogs.length;

  const originalReportTransaction = db.transaction;

  db.transaction = async (callback) => {
    return originalReportTransaction((client) => {
      const failingClient = {
        query: async (text, params = []) => {
          if (
            text.trim().toUpperCase().startsWith('INSERT INTO AUDIT_LOGS')
          ) {
            throw new Error('simulated report audit failure');
          }

          return client.query(text, params);
        }
      };

      return callback(failingClient);
    });
  };

  let auditFailureResponse;

  try {
    auditFailureResponse = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({
        ...reportPayload,
        title: 'Report that must roll back when audit logging fails'
      });
  } finally {
    db.transaction = originalReportTransaction;
  }

  assert(
    auditFailureResponse.status === 503 &&
    auditFailureResponse.body.error?.code === 'AUDIT_LOG_UNAVAILABLE',
    'Required report audit failure returns 503 AUDIT_LOG_UNAVAILABLE'
  );

  assert(
    db._inMemoryStore.reports.size === reportsBeforeAuditFailure,
    'Failed report transaction rolls back the report insertion'
  );

  assert(
    db._inMemoryStore.reportStatusHistory.length ===
      historyBeforeAuditFailure,
    'Failed report transaction rolls back the initial status-history insertion'
  );

  assert(
    db._inMemoryStore.assignments.length ===
      assignmentsBeforeAuditFailure,
    'Failed audit write rolls back the initial assignment insertion'
  );

  assert(
    db._inMemoryStore.auditLogs.length === auditBeforeFailure,
    'Failed report transaction does not leave a partial audit record'
  );

    // --------------------------------------------------------------------------
  // GROUP 7: ADDITIONAL REPORT INPUT VALIDATION
  // --------------------------------------------------------------------------
  console.log('\n--- Group 7: Additional Report Input Validation ---');

  // Malformed category UUID must be rejected before the service queries DB.
  const malformedCategoryResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...reportPayload,
      category_id: 'not-a-valid-uuid'
    });

  await assert(
    malformedCategoryResponse.status === 400 &&
    malformedCategoryResponse.body.error?.code === 'INVALID_REPORT_CATEGORY',
    'Malformed category UUID is rejected with 400 before database lookup'
  );

  // Whitespace-only latitude must not be converted to numeric zero.
  const whitespaceLatitudeResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...reportPayload,
      latitude: '   '
    });

  await assert(
    whitespaceLatitudeResponse.status === 400 &&
    whitespaceLatitudeResponse.body.error?.code === 'INVALID_COORDINATES',
    'Whitespace-only latitude is rejected as invalid coordinates'
  );

  // Whitespace-only longitude must not be converted to numeric zero.
  const whitespaceLongitudeResponse = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...reportPayload,
      longitude: '   '
    });

  await assert(
    whitespaceLongitudeResponse.status === 400 &&
    whitespaceLongitudeResponse.body.error?.code === 'INVALID_COORDINATES',
    'Whitespace-only longitude is rejected as invalid coordinates'
  );

  console.log('\n--- Group 9: Private Report Image Upload and Access ---');
  const imageReportId = '70000000-0000-4000-8000-000000000001';
  const otherImageReportId = '70000000-0000-4000-8000-000000000002';
  const dnccImageReportId = '70000000-0000-4000-8000-000000000003';
  [
    {
      id: imageReportId,
      user_id: citizenId,
      assigned_authority_id: bwaAuthorityId,
      deleted_at: null
    },
    {
      id: otherImageReportId,
      user_id: secondCitizenId,
      assigned_authority_id: bwaAuthorityId,
      deleted_at: null
    },
    {
      id: dnccImageReportId,
      user_id: citizenId,
      assigned_authority_id: dnccAuthorityId,
      deleted_at: null
    }
  ].forEach(report => db._inMemoryStore.reports.set(report.id, report));

  const originalFetch = global.fetch;
  const originalSupabaseConfig = { ...config.supabase };
  let storageRequest = null;
  let storageCallCount = 0;
  let storageShouldFail = false;
  config.supabase.url = 'https://storage.example.invalid';
  config.supabase.publishableKey = 'public-test-key';
  global.fetch = async (url, options) => {
    storageCallCount++;
    storageRequest = { url, options };
    return { ok: !storageShouldFail, status: storageShouldFail ? 403 : 200 };
  };

  try {
    const pngImage = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00
    ]);
    const imageUploadResponse = await request(app)
      .post(`/api/reports/${imageReportId}/images`)
      .set('Authorization', `Bearer ${citizenToken}`)
      .set('Content-Type', 'image/png')
      .send(pngImage);

    assert(
      imageUploadResponse.status === 201 &&
      imageUploadResponse.body.data?.image?.storage_path?.startsWith(
        `${citizenId}/${imageReportId}/`
      ),
      'Citizen uploads a supported image to their own report'
    );
    assert(
      storageRequest?.options?.headers?.Authorization ===
        `Bearer ${citizenToken}` &&
      storageRequest.options.headers.apikey === 'public-test-key' &&
      storageRequest.options.headers['x-upsert'] === 'false',
      'Storage upload forwards the verified session token without privileged credentials'
    );

    const storedImagesResponse = await request(app)
      .get(`/api/reports/${imageReportId}/images`)
      .set('Authorization', `Bearer ${citizenToken}`);
    assert(
      storedImagesResponse.status === 200 &&
      storedImagesResponse.body.data?.images.length === 1 &&
      storedImagesResponse.body.data.images[0].storage_path ===
        imageUploadResponse.body.data.image.storage_path &&
      !JSON.stringify(storedImagesResponse.body).includes('signedUrl'),
      'Citizen can list only private object paths and receives no public image URL'
    );

    const otherCitizenImageResponse = await request(app)
      .get(`/api/reports/${otherImageReportId}/images`)
      .set('Authorization', `Bearer ${citizenToken}`);
    assert(
      otherCitizenImageResponse.status === 404,
      'Citizen cannot discover another citizen report images'
    );

    const bwaImageResponse = await request(app)
      .get(`/api/reports/${imageReportId}/images`)
      .set('Authorization', `Bearer ${bwaToken}`);
    const bwaDeniedImageResponse = await request(app)
      .get(`/api/reports/${dnccImageReportId}/images`)
      .set('Authorization', `Bearer ${bwaToken}`);
    assert(
      bwaImageResponse.status === 200 &&
      bwaImageResponse.body.data.images.length === 1 &&
      bwaDeniedImageResponse.status === 404,
      'BWA can view private images only for reports currently assigned to BWA'
    );

    const dnccImageResponse = await request(app)
      .get(`/api/reports/${dnccImageReportId}/images`)
      .set('Authorization', `Bearer ${dnccToken}`);
    assert(
      dnccImageResponse.status === 200 &&
      dnccImageResponse.body.data.images.length === 0,
      'DNCC can list private images for its currently assigned reports'
    );

    const storageCallsBeforeInvalidImage = storageCallCount;
    const invalidImageResponse = await request(app)
      .post(`/api/reports/${imageReportId}/images`)
      .set('Authorization', `Bearer ${citizenToken}`)
      .set('Content-Type', 'image/png')
      .send(Buffer.from('not an image'));
    assert(
      invalidImageResponse.status === 415 &&
      invalidImageResponse.body.error?.code === 'UNSUPPORTED_REPORT_IMAGE' &&
      storageCallCount === storageCallsBeforeInvalidImage,
      'Image content is checked against its declared type before storage upload'
    );

    const reportImageCountBeforeStorageFailure =
      db._inMemoryStore.reportImages.length;
    storageShouldFail = true;
    const failedStorageResponse = await request(app)
      .post(`/api/reports/${imageReportId}/images`)
      .set('Authorization', `Bearer ${citizenToken}`)
      .set('Content-Type', 'image/png')
      .send(pngImage);
    storageShouldFail = false;
    assert(
      failedStorageResponse.status === 502 &&
      failedStorageResponse.body.error?.code ===
        'REPORT_IMAGE_STORAGE_FAILED' &&
      db._inMemoryStore.reportImages.length ===
        reportImageCountBeforeStorageFailure,
      'Storage failure rolls back the report image metadata transaction'
    );

    const adminImageResponse = await request(app)
      .get(`/api/reports/${imageReportId}/images`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert(
      adminImageResponse.status === 403,
      'Platform Admin does not receive private report-image access implicitly'
    );
  } finally {
    global.fetch = originalFetch;
    Object.assign(config.supabase, originalSupabaseConfig);
  }

  console.log('\n--- Group 10: Citizen Report Map ---');
  const mapReportFixtures = [
    {
      id: '71000000-0000-4000-8000-000000000001',
      status: 'Submitted',
      latitude: 23.81,
      longitude: 90.42
    },
    {
      id: '71000000-0000-4000-8000-000000000002',
      status: 'Rejected',
      latitude: 23.82,
      longitude: 90.43
    },
    {
      id: '71000000-0000-4000-8000-000000000003',
      status: 'Verified',
      latitude: 23.83,
      longitude: 90.44,
      is_archived: true
    },
    {
      id: '71000000-0000-4000-8000-000000000004',
      status: 'In Progress',
      latitude: 23.84,
      longitude: 90.45,
      deleted_at: '2026-02-01T10:00:00.000Z'
    },
    {
      id: '71000000-0000-4000-8000-000000000005',
      status: 'Verified',
      latitude: 95,
      longitude: 90.46
    }
  ];
  mapReportFixtures.forEach((fixture, index) => {
    db._inMemoryStore.reports.set(fixture.id, {
      ...fixture,
      user_id: secondCitizenId,
      tracking_code: `CC-MAP-${index}`,
      title: `Map report ${index}`,
      description: 'Private description must not appear on the map.',
      category_id: db._inMemoryStore.categories[0].id,
      block: 'Block A',
      created_at: `2026-02-0${index + 1}T10:00:00.000Z`,
      deleted_at: fixture.deleted_at || null
    });
  });

  const citizenMapResponse = await request(app)
    .get('/api/reports/map')
    .set('Authorization', `Bearer ${citizenToken}`);
  const citizenMapReports = citizenMapResponse.body.data?.reports || [];
  assert(
    citizenMapResponse.status === 200 &&
    citizenMapReports.some(report =>
      report.id === '71000000-0000-4000-8000-000000000001'
    ) &&
    !citizenMapReports.some(report =>
      mapReportFixtures.slice(1).some(fixture => fixture.id === report.id)
    ),
    'Citizen map returns eligible reports and omits rejected, archived, deleted, and invalid-coordinate records'
  );
  assert(
    citizenMapReports.every(report =>
      !Object.prototype.hasOwnProperty.call(report, 'user_id') &&
      !Object.prototype.hasOwnProperty.call(report, 'email') &&
      !Object.prototype.hasOwnProperty.call(report, 'description')
    ),
    'Citizen map payload excludes reporter identity and report descriptions'
  );
  const officerMapResponse = await request(app)
    .get('/api/reports/map')
    .set('Authorization', `Bearer ${bwaToken}`);
  assert(
    officerMapResponse.status === 403,
    'Citizen report map endpoint is restricted to the citizen role'
  );

  console.log('\n--- Group 11: Fire Safety Incidents and Verified Map Data ---');
  const fireIncidentPayload = {
    incident_type: 'GAS_LEAK',
    severity: 'HIGH',
    title: 'Gas smell near Block B entrance',
    description: 'Residents reported a strong gas smell near the entrance.',
    latitude: 23.805,
    longitude: 90.417,
    location_description: 'Near the north gate',
    block: 'Block B',
    reporter_user_id: secondCitizenId
  };
  const incidentResponse = await request(app)
    .post('/api/incidents')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send(fireIncidentPayload);
  const storedIncident = db._inMemoryStore.incidents.find(
    incident => incident.tracking_code ===
      incidentResponse.body.data?.incident?.tracking_code
  );
  assert(
    incidentResponse.status === 201 &&
    incidentResponse.body.data?.incident?.status === 'Reported' &&
    incidentResponse.body.data.incident.tracking_code.startsWith('FI-') &&
    storedIncident?.reporter_user_id === citizenId,
    'Citizen can report a fire-safety incident with identity derived from authentication'
  );

  const ownIncidentsResponse = await request(app)
    .get('/api/incidents/my')
    .set('Authorization', `Bearer ${citizenToken}`);
  const otherCitizenIncidentsResponse = await request(app)
    .get('/api/incidents/my')
    .set('Authorization', `Bearer ${secondCitizenToken}`);
  assert(
    ownIncidentsResponse.status === 200 &&
    ownIncidentsResponse.body.data.incidents.some(
      incident => incident.tracking_code === storedIncident.tracking_code
    ) &&
    otherCitizenIncidentsResponse.status === 200 &&
    !otherCitizenIncidentsResponse.body.data.incidents.some(
      incident => incident.tracking_code === storedIncident.tracking_code
    ),
    'Safety incident history is restricted to the authenticated citizen'
  );

  const invalidIncidentResponse = await request(app)
    .post('/api/incidents')
    .set('Authorization', `Bearer ${citizenToken}`)
    .send({
      ...fireIncidentPayload,
      latitude: '   '
    });
  const officerIncidentResponse = await request(app)
    .post('/api/incidents')
    .set('Authorization', `Bearer ${bwaToken}`)
    .send(fireIncidentPayload);
  assert(
    invalidIncidentResponse.status === 400 &&
    invalidIncidentResponse.body.error?.code ===
      'INVALID_INCIDENT_COORDINATES' &&
    officerIncidentResponse.status === 403,
    'Incident submission validates location and remains citizen-only'
  );

  const incidentsBeforeAuditFailure = db._inMemoryStore.incidents.length;
  const auditsBeforeAuditFailure = db._inMemoryStore.auditLogs.length;
  const originalTransaction = db.transaction;
  let incidentAuditFailureResponse;
  db.transaction = callback => originalTransaction(client =>
    callback({
      query: async (text, params = []) => {
        if (text.trim().toUpperCase().startsWith('INSERT INTO AUDIT_LOGS')) {
          throw new Error('simulated required audit write failure');
        }
        return client.query(text, params);
      }
    })
  );
  try {
    incidentAuditFailureResponse = await request(app)
      .post('/api/incidents')
      .set('Authorization', `Bearer ${citizenToken}`)
      .send(fireIncidentPayload);
  } finally {
    db.transaction = originalTransaction;
  }
  assert(
    incidentAuditFailureResponse.status === 503 &&
    incidentAuditFailureResponse.body.error?.code === 'AUDIT_LOG_UNAVAILABLE' &&
    db._inMemoryStore.incidents.length === incidentsBeforeAuditFailure &&
    db._inMemoryStore.auditLogs.length === auditsBeforeAuditFailure,
    'Required audit failure returns an error and rolls back incident creation'
  );

  db._inMemoryStore.hazardZones.push(
    {
      id: '72000000-0000-4000-8000-000000000001',
      title: 'Verified electrical hazard',
      hazard_type: 'ELECTRICAL',
      severity: 'HIGH',
      description: 'Authorized hazard perimeter.',
      radius_meters: 60,
      center_latitude: 23.806,
      center_longitude: 90.418,
      polygon_geojson: null,
      block: 'Block B',
      is_active: true,
      authorized_by_user_id: bwaOfficerId,
      expires_at: null,
      created_at: '2026-02-01T10:00:00.000Z'
    },
    {
      id: '72000000-0000-4000-8000-000000000002',
      title: 'Expired hazard',
      hazard_type: 'FIRE',
      severity: 'LOW',
      description: 'Expired record.',
      radius_meters: 40,
      center_latitude: 23.807,
      center_longitude: 90.419,
      block: 'Block B',
      is_active: true,
      authorized_by_user_id: bwaOfficerId,
      expires_at: '2020-01-01T00:00:00.000Z',
      created_at: '2019-01-01T10:00:00.000Z'
    }
  );
  db._inMemoryStore.emergencyResources.push(
    {
      id: '73000000-0000-4000-8000-000000000001',
      name: 'Verified Block B Hydrant',
      category: 'FIRE_HYDRANT',
      address: 'Block B, service road',
      block: 'Block B',
      contact_phone: '+880123456789',
      secondary_phone: null,
      latitude: 23.808,
      longitude: 90.420,
      is_verified: true,
      verification_status: 'VERIFIED',
      operational_hours: '24/7',
      last_inspected_at: '2026-11-01T10:00:00.000Z',
      verified_by_user_id: bwaOfficerId
    },
    {
      id: '73000000-0000-4000-8000-000000000002',
      name: 'Unverified Hydrant',
      category: 'WATER_HYDRANT',
      address: 'Unknown location',
      block: 'Block C',
      contact_phone: '+880123456700',
      latitude: 23.809,
      longitude: 90.421,
      is_verified: false,
      verification_status: 'PENDING_VERIFICATION'
    },
    {
      id: '73000000-0000-4000-8000-000000000003',
      name: 'Verified Hospital',
      category: 'HOSPITAL',
      address: 'Bashundhara',
      block: 'Block A',
      contact_phone: '+880123450000',
      latitude: 23.81,
      longitude: 90.422,
      is_verified: true,
      verification_status: 'VERIFIED'
    }
  );

  const safetyMapResponse = await request(app)
    .get('/api/safety/map')
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(
    safetyMapResponse.status === 200 &&
    safetyMapResponse.body.data.hazard_zones.length === 1 &&
    safetyMapResponse.body.data.hydrants.length === 1 &&
    safetyMapResponse.body.data.hydrants[0].name ===
      'Verified Block B Hydrant' &&
    !JSON.stringify(safetyMapResponse.body).includes(bwaOfficerId),
    'Safety map shows active hazards and verified hydrants without exposing author identifiers'
  );

  const resourcesResponse = await request(app)
    .get('/api/safety/resources')
    .set('Authorization', `Bearer ${citizenToken}`);
  assert(
    resourcesResponse.status === 200 &&
    resourcesResponse.body.data.resources.length === 2 &&
    resourcesResponse.body.data.resources.every(
      resource => resource.verification_status === 'VERIFIED'
    ) &&
    !JSON.stringify(resourcesResponse.body).includes(bwaOfficerId),
    'Emergency resource locator exposes verified resources only'
  );

  const originalQuery = db.query;
  let databaseFailureResponse;
  db.query = async (text, params) => {
    if (text.toUpperCase().includes('FROM EMERGENCY_RESOURCES')) {
      throw new Error('simulated safety-resource database failure');
    }
    return originalQuery(text, params);
  };
  try {
    databaseFailureResponse = await request(app)
      .get('/api/safety/resources')
      .set('Authorization', `Bearer ${citizenToken}`);
  } finally {
    db.query = originalQuery;
  }
  assert(
    databaseFailureResponse.status === 500 &&
    databaseFailureResponse.body.success === false,
    'Safety resource database failures return an explicit API error'
  );

  console.log('\n--- Group 7: Report Integration Tests Completed ---');
  console.log('\n===============================================================');
  console.log(` ALL ${passedCount}/${totalCount} PHASE 2 AUTHENTICATION & SECURITY TESTS PASSED!`);
  console.log('===============================================================\n');
}

runTests().catch((err) => {
  console.error('\n[FATAL TEST RUN ERROR]:', err);
  process.exit(1);
});
