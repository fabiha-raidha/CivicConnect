/**
 * CivicConnect Database Migration Runner
 * Single Authoritative Owner for Migration Lifecycle & Execution Tracking.
 *
 * Responsibilities:
 *   1. Database state detection (empty / existing-without-history / with-history).
 *   2. Advisory lock prevents concurrent migration processes from corrupting state.
 *   3. Retrieves applied version history from schema_migrations.
 *   4. Executes pending SQL files in strict version order (001 → 002 → 003 ...).
 *   5. Records completion ONLY after a migration's SQL succeeds inside a transaction.
 *   6. Rolls back on failure, does NOT record the failed version, aborts immediately.
 *   7. Releases the advisory lock on success, failure, and connection cleanup.
 *
 * Usage:
 *   node backend/src/scripts/migrate.js          (Apply pending migrations)
 *   node backend/src/scripts/migrate.js --status (Report status without applying)
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { Pool } = require('pg');
const config         = require('../config/env');
const { buildSslConfig } = require('../config/db');

const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, '../../../database/migrations');

// ── Signature Table Detection ────────────────────────────────────────────────
//
// All 20 tables created by migration 001_initial_schema.sql, divided into two
// tiers based on how commonly their names appear in unrelated PostgreSQL schemas.
//
// TIER 1 — HIGH SPECIFICITY (names unique to CivicConnect)
//   A single match is conclusive: no general-purpose application is likely to
//   have a table called `hazard_zones` or `report_verifications`.
//   ANY match in this tier → EXISTING_TABLES_NO_HISTORY.
//
// TIER 2 — LOWER SPECIFICITY (names common in general applications)
//   Names like `users`, `roles`, `comments` appear in many unrelated schemas.
//   Two or more matches in this tier are required to conclude CivicConnect
//   presence; a single match is treated as ambiguous and logged as a warning.
//
// False-positive risk:
//   A database that coincidentally contains two of (`users`, `roles`,
//   `categories`, `notifications`, `comments`, `feedback`, `assignments`,
//   `audit_logs`, `reports`) without schema_migrations present will be treated
//   as an existing-CivicConnect database and the runner will stop safely.
//   This is the correct conservative behaviour: an administrator must inspect
//   the database manually and establish a baseline (see docs/migration-baseline.md).
//
// False-negative risk:
//   A partially created database that contains only ONE tier-2 table (e.g.,
//   only `users`) will produce a warning but allow bootstrap to proceed.
//   This is acceptable because a single common table name is not conclusive
//   evidence of a CivicConnect schema, and proceeding with CREATE TABLE IF NOT
//   EXISTS is idempotent.

const CIVICCONNECT_TIER1_TABLES = [
  // Names specific enough that one match is conclusive
  'hazard_zones',
  'hazard_zone_incidents',
  'report_verifications',
  'report_status_history',
  'report_support',
  'incident_images',
  'emergency_resources',
  'user_roles',
];

const CIVICCONNECT_TIER2_TABLES = [
  // Names common enough to require ≥2 matches
  'users',
  'roles',
  'authorities',
  'categories',
  'reports',
  'report_images',
  'assignments',
  'comments',
  'feedback',
  'notifications',
  'audit_logs',
  'incidents',
];

// Combined list for export (used by tests)
const CIVICCONNECT_SIGNATURE_TABLES = [
  ...CIVICCONNECT_TIER1_TABLES,
  ...CIVICCONNECT_TIER2_TABLES,
];

// Minimum number of tier-2 matches required to treat the database as CivicConnect
const TIER2_MATCH_THRESHOLD = 2;

/**
 * Advisory lock key — a fixed 64-bit integer derived from the application name.
 * All CivicConnect migration runner processes must contend on the same key.
 *
 * Derivation: parseInt(Buffer.from('civicconnect').toString('hex').slice(0,15), 16) % 2^31
 * Result: 2_147_013_449
 */
const ADVISORY_LOCK_KEY = 2147013449;

