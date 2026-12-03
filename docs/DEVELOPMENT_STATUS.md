# Development Status

**Review date:** 2026-12-03  
**Scope:** Existing Phase 1/2 source review; no live services or migrations were run.

## Status overview

Phase 1 foundation and the Phase 2 authentication/RBAC baseline are present. Phase 2 is not a complete civic platform: issue reporting, moderation, safety, and other domain workflows remain planned. See [FRS.md](./FRS.md) for the full functional scope.

### Completed foundation

- Express app, local server entry point, request logging, CORS, JSON parsing, centralized 404/error handling, health and public configuration endpoints.
- Netlify serverless wrapper and `/api/*` redirect.
- PostgreSQL relational schema and three ordered migrations: initial tables, security refinements, and seed data.
- Static responsive HTML/CSS/JavaScript landing page and shared browser API client.

### Completed Phase 2 baseline

- Supabase Auth client flow in the login/registration pages, with backend verification of asymmetric JWTs against Supabase JWKS.
- Profile synchronization, retrieval, and updates. Server-side role and authority context comes from PostgreSQL; sync defaults to `CITIZEN` and rejects administrative role self-selection.
- RBAC and BWA/DNCC authority middleware, audit event logging, role-authority database trigger, append-only audit-log trigger, and feedback-eligibility trigger.
- Migration runner with advisory locking, existing-schema detection, ordered transactional application, migration history, rollback, and status mode.

## Existing API endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api` | API welcome and endpoint index |
| `GET` | `/api/health` | Health/configuration status |
| `GET` | `/api/config` | Public Supabase URL and publishable key |
| `POST` | `/api/auth/sync` | Sync authenticated user profile |
| `GET` | `/api/auth/me` | Read authenticated profile and trusted role |
| `PATCH` | `/api/auth/profile` | Update profile fields |
| `GET` | `/api/auth/test/citizen-only` | Citizen RBAC harness |
| `GET` | `/api/auth/test/bwa-only` | BWA RBAC harness |
| `GET` | `/api/auth/test/dncc-only` | DNCC RBAC harness |
| `GET` | `/api/auth/test/admin-only` | Platform-admin RBAC harness |
| `PATCH` | `/api/auth/test/complaints/:id/dncc-resolve` | DNCC assignment-authorization harness; checks eligibility only |

Auth routes are defined in [auth.routes.js](../backend/src/routes/auth.routes.js); profile behavior is in [auth.controller.js](../backend/src/controllers/auth.controller.js). The test/harness routes are not report-management APIs.

## Frontend pages

- `frontend/index.html`: public landing page and health monitor.
- `frontend/login.html`, `frontend/register.html`: Supabase Auth forms.
- `frontend/citizen/index.html`: citizen profile shell and planned service cards.
- `frontend/bwa/index.html`: BWA moderator shell.
- `frontend/dncc/index.html`: DNCC officer shell.
- `frontend/admin/index.html`: platform-admin shell.

The role-specific pages fetch the backend profile and perform portal visibility/redirect checks. Their complaint queues, admin actions, and other domain workflows are not implemented.

## Tests and database coverage

| Test | Result | Database mode |
|---|---:|---|
| `backend/tests/auth.test.js` | **36/36 passed** | In-memory mock database; local generated RSA/JWKS keys and signed test tokens |
| `backend/tests/migrate.test.js` | **14/14 passed** | Simulated PostgreSQL client; no PostgreSQL server used |

Both files were run from `backend/` with dotenv loading disabled and `DATABASE_URL` cleared, so this review did not read `.env` or connect to a database. The test scripts are `node tests/auth.test.js` and `node tests/migrate.test.js`. The package `test` script runs only the auth suite; there is no package script for the migration suite. These results do **not** certify live PostgreSQL behavior or successful Supabase integration.

## Live Supabase/PostgreSQL prerequisites

- Configure the Supabase project URL and publishable key for browser sign-in/sign-up and the public `/api/config` response.
- Configure the server's Supabase JWKS URL/issuer inputs consistently with the project so signed access tokens can be verified.
- Configure a PostgreSQL `DATABASE_URL`; configure the Supabase database CA certificate/path as required by the target connection. The current mock database is not persistent.
- Have an authorized operator review and apply the migrations to the intended database, then verify the applied schema and seed records. This review did not run migrations.
- Set the corresponding deployment environment variables in the hosting environment; this review did not inspect or change `.env`.

## Pending work

- Issue create/list/search, map discovery, photo storage, moderation, BWA-to-DNCC assignment, lifecycle transitions, comments/support, feedback, and notifications.
- Analytics, resident report management, fire/hazard reporting, authorized danger-zone publication, and emergency-resource directory.
- Approved Bashundhara boundary polygon and server-side point-in-polygon enforcement. The current geo restriction is disabled/pending.
- Functional role dashboards and end-to-end/live integration verification.

## Review findings and concerns

1. **Registration script does not parse.** In [register.html](../frontend/register.html), an `else` appears after the `try` body without a matching `if`; the inline JavaScript fails parsing, so registration cannot run in the current page. This was syntax-checked during the review. No authentication code was changed.
2. **README phase status is stale.** [README.md](../README.md) calls Phase 1 complete and Phase 2 the next recommended phase, while current routes, middleware, tests, and docs already contain the Phase 2 authentication baseline.
3. **The DNCC “resolve” harness does not resolve reports.** The PATCH test route in [auth.routes.js](../backend/src/routes/auth.routes.js) checks assignment and returns eligibility; it does not update report status or write status history. The test-plan wording should not be read as evidence of a resolution workflow.
4. **Health status is not a live database probe.** [health.routes.js](../backend/src/routes/health.routes.js) reports “Connected / Pool Active” when a database URL is configured; [db.js](../backend/src/config/db.js) marks the pool active at initialization. This does not prove a successful database connection.
5. **Migration tests are simulations only.** [migrate.test.js](../backend/tests/migrate.test.js) models PostgreSQL behavior in JavaScript. It validates runner control flow, not actual SQL compatibility, trigger behavior, or deployed schema state.
6. **Authority guard comment and behavior differ.** [auth.js](../backend/src/middleware/auth.js) says platform administrators must not bypass authority jurisdiction, but `requireAuthority` allows `PLATFORM_ADMIN` through. Current test routes also apply role checks, but future route stacks should define this policy explicitly.
7. **JWT verification errors are returned to clients.** [auth.js](../backend/src/middleware/auth.js) includes the verifier exception message in the 401 response. Consider returning a generic client message while retaining diagnostic detail in server logs before production use.
8. **Migration sources need disciplined ownership.** The runner uses `database/migrations/`; standalone `database/schema.sql` and `database/seed.sql` also exist. Keep these representations synchronized or clearly designate the migration directory as authoritative to avoid deployment drift.

## Key implementation references

- [Authentication middleware](../backend/src/middleware/auth.js)
- [Authentication controller](../backend/src/controllers/auth.controller.js)
- [Migration runner](../backend/src/scripts/migrate.js)
- [Migration baseline guide](./migration-baseline.md)
- [API documentation](./API-documentation.md)
- [Functional requirements](./FRS.md)
