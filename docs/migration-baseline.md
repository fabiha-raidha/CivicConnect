# CivicConnect — Migration Baseline Guide

## Who should read this

This document is for a database administrator or developer who finds that the
CivicConnect migration runner has stopped with:

```
❌ [EXISTING TABLES — NO MIGRATION HISTORY]
```

or

```
❌ [UNEXPECTED SCHEMA_MIGRATIONS STRUCTURE]
```

---

## What `EXISTING_TABLES_NO_HISTORY` means

The migration runner detected one or more CivicConnect application tables in the
target PostgreSQL database but found no `schema_migrations` tracking table.

This means the database was set up without the migration runner — for example,
by executing `database/schema.sql` directly with `psql`, by restoring a dump, or
by applying SQL scripts manually.

**The runner stops immediately and makes no changes.** It cannot know which
migrations have already been applied, so it cannot safely determine what to run next.

> [!CAUTION]
> Do not attempt to fix this by deleting the existing tables and re-running the
> runner. That would destroy all existing data. Instead, follow the baselining
> procedure below.

---

## How the runner detects existing CivicConnect tables

The runner probes `information_schema.tables` for the 20 tables created by
`001_initial_schema.sql`. They are divided into two tiers:

### Tier 1 — High specificity (one match is conclusive)

| Table | Reason it is tier 1 |
| :--- | :--- |
| `hazard_zones` | Specific to CivicConnect emergency/safety domain |
| `hazard_zone_incidents` | Junction of two CivicConnect-specific tables |
| `report_verifications` | CivicConnect moderation workflow |
| `report_status_history` | CivicConnect status audit trail |
| `report_support` | CivicConnect community endorsement feature |
| `incident_images` | CivicConnect fire/safety media |
| `emergency_resources` | CivicConnect emergency directory |
| `user_roles` | Specific compound name matching CivicConnect's RBAC junction |

### Tier 2 — Lower specificity (two or more matches required)

| Table |
| :--- |
| `users`, `roles`, `authorities`, `categories` |
| `reports`, `report_images`, `assignments` |
| `comments`, `feedback`, `notifications` |
| `audit_logs`, `incidents` |

A single tier-2 match is logged as a warning and treated as ambiguous — the runner
proceeds. Two or more tier-2 matches, or any tier-1 match, triggers the hard stop.

---

## Step 1 — Inspect the existing database

Connect to the database using `psql` or the Supabase SQL editor and run:

```sql
-- List all public tables
SELECT table_name
FROM   information_schema.tables
WHERE  table_schema = 'public'
ORDER  BY table_name;
```

Compare the result with the 20 tables in `database/migrations/001_initial_schema.sql`.
Identify which tables exist and which are missing.

```sql
-- Check whether schema_migrations already exists
SELECT EXISTS (
  SELECT 1 FROM information_schema.tables
  WHERE  table_schema = 'public'
  AND    table_name   = 'schema_migrations'
) AS tracking_table_present;
```

```sql
-- If schema_migrations exists, check its contents
SELECT * FROM schema_migrations ORDER BY version;
```

---

## Step 2 — Understand what state the database is in

After inspecting, determine which category applies:

| Situation | Recommended action |
| :--- | :--- |
| All 20 tables present, no `schema_migrations` | Baseline all three migrations (see Step 3) |
| Partial tables (e.g., only 001 tables, not 002 columns) | Baseline 001 only; apply 002 and 003 via the runner |
| `schema_migrations` present but empty | Re-run the migration runner — it will apply all pending files |
| `schema_migrations` present with records | Re-run the runner — it will skip already-applied versions |
| Tables do not match CivicConnect schema | The runner's false-positive triggered; delete `schema_migrations` concern and re-run to bootstrap a fresh schema beside the existing unrelated tables, or use a separate PostgreSQL schema |

> [!IMPORTANT]
> Do not assume that existing tables match the current migration SQL exactly.
> Schema drift (added columns, changed constraints, different defaults) is common.
> Inspect individual table definitions before baselining.

---

## Step 3 — Establish a migration baseline

Baselining means inserting records into `schema_migrations` to tell the runner
that specific migrations have already been applied, **without re-running their SQL**.

