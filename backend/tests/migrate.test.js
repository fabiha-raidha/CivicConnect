/**
 * CivicConnect Migration Runner Test Suite  (migrate.test.js)
 *
 * Tests 1–10  Carried forward and re-verified in this session.
 * Tests 11–14 New tests added in this session.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ENVIRONMENT — ALL TESTS ARE SIMULATIONS
 * ═══════════════════════════════════════════════════════════════════════════
 * No real PostgreSQL instance is available (psql / docker absent).
 * Every test uses SimulatedPgClient — a JavaScript object emulating the pg
 * client interface including:
 *   • information_schema.tables responses
 *   • pg_try_advisory_lock / pg_advisory_unlock semantics
 *   • BEGIN / COMMIT / ROLLBACK with snapshot-based rollback
 *   • Single-shot injected errors for failure simulation
 *
 * Live PostgreSQL verification remains PENDING until Supabase credentials
 * are configured and the migration runner is authorised to connect.
 * ═══════════════════════════════════════════════════════════════════════════
 */

'use strict';

const assert = require('assert');
const {
  runMigrations,
  ADVISORY_LOCK_KEY,
  CIVICCONNECT_SIGNATURE_TABLES,
  CIVICCONNECT_TIER1_TABLES,
  CIVICCONNECT_TIER2_TABLES,
  TIER2_MATCH_THRESHOLD,
} = require('../src/scripts/migrate');

// ── SimulatedPgClient ────────────────────────────────────────────────────────
class SimulatedPgClient {
  constructor () {
    this.tables             = new Set();   // tables "visible" in information_schema
    this.migrations         = new Map();   // version → record
    this.lockHeld           = false;
    this.injectedError      = null;        // thrown on next matching query
    this.errorTriggerSQL    = null;        // substring match (null = any query)
    this.inTransaction      = false;
    this.snapshot           = null;
    this.queries            = [];
    // Simulate unexpected schema_migrations columns
    this.badTrackingStructure = false;
  }

  async query (sql, params = []) {
    const trimmed = sql.trim();
    const upper   = trimmed.toUpperCase().replace(/\s+/g, ' ');
    this.queries.push({ sql: trimmed, params });

    // Injected error (single-shot, optional SQL substring trigger)
    if (this.injectedError) {
      const shouldFire = this.errorTriggerSQL === null ||
                         trimmed.toUpperCase().includes(this.errorTriggerSQL.toUpperCase());
      if (shouldFire) {
        const err = this.injectedError;
        this.injectedError   = null;
        this.errorTriggerSQL = null;
        throw err;
      }
    }

    // Advisory lock
    if (upper.includes('PG_TRY_ADVISORY_LOCK')) {
      if (this.lockHeld) return { rows: [{ acquired: false }] };
      this.lockHeld = true;
      return { rows: [{ acquired: true }] };
    }
    if (upper.includes('PG_ADVISORY_UNLOCK')) {
      this.lockHeld = false;
      return { rows: [{ pg_advisory_unlock: true }] };
    }

    // Transactions
    if (upper === 'BEGIN') {
      this.inTransaction = true;
      this.snapshot = { tables: new Set(this.tables), migrations: new Map(this.migrations) };
      return { rowCount: 0, rows: [] };
    }
    if (upper === 'COMMIT') {
      this.inTransaction = false;
      this.snapshot = null;
      return { rowCount: 0, rows: [] };
    }
    if (upper === 'ROLLBACK') {
      if (this.snapshot) {
        this.tables     = new Set(this.snapshot.tables);
        this.migrations = new Map(this.snapshot.migrations);
      }
      this.inTransaction = false;
      this.snapshot = null;
      return { rowCount: 0, rows: [] };
    }

    // information_schema: schema_migrations existence check
    if (upper.includes('INFORMATION_SCHEMA.TABLES') &&
        upper.includes('SCHEMA_MIGRATIONS') &&
        !upper.includes('ANY')) {
      return { rows: [{ exists: this.tables.has('schema_migrations') }] };
    }

    // information_schema: ANY signature table probe
    if (upper.includes('INFORMATION_SCHEMA.TABLES') && upper.includes('ANY')) {
      const found = CIVICCONNECT_SIGNATURE_TABLES
        .filter(t => this.tables.has(t))
        .map(t => ({ table_name: t }));
      return { rows: found };
    }

    // CREATE TABLE IF NOT EXISTS schema_migrations
    if (upper.startsWith('CREATE TABLE IF NOT EXISTS SCHEMA_MIGRATIONS')) {
      this.tables.add('schema_migrations');
      return { rowCount: 0, rows: [] };
    }

    // SELECT from schema_migrations
    if (upper.includes('FROM SCHEMA_MIGRATIONS')) {
      if (!this.tables.has('schema_migrations')) {
        throw new Error('relation "schema_migrations" does not exist');
      }
      if (this.badTrackingStructure) {
        throw new Error('column "version" of relation "schema_migrations" does not exist');
      }
      const rows = Array.from(this.migrations.values())
        .sort((a, b) => a.version.localeCompare(b.version));
      return { rowCount: rows.length, rows };
    }

    // INSERT INTO schema_migrations
    if (upper.startsWith('INSERT INTO SCHEMA_MIGRATIONS')) {
      if (!this.tables.has('schema_migrations')) {
        throw new Error('relation "schema_migrations" does not exist');
      }
      const version = params[0];
      const name    = params[1];
      if (!this.migrations.has(version)) {
        this.migrations.set(version, { version, name, executed_at: new Date() });
      }
      return { rowCount: 1, rows: [] };
    }

    // Generic DDL — track created tables
    for (const m of trimmed.matchAll(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)/gi
    )) {
      this.tables.add(m[1].toLowerCase());
    }

