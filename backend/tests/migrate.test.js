
/**
 * CivicConnect Migration Runner Test Suite (migrate.test.js)
 *
 * Tests 1–10: Carried forward and re-verified.
 * Tests 11–16: Safety and read-only status tests.
 *
 * ============================================================================
 * ENVIRONMENT — ALL TESTS ARE SIMULATIONS
 * ============================================================================
 * No real PostgreSQL instance is used.
 *
 * Every test uses SimulatedPgClient — a JavaScript object emulating the pg
 * client interface, including:
 *   - information_schema.tables responses
 *   - pg_try_advisory_lock / pg_advisory_unlock semantics
 *   - BEGIN / COMMIT / ROLLBACK with snapshot-based rollback
 *   - Single-shot injected errors for failure simulation
 *
 * Live PostgreSQL verification remains PENDING until Supabase credentials
 * are configured and the migration runner is authorised to connect.
 * ============================================================================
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

// ============================================================================
// SimulatedPgClient
// ============================================================================

class SimulatedPgClient {
  constructor() {
    this.tables = new Set();
    this.migrations = new Map();

    this.lockHeld = false;

    this.injectedError = null;
    this.errorTriggerSQL = null;

    this.inTransaction = false;
    this.snapshot = null;

    this.queries = [];

    // Simulate unexpected schema_migrations columns.
    this.badTrackingStructure = false;
  }

  async query(sql, params = []) {
    const trimmed = sql.trim();
    const upper = trimmed.toUpperCase().replace(/\s+/g, ' ');

    this.queries.push({ sql: trimmed, params });

    // ------------------------------------------------------------------------
    // Injected error (single-shot, optional SQL substring trigger)
    // ------------------------------------------------------------------------

    if (this.injectedError) {
      const shouldFire =
        this.errorTriggerSQL === null ||
        trimmed.toUpperCase().includes(
          this.errorTriggerSQL.toUpperCase()
        );

      if (shouldFire) {
        const err = this.injectedError;

        this.injectedError = null;
        this.errorTriggerSQL = null;

        throw err;
      }
    }

    // ------------------------------------------------------------------------
    // Advisory lock
    // ------------------------------------------------------------------------

    if (upper.includes('PG_TRY_ADVISORY_LOCK')) {
      if (this.lockHeld) {
        return { rows: [{ acquired: false }] };
      }

      this.lockHeld = true;

      return { rows: [{ acquired: true }] };
    }

    if (upper.includes('PG_ADVISORY_UNLOCK')) {
      this.lockHeld = false;

      return {
        rows: [{ pg_advisory_unlock: true }],
      };
    }

    // ------------------------------------------------------------------------
    // Transactions
    // ------------------------------------------------------------------------

    if (upper === 'BEGIN') {
      this.inTransaction = true;

      this.snapshot = {
        tables: new Set(this.tables),
        migrations: new Map(this.migrations),
      };

      return { rowCount: 0, rows: [] };
    }

    if (upper === 'COMMIT') {
      this.inTransaction = false;
      this.snapshot = null;

      return { rowCount: 0, rows: [] };
    }

    if (upper === 'ROLLBACK') {
      if (this.snapshot) {
        this.tables = new Set(this.snapshot.tables);
        this.migrations = new Map(this.snapshot.migrations);
      }

      this.inTransaction = false;
      this.snapshot = null;

      return { rowCount: 0, rows: [] };
    }

    // ------------------------------------------------------------------------
    // information_schema: schema_migrations existence check
    // ------------------------------------------------------------------------

    if (
      upper.includes('INFORMATION_SCHEMA.TABLES') &&
      upper.includes('SCHEMA_MIGRATIONS') &&
      !upper.includes('ANY')
    ) {
      return {
        rows: [
          {
            exists: this.tables.has('schema_migrations'),
          },
        ],
      };
    }

    // ------------------------------------------------------------------------
    // information_schema: CivicConnect signature table probe
    // ------------------------------------------------------------------------

    if (
      upper.includes('INFORMATION_SCHEMA.TABLES') &&
      upper.includes('ANY')
    ) {
      const found = CIVICCONNECT_SIGNATURE_TABLES
        .filter(table => this.tables.has(table))
        .map(table => ({ table_name: table }));

      return { rows: found };
    }

    // ------------------------------------------------------------------------
    // CREATE TABLE IF NOT EXISTS schema_migrations
    // ------------------------------------------------------------------------

    if (
      /^CREATE TABLE IF NOT EXISTS (?:PUBLIC\.)?SCHEMA_MIGRATIONS\b/.test(
        upper
      )
    ) {
      this.tables.add('schema_migrations');

      return { rowCount: 0, rows: [] };
    }

    // ------------------------------------------------------------------------
    // SELECT from schema_migrations
    // ------------------------------------------------------------------------

    if (
      /\bFROM\s+(?:PUBLIC\.)?SCHEMA_MIGRATIONS\b/.test(upper)
    ) {
      if (!this.tables.has('schema_migrations')) {
        throw new Error(
          'relation "schema_migrations" does not exist'
        );
      }

      if (this.badTrackingStructure) {
        throw new Error(
          'column "version" of relation "schema_migrations" does not exist'
        );
      }

      const rows = Array.from(this.migrations.values())
        .sort((a, b) => a.version.localeCompare(b.version));

      return {
        rowCount: rows.length,
        rows,
      };
    }

    // ------------------------------------------------------------------------
    // INSERT INTO schema_migrations
    // ------------------------------------------------------------------------

    if (
      /^INSERT INTO (?:PUBLIC\.)?SCHEMA_MIGRATIONS\b/.test(upper)
    ) {
      if (!this.tables.has('schema_migrations')) {
        throw new Error(
          'relation "schema_migrations" does not exist'
        );
      }

      const version = params[0];
      const name = params[1];

      if (!this.migrations.has(version)) {
        this.migrations.set(version, {
          version,
          name,
          executed_at: new Date(),
        });
      }

      return { rowCount: 1, rows: [] };
    }

    // ------------------------------------------------------------------------
    // Generic DDL — track created tables, including schema-qualified names
    // ------------------------------------------------------------------------

    for (const match of trimmed.matchAll(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?([a-zA-Z_][a-zA-Z0-9_]*)/gi
    )) {
      this.tables.add(match[1].toLowerCase());
    }

    return { rowCount: 1, rows: [] };
  }

  release() {
    // No-op.
  }
}

// ============================================================================
// Helpers
// ============================================================================

function makeClient(
  preExistingTables = [],
  preAppliedVersions = []
) {
  const client = new SimulatedPgClient();

  for (const table of preExistingTables) {
    client.tables.add(table);
  }

  for (const version of preAppliedVersions) {
    client.migrations.set(version, {
      version,
      name: `${version}_migration.sql`,
      executed_at: new Date('2026-11-20'),
    });
  }

  return client;
}

// ============================================================================
// Main test runner
// ============================================================================

async function runTests() {
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(' CivicConnect — Migration Runner Test Suite');
  console.log(' [SIMULATION] In-Memory PostgreSQL Simulation Engine');
  console.log('═══════════════════════════════════════════════════════════════\n');

  let passed = 0;
  const total = 16;

  // ==========================================================================
  // TESTS 1–6: Core lifecycle
  // ==========================================================================

  // --------------------------------------------------------------------------
  // Test 1: Completely empty database
  // --------------------------------------------------------------------------

  console.log('--- Test 1: Completely empty database ---');

  {
    const client = makeClient();

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.appliedCount, 9);
    assert.strictEqual(result.skippedCount, 0);

    assert(client.tables.has('schema_migrations'));

    assert(client.migrations.has('001'));
    assert(client.migrations.has('002'));
    assert(client.migrations.has('003'));
    assert(client.migrations.has('004'));
    assert(client.migrations.has('005'));
    assert(client.migrations.has('006'));
    assert(client.migrations.has('007'));
    assert(client.migrations.has('008'));
    assert(client.migrations.has('009'));

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 1: Clean bootstrap — applies migrations 001–009; lock released\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 2: Tracking table present, zero migrations recorded
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 2: Tracking table present, 0 migrations recorded ---'
  );

  {
    const client = makeClient(['schema_migrations'], []);

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.appliedCount, 9);
    assert.strictEqual(result.skippedCount, 0);

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 2: Empty tracking table — applies all 9 migrations\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 3: Partial history — 001 already applied
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 3: Partial history — 001 already applied ---'
  );

  {
    const client = makeClient(
      ['schema_migrations'],
      ['001']
    );

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(result.appliedCount, 8);
    assert.strictEqual(result.skippedCount, 1);

    assert(client.migrations.has('002'));
    assert(client.migrations.has('003'));
    assert(client.migrations.has('004'));
    assert(client.migrations.has('005'));
    assert(client.migrations.has('006'));
    assert(client.migrations.has('007'));
    assert(client.migrations.has('008'));
    assert(client.migrations.has('009'));

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 3: Skips 001; applies migrations 002–009\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 4: Partial history — 001 and 002 already applied
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 4: Partial history — 001 and 002 already applied ---'
  );

  {
    const client = makeClient(
      ['schema_migrations'],
      ['001', '002']
    );

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(result.appliedCount, 7);
    assert.strictEqual(result.skippedCount, 2);

    assert(client.migrations.has('003'));
    assert(client.migrations.has('004'));
    assert(client.migrations.has('005'));
    assert(client.migrations.has('006'));
    assert(client.migrations.has('007'));
    assert(client.migrations.has('008'));
    assert(client.migrations.has('009'));

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 4: Skips 001 and 002; applies migrations 003–009\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 5: Failed migration — rollback — retry
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 5: Failed migration — rollback — retry ---'
  );

  {
    const client = makeClient(
      ['schema_migrations'],
      ['001']
    );

    client.injectedError = new Error(
      'syntax error at or near "MALFORMED_SQL"'
    );

    client.errorTriggerSQL = 'CREATE OR REPLACE FUNCTION';

    let caught = null;

    try {
      await runMigrations({
        clientOverride: client,
        silent: true,
      });
    } catch (err) {
      caught = err;
    }

    assert(caught !== null, 'runner throws on failure');

    assert(
      !client.migrations.has('002'),
      'failed 002 NOT recorded'
    );

    assert(
      !client.migrations.has('003'),
      '003 not attempted'
    );

    assert(
      !client.migrations.has('004'),
      '004 not attempted'
    );

    assert(
      !client.migrations.has('005'),
      '005 not attempted'
    );

    assert(
      !client.migrations.has('006'),
      '006 not attempted'
    );

    assert(
      !client.migrations.has('007'),
      '007 not attempted'
    );

    assert(
      !client.migrations.has('008'),
      '008 not attempted'
    );
    assert(
      !client.migrations.has('009'),
      '009 not attempted'
    );

    assert(
      !client.inTransaction,
      'transaction rolled back'
    );

    assert(
      !client.lockHeld,
      'lock released after failure'
    );

    // Retry after the simulated error has been consumed.
    const retry = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(retry.success, true);
    assert.strictEqual(retry.appliedCount, 8);

    assert(!client.lockHeld, 'lock released after retry');
  }

  console.log(
    '✅ [PASS] Test 5: Failure triggers ROLLBACK; version not recorded; lock released; retry succeeds\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 6: All migrations applied — idempotency
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 6: All migrations applied — idempotency ---'
  );

  {
    const client = makeClient(
      ['schema_migrations'],
      ['001', '002', '003', '004', '005', '006', '007', '008', '009']
    );

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(result.appliedCount, 0);
    assert.strictEqual(result.skippedCount, 9);

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 6: All nine migrations skipped safely (idempotent)\n'
  );

  passed++;

  // ==========================================================================
  // TESTS 7–10: Safety
  // ==========================================================================

  // --------------------------------------------------------------------------
  // Test 7: CivicConnect tier-1 table present, no history
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 7: CivicConnect tier-1 table present, no history ---'
  );

  {
    // hazard_zones is tier-1 — one match is conclusive.
    const client = makeClient(['hazard_zones']);

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(result.success, false);

    assert.strictEqual(
      result.reason,
      'EXISTING_TABLES_NO_HISTORY'
    );

    assert.strictEqual(result.appliedCount, 0);

    assert(
      !client.tables.has('schema_migrations'),
      'tracking table NOT created'
    );

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 7: Single tier-1 table → hard stop (EXISTING_TABLES_NO_HISTORY)\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 8: Unrelated database tables — no signature match
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 8: Unrelated database tables — no signature match ---'
  );

  {
    const client = makeClient([
      'orders',
      'customers',
      'products',
      'invoices',
    ]);

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(
      result.success,
      true,
      'runner treats as clean DB'
    );

    assert.strictEqual(
      result.appliedCount,
      9,
      'all 9 migrations applied'
    );

    assert(client.tables.has('schema_migrations'));

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 8: Unrelated tables do not trigger false detection; bootstrap proceeds\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 9: Concurrent migration — second process blocked
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 9: Concurrent migration — second process blocked ---'
  );

  {
    const client = makeClient(['schema_migrations'], []);

    // Simulates another process holding the lock.
    client.lockHeld = true;

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(result.success, false);

    assert.strictEqual(
      result.reason,
      'CONCURRENT_MIGRATION'
    );

    assert.strictEqual(result.appliedCount, 0);

    // Existing lock state is unchanged.
    assert(
      client.lockHeld,
      'existing holder still holds lock'
    );
  }

  console.log(
    '✅ [PASS] Test 9: Concurrent migration blocked by advisory lock\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 10: Lock released after migration failure
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 10: Lock released after migration failure ---'
  );

  {
    const client = makeClient(
      ['schema_migrations'],
      ['001']
    );

    client.injectedError = new Error(
      'connection reset by peer'
    );

    // Fire on the very next query (BEGIN).
    client.errorTriggerSQL = null;

    let caught = null;

    try {
      await runMigrations({
        clientOverride: client,
        silent: true,
      });
    } catch (err) {
      caught = err;
    }

    assert(
      caught !== null,
      'runner re-throws the error'
    );

    assert(
      !client.lockHeld,
      'advisory lock released despite failure'
    );

    assert(
      !client.migrations.has('002'),
      '002 not falsely recorded'
    );
  }

  console.log(
    '✅ [PASS] Test 10: Advisory lock always released — even when migration throws\n'
  );

  passed++;

  // ==========================================================================
  // TESTS 11–14: Database safety detection
  // ==========================================================================

  // --------------------------------------------------------------------------
  // Test 11: Two tier-2 tables present — threshold met, hard stop
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 11: Two tier-2 tables present — threshold met, hard stop ---'
  );

  {
    // users + reports are tier-2.
    // Two matches meet the TIER2_MATCH_THRESHOLD.
    const client = makeClient([
      'users',
      'reports',
    ]);

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(
      result.success,
      false,
      'runner stops'
    );

    assert.strictEqual(
      result.reason,
      'EXISTING_TABLES_NO_HISTORY',
      'correct reason'
    );

    assert(
      !client.tables.has('schema_migrations'),
      'tracking table NOT created'
    );

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 11: Two tier-2 tables → threshold met → hard stop\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 12: One tier-2 table only — ambiguous, treated as clean
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 12: One tier-2 table only — ambiguous, treated as clean ---'
  );

  {
    // Only users is present (one tier-2 match, below threshold).
    // Runner should warn and proceed with bootstrap.
    const client = makeClient(['users']);

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(
      result.success,
      true,
      'runner treats as clean DB (ambiguous)'
    );

    assert.strictEqual(
      result.appliedCount,
      9,
      'all 9 migrations applied'
    );

    assert(
      client.tables.has('schema_migrations'),
      'tracking table bootstrapped'
    );

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 12: Single common-name table → ambiguous warning → bootstrap proceeds\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 13: Unexpected schema_migrations structure
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 13: Unexpected schema_migrations structure ---'
  );

  {
    // schema_migrations exists but has wrong columns.
    const client = makeClient(
      ['schema_migrations'],
      []
    );

    client.badTrackingStructure = true;

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(
      result.success,
      false,
      'runner stops'
    );

    assert.strictEqual(
      result.reason,
      'UNEXPECTED_TRACKING_STRUCTURE',
      'correct reason'
    );

    assert.strictEqual(
      result.appliedCount,
      0,
      'nothing applied'
    );

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 13: Unexpected schema_migrations columns → safe stop (UNEXPECTED_TRACKING_STRUCTURE)\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 14: Mix of tier-1 and tier-2 tables
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 14: Mix of tier-1 and tier-2 tables — tier-1 triggers conclusive stop ---'
  );

  {
    // One tier-2 table (users) and one tier-1 table (hazard_zones).
    // Tier-1 alone is conclusive.
    const client = makeClient([
      'users',
      'hazard_zones',
    ]);

    const result = await runMigrations({
      clientOverride: client,
      silent: true,
    });

    assert.strictEqual(result.success, false);

    assert.strictEqual(
      result.reason,
      'EXISTING_TABLES_NO_HISTORY'
    );

    assert(!client.lockHeld, 'lock released');
  }

  console.log(
    '✅ [PASS] Test 14: Tier-1 table alongside tier-2 → conclusive CivicConnect detection → hard stop\n'
  );

  passed++;

  // ==========================================================================
  // TESTS 15–16: Read-only status mode
  // ==========================================================================

  // --------------------------------------------------------------------------
  // Test 15: Status mode without migration tracking
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 15: Status mode without migration tracking ---'
  );

  {
    const client = makeClient();

    const result = await runMigrations({
      clientOverride: client,
      statusOnly: true,
      silent: true,
    });

    assert.strictEqual(result.success, true);

    assert.strictEqual(
      result.reason,
      'TRACKING_NOT_INITIALIZED'
    );

    assert(
      !client.tables.has('schema_migrations'),
      'tracking table was not created'
    );

    assert.strictEqual(
      client.migrations.size,
      0,
      'no migration history was recorded'
    );

    assert(
      !client.lockHeld,
      'advisory lock was not acquired'
    );

    assert.strictEqual(
      client.inTransaction,
      false,
      'no transaction was started'
    );

    assert.strictEqual(
      client.queries.length,
      1,
      'only the tracking-table existence check ran'
    );

    assert(
      !client.queries.some(({ sql }) =>
        /^(?:CREATE|INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)
      ),
      'no database mutation was attempted'
    );

    assert(
      !client.queries.some(({ sql }) =>
        /PG_TRY_ADVISORY_LOCK|PG_ADVISORY_UNLOCK/i.test(sql)
      ),
      'no advisory lock query was executed'
    );
  }

  console.log(
    '✅ [PASS] Test 15: Missing tracking table is reported without database changes\n'
  );

  passed++;

  // --------------------------------------------------------------------------
  // Test 16: Status mode with migration tracking
  // --------------------------------------------------------------------------

  console.log(
    '--- Test 16: Status mode with migration tracking ---'
  );

  {
    const client = makeClient(
      ['schema_migrations'],
      []
    );

    const result = await runMigrations({
      clientOverride: client,
      statusOnly: true,
      silent: true,
    });

    assert.strictEqual(result.success, true);

    assert.strictEqual(result.appliedCount, 0);
    assert.strictEqual(result.skippedCount, 0);

    assert.strictEqual(
      result.pendingCount,
      9,
      'all nine migration files are pending'
    );

    assert.strictEqual(
      client.migrations.size,
      0,
      'no migration history was recorded'
    );

    assert(
      !client.lockHeld,
      'advisory lock was not acquired'
    );

    assert.strictEqual(
      client.inTransaction,
      false,
      'no transaction was started'
    );

    assert(
      !client.queries.some(({ sql }) =>
        /^(?:CREATE|INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)
      ),
      'no database mutation was attempted'
    );

    assert(
      !client.queries.some(({ sql }) =>
        /PG_TRY_ADVISORY_LOCK|PG_ADVISORY_UNLOCK/i.test(sql)
      ),
      'no advisory lock query was executed'
    );
  }

  console.log(
    '✅ [PASS] Test 16: Existing tracking reports all nine migrations pending without changes\n'
  );

  passed++;

  // ==========================================================================
  // Summary
  // ==========================================================================

  console.log('═══════════════════════════════════════════════════════════════');
  console.log(` ALL ${passed}/${total} MIGRATION RUNNER TESTS PASSED`);
  console.log(' [SIMULATION] No real PostgreSQL engine was used.');
  console.log('═══════════════════════════════════════════════════════════════\n');
}

// ============================================================================
// Execute tests
// ============================================================================

runTests().catch(err => {
  console.error('\n❌ [FATAL]', err.message);
  console.error(err.stack);
  process.exit(1);
});