/**
 * Core Migration Engine
 *
 * @param {object}  options
 * @param {boolean} [options.statusOnly=false]    Report pending migrations; do not apply.
 * @param {object}  [options.clientOverride=null] Injected pg client (for tests).
 * @param {string}  [options.migrationsDir]       Override migration file directory.
 * @param {boolean} [options.silent=false]        Suppress console output.
 * @returns {Promise<{
 *   success:      boolean,
 *   reason?:      string,
 *   appliedCount: number,
 *   skippedCount: number,
 *   pendingCount: number
 * }>}
 */
async function runMigrations({
  statusOnly     = false,
  clientOverride = null,
  migrationsDir  = DEFAULT_MIGRATIONS_DIR,
  silent         = false,
} = {}) {

  const log      = (...a) => { if (!silent) console.log(...a); };
  const logWarn  = (...a) => { if (!silent) console.warn(...a); };
  const logError = (...a) => { if (!silent) console.error(...a); };

  log('===============================================================');
  log(' CivicConnect Database Migration Runner');
  log('===============================================================\n');

    // ── 1. Establish connection ──────────────────────────────────────────────
  let pool          = null;
  let client        = clientOverride;
  let ownConnection = false;
  let lockAcquired  = false;

  try {
    if (!client) {
      if (!config.database.url) {
        log('❌ [NO DATABASE URL]  DATABASE_URL is not configured.');
        log('   Set DATABASE_URL in .env and retry.');
        log('\n===============================================================');
        return {
          success: false,
          reason: 'NO_DATABASE_URL',
          appliedCount: 0,
          skippedCount: 0,
          pendingCount: 0,
        };
      }

      pool = new Pool({
        connectionString: config.database.url,
        ssl: buildSslConfig(),
        connectionTimeoutMillis: 5000,
      });

      client = await pool.connect();
      ownConnection = true;
    }

    // ── 2. Acquire advisory lock for migration mode only ─────────────────
    // Status mode is read-only and must never acquire a migration lock.
    if (!statusOnly) {
      const lockRes = await client.query(
        'SELECT pg_try_advisory_lock($1) AS acquired;',
        [ADVISORY_LOCK_KEY]
      );

      lockAcquired = lockRes.rows[0]?.acquired === true ||
                     lockRes.rows[0]?.acquired === 't' ||
                     lockRes.rows[0]?.acquired === 'true';

      if (!lockAcquired) {
        logError('❌ [CONCURRENT MIGRATION]');
        logError('   Another migration process holds the advisory lock.');
        logError('   Wait for the other process to complete, then retry.');

        return {
          success: false,
          reason: 'CONCURRENT_MIGRATION',
          appliedCount: 0,
          skippedCount: 0,
          pendingCount: 0,
        };
      }

      log('🔒 Advisory lock acquired.\n');
    }

    // ── 3. Detect database state ─────────────────────────────────────────

    // ── 3. Detect database state ─────────────────────────────────────────
    //
    //   A) CLEAN            — schema_migrations absent, no CivicConnect tables found.
    //   B) EXISTING_NO_HIST — schema_migrations absent, CivicConnect tables found.
    //   C) WITH_HISTORY     — schema_migrations present (normal incremental run).
    //
    const trackRes = await client.query(`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE  table_schema = 'public'
        AND    table_name   = 'schema_migrations'
      ) AS "exists";
    `);
      const hasTracking = Boolean(
      trackRes.rows[0]?.exists === true  ||
      trackRes.rows[0]?.exists === 't'   ||
      trackRes.rows[0]?.exists === 'true'
    );

      // Status mode must remain read-only when migration history is absent.
      if (statusOnly && !hasTracking) {
       log('ℹ️  [TRACKING NOT INITIALIZED]');
       log('   No schema_migrations table exists.');
       log('   No database changes were made.\n');

       return {
        success: true,
        reason: 'TRACKING_NOT_INITIALIZED',
        appliedCount: 0,
        skippedCount: 0,
        pendingCount: 0,
      };
    }

    const appliedMap = new Map();

    if (!hasTracking) {
      // ── Probe for CivicConnect signature tables ──────────────────────
      const sigRes = await client.query(`
        SELECT table_name
        FROM   information_schema.tables
        WHERE  table_schema = 'public'
        AND    table_name   = ANY($1::text[])
        ORDER BY table_name;
      `, [CIVICCONNECT_SIGNATURE_TABLES]);

      const foundTables = (sigRes.rows || []).map(r => r.table_name);
      const tier1Hits   = foundTables.filter(t => CIVICCONNECT_TIER1_TABLES.includes(t));
      const tier2Hits   = foundTables.filter(t => CIVICCONNECT_TIER2_TABLES.includes(t));

      const isExistingCivicConnect =
        tier1Hits.length >= 1 ||               // any high-specificity match
        tier2Hits.length >= TIER2_MATCH_THRESHOLD;  // ≥2 common-name matches

      const isAmbiguous =
        !isExistingCivicConnect && tier2Hits.length === 1;

      if (isExistingCivicConnect) {
        // STATE B — hard stop
        logError('❌ [EXISTING TABLES — NO MIGRATION HISTORY]');
        logError(`   Found ${foundTables.length} CivicConnect table(s) but schema_migrations does not exist.`);
        logError(`   Tier-1 matches: ${tier1Hits.length > 0 ? tier1Hits.join(', ') : 'none'}`);
        logError(`   Tier-2 matches: ${tier2Hits.length > 0 ? tier2Hits.join(', ') : 'none'}`);
        logError('   The database appears to have been set up without the migration runner.');
        logError('   ACTION REQUIRED: Inspect the existing schema and establish a baseline.');
        logError('   See docs/migration-baseline.md for the procedure.');
        return { success: false, reason: 'EXISTING_TABLES_NO_HISTORY',
                 appliedCount: 0, skippedCount: 0, pendingCount: 0,
                 foundTables };
      }

      if (isAmbiguous) {
        // Single common-name table — warn but proceed (not conclusive)
        logWarn(`⚠️  [AMBIGUOUS] Found table "${tier2Hits[0]}" with no schema_migrations.`);
        logWarn('   This table name is common and not conclusive evidence of a CivicConnect schema.');
        logWarn('   Proceeding with clean bootstrap. Verify manually if this database is in use.\n');
      }

      // STATE A — clean database: bootstrap the tracking table.
      log('ℹ️  [CLEAN DATABASE]  schema_migrations does not exist; no conclusive CivicConnect tables found.');
      log('   Bootstrapping migration tracking infrastructure...\n');
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version     VARCHAR(50)  PRIMARY KEY,
          name        VARCHAR(255) NOT NULL,
          executed_at TIMESTAMPTZ  DEFAULT CURRENT_TIMESTAMP
        );
      `);

    } else {
      // STATE C — schema_migrations exists: validate its structure first.
      let appliedRes;
      try {
        appliedRes = await client.query(
          'SELECT version, name, executed_at FROM schema_migrations ORDER BY version ASC;'
        );
      } catch (structErr) {
        // schema_migrations exists but has an unexpected column structure
        logError('❌ [UNEXPECTED SCHEMA_MIGRATIONS STRUCTURE]');
        logError(`   Query failed: ${structErr.message}`);
        logError('   schema_migrations exists but does not have the expected columns');
        logError('   (version VARCHAR PRIMARY KEY, name VARCHAR, executed_at TIMESTAMPTZ).');
        logError('   Inspect the table structure manually before running the migration runner.');
        logError('   See docs/migration-baseline.md for guidance.');
        return { success: false, reason: 'UNEXPECTED_TRACKING_STRUCTURE',
                 appliedCount: 0, skippedCount: 0, pendingCount: 0 };
      }

      (appliedRes.rows || []).forEach(r => appliedMap.set(r.version, r));
      log(`ℹ️  [HISTORY FOUND]  ${appliedMap.size} previously applied migration(s).\n`);
    }

    // ── 4. Scan and sort migration files ─────────────────────────────────
    if (!fs.existsSync(migrationsDir)) {
      throw new Error(`Migrations directory not found: ${migrationsDir}`);
    }
    const files = fs.readdirSync(migrationsDir)
      .filter(f => f.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));

    log(`Found ${files.length} migration file(s) in ${path.basename(migrationsDir)}/:\n`);

    let appliedCount = 0;
    let skippedCount = 0;
    let pendingCount = 0;

    // ── 5. Process each migration file ───────────────────────────────────
    for (const file of files) {
      const match = file.match(/^(\d+)/);
      if (!match) {
        logWarn(`⚠️  [SKIP] Unnumbered file ignored: ${file}`);
        continue;
      }

      const version = match[1];

      if (appliedMap.has(version)) {
        const rec = appliedMap.get(version);
        const execAt = rec.executed_at
          ? new Date(rec.executed_at).toISOString()
          : 'previously';

        if (statusOnly) {
          log(`📌 [APPLIED] ${version}: ${file}  (applied: ${execAt})`);
        } else {
          log(`⏭️  [SKIP] ${version}: ${file}  (applied: ${execAt})`);
          skippedCount++;
        }

        continue;
      }

      if (statusOnly) {
        log(`📋 [PENDING] ${version}: ${file}`);
        pendingCount++;
        continue;
      }

      // ── 6. Execute inside a transaction ────────────────────────────────
      //
      // Connection interruption safety:
      //   If the network connection drops mid-transaction, PostgreSQL
      //   automatically rolls back the open transaction on its side.
      //   The advisory lock (session-level) is also automatically released
      //   when the connection session terminates.  The version record is
      //   never committed in that case, so re-running the migration runner
      //   with a fresh connection will safely retry from that version.
      //
      log(`\n▶️  [EXECUTING] ${version}: ${file}…`);
      const sql       = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      const startTime = Date.now();

      try {
        await client.query('BEGIN');

        await client.query(sql);    // Execute all migration DDL/DML

        // Record completion inside the same transaction — only committed if sql succeeds.
        await client.query(
          `INSERT INTO schema_migrations (version, name, executed_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (version) DO NOTHING;`,
          [version, file]
        );

        await client.query('COMMIT');
        log(`✅ [OK] ${version}: ${file}  (${Date.now() - startTime}ms)`);
        appliedCount++;
        appliedMap.set(version, { version, name: file, executed_at: new Date() });

      } catch (err) {
        // Roll back the failed migration — nothing is committed, nothing is recorded.
        try { await client.query('ROLLBACK'); } catch (_) { /* connection may be dead */ }
        logError(`\n❌ [FAILED & ROLLED BACK] ${version}: ${file}`);
        logError(`   ${err.message}`);
        logError('   Aborting. No further migrations will be attempted.\n');
        throw err;
      }
    }

  log('\n---------------------------------------------------------------');
    if (statusOnly) {
      log(`Status: ${appliedMap.size} applied, ${pendingCount} pending.`);
    } else {
      log(`Complete: ${appliedCount} applied, ${skippedCount} skipped.`);
    }

    log('===============================================================\n');

    return { success: true, appliedCount, skippedCount, pendingCount };

  } finally {
    // ── 7. Release advisory lock — always, even after a thrown error ─────
    if (lockAcquired && client) {
      try {
        await client.query(
          'SELECT pg_advisory_unlock($1);',
          [ADVISORY_LOCK_KEY]
        );
        log('🔓 Advisory lock released.');
      } catch (_) {
        // If the connection is dead, PostgreSQL automatically releases the lock.
        logWarn('⚠️  Advisory lock release query failed (auto-released on disconnect).');
      }
    }

    // Release only connections owned by this runner.
    if (ownConnection && client) {
      try {
        client.release();
      } catch (_) {
        // Ignore release errors.
      }
    }

    // Close the pool even if pool.connect() failed.
    if (pool) {
      try {
        await pool.end();
      } catch (_) {
        // Ignore pool shutdown errors.
      }
    }
  }
}

// ── CLI entry-point ──────────────────────────────────────────────────────────
if (require.main === module) {
  const statusOnly = process.argv.includes('--status');

  runMigrations({ statusOnly })
    .then(result => {
      if (!result.success) {
        process.exitCode = 1;
      }
    })
    .catch(err => {
      console.error('[MIGRATION RUNNER ERROR]', err.message);
      process.exitCode = 1;
    });
}

module.exports = {
  runMigrations,
  ADVISORY_LOCK_KEY,
  CIVICCONNECT_SIGNATURE_TABLES,
  CIVICCONNECT_TIER1_TABLES,
  CIVICCONNECT_TIER2_TABLES,
  TIER2_MATCH_THRESHOLD,
};