### 3a — Create the tracking table if it does not exist

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version     VARCHAR(50)  PRIMARY KEY,
  name        VARCHAR(255) NOT NULL,
  executed_at TIMESTAMPTZ  DEFAULT CURRENT_TIMESTAMP
);
```

### 3b — Record the migrations that are already applied

Insert only the version records that correspond to SQL you have **verified** is
already reflected in the database schema.

```sql
-- Record migration 001 as applied (only if all tables from 001 are present)
INSERT INTO schema_migrations (version, name, executed_at)
VALUES ('001', '001_initial_schema.sql', NOW())
ON CONFLICT (version) DO NOTHING;

-- Record migration 002 as applied (only if all Phase 2 columns/triggers exist)
-- Check: emergency_resources has created_by_user_id, verified_by_user_id, etc.
-- Check: trg_check_user_role_authority trigger exists on user_roles.
-- Check: reports has is_archived and deleted_at columns.
INSERT INTO schema_migrations (version, name, executed_at)
VALUES ('002', '002_security_refinements.sql', NOW())
ON CONFLICT (version) DO NOTHING;

-- Record migration 003 as applied (only if seed data rows already exist)
-- Check: SELECT COUNT(*) FROM roles; should return 4.
-- Check: SELECT COUNT(*) FROM authorities; should return 2.
INSERT INTO schema_migrations (version, name, executed_at)
VALUES ('003', '003_seed_data.sql', NOW())
ON CONFLICT (version) DO NOTHING;
```

> [!WARNING]
> Insert a version record **only after manually verifying** that the corresponding
> schema changes are present. Baselining a migration that was not actually applied
> will cause the runner to skip it in future runs, leaving the database in an
> inconsistent state.

### 3c — Verify the baseline

```sql
SELECT version, name, executed_at FROM schema_migrations ORDER BY version;
```

Expected output after full baseline:

| version | name | executed_at |
| :--- | :--- | :--- |
| `001` | `001_initial_schema.sql` | (timestamp) |
| `002` | `002_security_refinements.sql` | (timestamp) |
| `003` | `003_seed_data.sql` | (timestamp) |

### 3d — Re-run the migration runner in status mode

```powershell
node backend/src/scripts/migrate.js --status
```

Expected output:

```
ℹ️  [HISTORY FOUND]  3 previously applied migration(s).
Found 3 migration file(s) in migrations/:

⏭️  [SKIP] 001: 001_initial_schema.sql  (applied: ...)
⏭️  [SKIP] 002: 002_security_refinements.sql  (applied: ...)
⏭️  [SKIP] 003: 003_seed_data.sql  (applied: ...)

Status: 3 applied, 0 pending.
```

---

## What `UNEXPECTED_TRACKING_STRUCTURE` means

The runner found a `schema_migrations` table but its columns do not match the
expected structure (`version VARCHAR(50) PRIMARY KEY`, `name VARCHAR(255)`,
`executed_at TIMESTAMPTZ`).

This can happen if:
- A different migration tool was used previously and left its own tracking table.
- The table was created manually with different column names.

**Inspect the actual table structure:**

```sql
SELECT column_name, data_type, character_maximum_length
FROM   information_schema.columns
WHERE  table_name   = 'schema_migrations'
AND    table_schema = 'public'
ORDER  BY ordinal_position;
```

If the table belongs to a different tool, rename it before running the CivicConnect
migration runner:

```sql
ALTER TABLE schema_migrations RENAME TO schema_migrations_legacy;
```

Then re-run `node backend/src/scripts/migrate.js --status`. The runner will
detect a clean database and bootstrap a fresh `schema_migrations` table.

---

## Advisory lock details

The runner uses `pg_try_advisory_lock(2147013449)` before making any changes.
If the lock is already held by another process, the runner stops with
`CONCURRENT_MIGRATION`. The lock is released in a `finally` block and also
auto-released when the PostgreSQL session ends (e.g., on connection drop).

---

## Connection interruption safety

If the connection is interrupted mid-migration, PostgreSQL automatically rolls
back any open transaction. The advisory lock is also released because the session
ends. The `schema_migrations` row for the interrupted migration was inside the
same transaction and is therefore never committed.

Re-running the migration runner after reconnecting will safely retry from the
interrupted migration.

---

## Reference: 20 CivicConnect tables (migration 001)

```
roles, authorities, users, user_roles, categories,
reports, report_images, report_verifications, assignments,
report_status_history, comments, report_support, feedback,
notifications, audit_logs, incidents, incident_images,
hazard_zones, hazard_zone_incidents, emergency_resources
```
