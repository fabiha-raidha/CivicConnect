# Development Status

**Status snapshot:** 2026-12-03
**Evidence scope:** Repository source, local automated tests, and Git history. No live Supabase project, PostgreSQL migration, or Netlify deployment was tested.

## Current summary

CivicConnect has a locally tested authentication/RBAC and profile baseline, a database migration runner, and Netlify deployment configuration. The role portals remain mostly shells. Database tables are foundations for the approved workflows, not evidence that those workflows are implemented. The full approved scope remains the 13 modules in the [README](../README.md) and [functional requirements](./FRS.md).

Security hardening is committed as `7f0bb73`; GitHub/Netlify readiness is committed as `eb706e9`. In the reviewed checkout, `main` contains both commits and is one commit ahead of `origin/main`; the deployment-readiness commit is not pushed to that remote.

## Status classifications

| Classification | Current evidence |
|---|---|
| **Implemented and locally tested** | Express/API foundation, authentication and RBAC middleware, trusted database role/authority lookup, profile API behavior, security-sensitive audit failure handling, migration-runner control flow, and Netlify Function wrapper. Local test limitations are described below. |
| **Implemented but not live-integration tested** | Browser Supabase Auth flow, JWT verification against the configured Supabase JWKS, and PostgreSQL profile synchronization/retrieval/update paths. These have not been verified against a live Supabase project. |
| **Database foundation only** | Tables and migration definitions for reports, assignments, verification, lifecycle history, engagement, notifications, analytics inputs, incidents, danger zones, and emergency resources. They do not provide the corresponding application workflows. |
| **Planned / not implemented** | The 13 end-to-end civic modules, functional portal workflows, approved Bashundhara boundary enforcement, verified emergency-resource directory, and live integrations/deployment. |

### Approved modules

| ID | Module | Current state |
|---|---|---|
| F01 | Community Issue Reporting & Submission | **Database foundation only** |
| F02 | Geospatial Issue Discovery | **Database foundation only** |
| F03 | Advanced Report Search & Filtering | **Database foundation only** |
| F04 | Report Verification & Moderation | **Database foundation only** |
| F05 | Complaint Assignment & Escalation | **Database foundation only** |
| F06 | Issue Lifecycle & Resolution Management | **Database foundation only** |
| F07 | Community Engagement & Feedback | **Database foundation only** |
| F08 | Notification & Alert Management | **Database foundation only** |
| F09 | Analytics & Performance Monitoring | **Database foundation only** |
| F10 | User Profile & Personal Report Management | Authentication/profile subset is **implemented but not live-integration tested**; personal report management is **planned / not implemented** |
| F11 | Fire Incident & Safety Hazard Reporting | **Database foundation only** |
| F12 | Danger Zone Mapping & Hazard Identification | **Database foundation only** |
| F13 | Emergency Access & Safety Resource Locator | **Database foundation only** |

No full functional module is complete. The citizen, BWA, DNCC, and platform-admin portals remain largely shells; displaying cards or profile information is not a completed module.

## Authentication, authorization, and audit

- Supabase JWT identity is verified by the backend. User role and authority are loaded from trusted PostgreSQL records, not frontend-supplied role/authority values.
- BWA and DNCC have separate operational authority. `PLATFORM_ADMIN` does not bypass either authority guard; citizens cannot access administrative routes.
- Test/harness routes under `/api/auth/test/*` are registered only outside production. They are not production features.
- The sync path rejects administrative role self-selection and assigns the citizen role for new citizen profiles. Profile updates are limited to non-privileged fields.
- Security-sensitive profile synchronization and role-self-selection audit writes fail closed when audit persistence fails. Ordinary profile updates use best-effort audit logging.
- Migration `002` defines a database trigger blocking audit-log row updates/deletes. This is not an absolute tamper-proof guarantee and has not been verified on live PostgreSQL.

The recorded Task 01 auth/security test run reported **49/49 assertions passing** using local generated signing keys and an in-memory database mock. The migration runner test reported **14/14 scenarios passing** with a simulated PostgreSQL client. These results validate local code paths and simulated behavior only; they do not prove Supabase Auth, live database constraints/triggers, or migration success.

## Migration and database status

`database/migrations/001_initial_schema.sql` through `003_seed_data.sql`, executed by `backend/src/scripts/migrate.js`, are the authoritative migration source. `database/schema.sql` is a consolidated reference snapshot, not the migration command. `database/seed.sql` is a separate seed script and is not used by the migration runner.

The migrations have **not** been verified against a live PostgreSQL/Supabase database. The migration test suite simulates a PostgreSQL client; it does not execute the SQL or prove trigger behavior. In particular, seed data does not provide verified emergency-resource records.

## Frontend, geography, and safety

- Login and registration forms exist, but live sign-up, email confirmation, and profile synchronization are unverified. The current registration script has no unmatched `else` branch; the previously reported syntax issue is stale.
- Citizen, BWA, DNCC, and platform-admin portal pages remain largely shells without complaint queues or module workflows.
- No approved Bashundhara R/A polygon has been supplied or integrated. Geographic restriction is disabled in configuration; any future boundary restriction must be enforced server-side using the approved polygon. No boundary or coordinates are assumed here.
- Citizen reports must never automatically publish official danger zones. Danger-zone publication requires an authorized verification workflow.
- Emergency-resource entries must be verified and show a last-verified date before being presented as verified. No resource records are currently seeded.
- CivicConnect is not an emergency dispatch service.

## GitHub and Netlify readiness

The backend owns runtime dependencies and `backend/package-lock.json` is tracked. `netlify.toml` installs backend dependencies with `npm --prefix backend ci`, publishes `frontend`, points functions to `backend/netlify/functions`, and specifies Node 20. This is configuration readiness only: no Netlify build or deployment has been performed or verified.

See the [README deployment section](../README.md) for the required Netlify environment variables and remaining integration checks.

## Remaining verification and implementation

1. Configure and verify Supabase Auth and PostgreSQL integration in an authorized environment.
2. Have an authorized operator review and apply migrations, then validate the resulting live schema and triggers. Do not infer success from the simulation tests.
3. Obtain and approve the Bashundhara R/A polygon before implementing/enabling server-side geographic enforcement.
4. Implement and test the approved module workflows without reducing the 13-module scope.
5. Add verified emergency-resource data and its last-verified date.
6. Run a real Netlify build and deployment smoke test; verify the deployed Function and database separately.

## API and health-check notes

Implemented API endpoints are the health/config endpoints and authentication/profile endpoints listed in [API documentation](./API-documentation.md). The DNCC complaint route under `/api/auth/test/` checks authorization eligibility only; it does not resolve a report or write lifecycle history.

The health endpoint's `database.configured` value checks whether `DATABASE_URL` is set; it does not run a database query. Its status string must not be presented as proof of database connectivity.