    return { rowCount: 1, rows: [] };
  }

  release () { /* no-op */ }
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function makeClient (preExistingTables = [], preAppliedVersions = []) {
  const c = new SimulatedPgClient();
  for (const t of preExistingTables)     c.tables.add(t);
  for (const v of preAppliedVersions)
    c.migrations.set(v, { version: v, name: `${v}_migration.sql`, executed_at: new Date('2026-11-20') });
  return c;
}

// ── Main test runner ─────────────────────────────────────────────────────────
async function runTests () {
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(' CivicConnect — Migration Runner Test Suite');
  console.log(' [SIMULATION] In-Memory PostgreSQL Simulation Engine');
  console.log('═══════════════════════════════════════════════════════════════\n');

  let passed = 0;
  const total = 14;

  // ── TESTS 1–6: Core lifecycle (carried forward) ───────────────────────────

  console.log('--- Test 1: Completely empty database ---');
  {
    const c   = makeClient();
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.success,      true);
    assert.strictEqual(res.appliedCount, 3);
    assert.strictEqual(res.skippedCount, 0);
    assert(c.tables.has('schema_migrations'));
    assert(c.migrations.has('001'));
    assert(c.migrations.has('002'));
    assert(c.migrations.has('003'));
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 1: Clean bootstrap — applies 001, 002, 003; lock released\n');
  passed++;

  console.log('--- Test 2: Tracking table present, 0 migrations recorded ---');
  {
    const c   = makeClient(['schema_migrations'], []);
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.success,      true);
    assert.strictEqual(res.appliedCount, 3);
    assert.strictEqual(res.skippedCount, 0);
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 2: Empty tracking table — applies all 3 migrations\n');
  passed++;

  console.log('--- Test 3: Partial history — 001 already applied ---');
  {
    const c   = makeClient(['schema_migrations'], ['001']);
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.appliedCount, 2);
    assert.strictEqual(res.skippedCount, 1);
    assert(c.migrations.has('002'));
    assert(c.migrations.has('003'));
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 3: Skips 001; applies 002 and 003\n');
  passed++;

  console.log('--- Test 4: Partial history — 001 and 002 already applied ---');
  {
    const c   = makeClient(['schema_migrations'], ['001', '002']);
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.appliedCount, 1);
    assert.strictEqual(res.skippedCount, 2);
    assert(c.migrations.has('003'));
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 4: Skips 001 and 002; applies 003\n');
  passed++;

  console.log('--- Test 5: Failed migration — rollback — retry ---');
  {
    const c = makeClient(['schema_migrations'], ['001']);
    c.injectedError   = new Error('syntax error at or near "MALFORMED_SQL"');
    c.errorTriggerSQL = 'CREATE OR REPLACE FUNCTION';

    let caught = null;
    try { await runMigrations({ clientOverride: c, silent: true }); }
    catch (err) { caught = err; }

    assert(caught !== null,          'runner throws on failure');
    assert(!c.migrations.has('002'), 'failed 002 NOT recorded');
    assert(!c.migrations.has('003'), '003 not attempted');
    assert(!c.inTransaction,         'transaction rolled back');
    assert(!c.lockHeld,              'lock released after failure');

    // Retry
    const retry = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(retry.success,      true);
    assert.strictEqual(retry.appliedCount, 2);
    assert(!c.lockHeld, 'lock released after retry');
  }
  console.log('✅ [PASS] Test 5: Failure triggers ROLLBACK; version not recorded; lock released; retry succeeds\n');
  passed++;

  console.log('--- Test 6: All migrations applied — idempotency ---');
  {
    const c   = makeClient(['schema_migrations'], ['001', '002', '003']);
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.appliedCount, 0);
    assert.strictEqual(res.skippedCount, 3);
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 6: All migrations skipped safely (idempotent)\n');
  passed++;

  // ── TESTS 7–10: Safety (carried forward) ─────────────────────────────────

  console.log('--- Test 7: CivicConnect tier-1 table present, no history ---');
  {
    // 'hazard_zones' is tier-1 — one match is conclusive
    const c   = makeClient(['hazard_zones']);
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.reason,  'EXISTING_TABLES_NO_HISTORY');
    assert.strictEqual(res.appliedCount, 0);
    assert(!c.tables.has('schema_migrations'), 'tracking table NOT created');
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 7: Single tier-1 table → hard stop (EXISTING_TABLES_NO_HISTORY)\n');
  passed++;

  console.log('--- Test 8: Unrelated database tables — no signature match ---');
  {
    const c   = makeClient(['orders', 'customers', 'products', 'invoices']);
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.success,      true,  'runner treats as clean DB');
    assert.strictEqual(res.appliedCount, 3,     'all 3 migrations applied');
    assert(c.tables.has('schema_migrations'));
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 8: Unrelated tables do not trigger false detection; bootstrap proceeds\n');
  passed++;

  console.log('--- Test 9: Concurrent migration — second process blocked ---');
  {
    const c = makeClient(['schema_migrations'], []);
    c.lockHeld = true;   // simulates another process holding the lock
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.reason,  'CONCURRENT_MIGRATION');
    assert.strictEqual(res.appliedCount, 0);
    // Existing lock state is unchanged
    assert(c.lockHeld, 'existing holder still holds lock');
  }
  console.log('✅ [PASS] Test 9: Concurrent migration blocked by advisory lock\n');
  passed++;

  console.log('--- Test 10: Lock released after migration failure ---');
  {
    const c = makeClient(['schema_migrations'], ['001']);
    c.injectedError   = new Error('connection reset by peer');
    c.errorTriggerSQL = null;   // fire on very next query (BEGIN)

    let caught = null;
    try { await runMigrations({ clientOverride: c, silent: true }); }
    catch (err) { caught = err; }

    assert(caught !== null,          'runner re-throws the error');
    assert(!c.lockHeld,              'advisory lock released despite failure');
    assert(!c.migrations.has('002'), '002 not falsely recorded');
  }
  console.log('✅ [PASS] Test 10: Advisory lock always released — even when migration throws\n');
  passed++;

  // ── TESTS 11–14: New tests for this session ───────────────────────────────

  console.log('--- Test 11: Two tier-2 tables present — threshold met, hard stop ---');
  {
    // 'users' + 'reports' are tier-2; 2 matches ≥ TIER2_MATCH_THRESHOLD
    const c   = makeClient(['users', 'reports']);
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.success, false,                       'runner stops');
    assert.strictEqual(res.reason,  'EXISTING_TABLES_NO_HISTORY','correct reason');
    assert(!c.tables.has('schema_migrations'), 'tracking table NOT created');
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 11: Two tier-2 tables → threshold met → hard stop\n');
  passed++;

  console.log('--- Test 12: One tier-2 table only — ambiguous, treated as clean ---');
  {
    // Only 'users' present (1 tier-2 match, below threshold)
    // Runner should warn and proceed with bootstrap
    const c   = makeClient(['users']);
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.success,      true,  'runner treats as clean DB (ambiguous)');
    assert.strictEqual(res.appliedCount, 3,     'all 3 migrations applied');
    assert(c.tables.has('schema_migrations'), 'tracking table bootstrapped');
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 12: Single common-name table → ambiguous warning → bootstrap proceeds\n');
  passed++;

  console.log('--- Test 13: Unexpected schema_migrations structure ---');
  {
    // schema_migrations exists but has wrong columns (simulated by badTrackingStructure flag)
    const c = makeClient(['schema_migrations'], []);
    c.badTrackingStructure = true;
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.success, false,                         'runner stops');
    assert.strictEqual(res.reason,  'UNEXPECTED_TRACKING_STRUCTURE','correct reason');
    assert.strictEqual(res.appliedCount, 0,                        'nothing applied');
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 13: Unexpected schema_migrations columns → safe stop (UNEXPECTED_TRACKING_STRUCTURE)\n');
  passed++;

  console.log('--- Test 14: Mix of tier-1 and tier-2 tables — tier-1 triggers conclusive stop ---');
  {
    // Only one tier-2 table ('users') but also one tier-1 ('hazard_zones')
    // tier-1 alone is conclusive → hard stop regardless of tier-2 count
    const c   = makeClient(['users', 'hazard_zones']);
    const res = await runMigrations({ clientOverride: c, silent: true });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.reason,  'EXISTING_TABLES_NO_HISTORY');
    assert(!c.lockHeld, 'lock released');
  }
  console.log('✅ [PASS] Test 14: Tier-1 table present alongside tier-2 → conclusive CivicConnect detection → hard stop\n');
  passed++;

  // ── Summary ──────────────────────────────────────────────────────────────
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(` ALL ${passed}/${total} MIGRATION RUNNER TESTS PASSED`);
  console.log(' [SIMULATION] No real PostgreSQL engine was used.');
  console.log('═══════════════════════════════════════════════════════════════\n');
}

runTests().catch(err => {
  console.error('\n❌ [FATAL]', err.message);
  console.error(err.stack);
  process.exit(1);
});
