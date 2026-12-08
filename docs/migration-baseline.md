# CivicConnect — Migration Baseline Guide

**Status:** Operational guidance only. The repository's migration tests are simulated; no successful live PostgreSQL/Supabase migration is established by this document.

## Migration source ownership

Numbered SQL files in `database/migrations/`, run through
`backend/src/scripts/migrate.js`, are the authoritative migration history.
The current sequence runs from `001_initial_schema.sql` through
`009_nullable_assignment_actor.sql`. `database/schema.sql` is a
consolidated reference snapshot, not an installation script.
`database/seed.sql` is a separate seed file and is not consumed by the
migration runner. Do not mix these files as an alternate migration sequence.

The baseline example below records only migrations 001–003 for a legacy
database that has been manually verified to match those migrations. It does
not imply that migrations 004–009 are already applied.

Migration 009 makes `assignments.assigned_by_user_id` nullable. A `NULL` actor
denotes system-generated automatic routing; a non-null actor identifies the
authenticated user who initiated the assignment. The report submitter remains
available through `reports.user_id`.

The runner's advisory lock and simulated tests do not replace a database
backup, review, or authorized operator approval. Do not connect to a live
database or alter migration history solely by following an example in this
guide.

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
by restoring a dump or applying SQL scripts manually. Executing
`database/schema.sql` directly is not the supported migration process; it is a
reference snapshot only.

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
| Tables present, no `schema_migrations` | Stop and compare the actual schema, constraints, triggers, and seed state against each migration. Table presence alone is not enough to baseline any version. |
| Partial tables or partial migration effects | Stop and determine the exact applied state. Only baseline a version after verifying all of its effects; otherwise use a reviewed recovery plan. |
| `schema_migrations` present but empty | Review the schema and migration effects before running anything. Do not assume the database is empty. |
| `schema_migrations` present with records | Verify recorded versions and actual database state before running the migration runner. |
| Tables do not match CivicConnect schema | Do not delete or rename the tracking table or run migrations blindly. Have the database owner assess the conflict; use a separate database/schema if needed. |

> [!IMPORTANT]
> Do not assume that existing tables match the current migration SQL exactly.
> Schema drift (added columns, changed constraints, different defaults) is common.
> Inspect individual table definitions before baselining.
> This guide's baseline SQL is a manual recovery procedure, not a routine setup
> step. No migration baseline or live migration has been performed for the
> reviewed project.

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

Only a database owner or authorized operator should insert a version record,
after verifying that every schema/data effect of that migration is already
present. A count of tables or seeded rows alone is insufficient. Migration
`003_seed_data.sql` seeds roles, authorities, and categories; it does not seed
emergency-resource records.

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

If the table may belong to a different tool, do not rename, drop, or replace it
without an approved recovery plan. The CivicConnect runner may detect existing
application tables and intentionally stop; changing the tracking table will
not necessarily make the database safe to bootstrap. Preserve the existing
history, inspect its owner and contents, and coordinate a reviewed migration
recovery plan with the database owner.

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
