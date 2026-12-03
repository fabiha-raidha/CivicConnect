# CivicConnect

CivicConnect is a community issue-reporting and public-safety platform for residents and governing authorities in Bashundhara Residential Area (Bashundhara R/A), Dhaka, Bangladesh. It is designed to support jurisdiction separation between the Bashundhara Welfare Association (BWA) and Dhaka North City Corporation (DNCC).

The approved scope includes all 13 modules listed below. The project currently contains the application foundation, authentication/profile baseline, and database structures; most civic workflows remain planned.

## Geographic and authority scope

- The intended service area is Bashundhara R/A, including Blocks A–M. An approved boundary polygon has not been supplied, and geographic enforcement is disabled.
- BWA is intended to handle community-level issues and moderation.
- DNCC is intended to handle municipal issues formally assigned to it.
- Supabase Auth verifies identities; server-side user role and authority context is obtained from PostgreSQL records, not frontend-supplied role values.
- CivicConnect is not an emergency dispatch service. The planned safety module must direct users to emergency services for active emergencies.

## Approved functional modules and current state

| ID | Approved module | Current implementation state |
|---|---|---|
| F01 | Community Issue Reporting & Submission | **Database foundation only.** Report, category, and image tables exist; there is no report submission API or form. |
| F02 | Geospatial Issue Discovery | **Database foundation only.** Report coordinates are represented in the schema; there is no map or map API. |
| F03 | Advanced Report Search & Filtering | **Database foundation only.** Report fields and indexes provide a base; there is no search/filter API or interface. |
| F04 | Report Verification & Moderation | **Database foundation only.** Verification records are represented in the schema; no moderation workflow exists. |
| F05 | Complaint Assignment & Escalation | **Database foundation only.** Assignment records are represented in the schema; no handoff workflow exists. |
| F06 | Issue Lifecycle & Resolution Management | **Database foundation only.** Status history is represented in the schema; there are no lifecycle transition APIs. |
| F07 | Community Engagement & Feedback | **Database foundation only.** Comment, support, and feedback tables exist; the workflows are not implemented. |
| F08 | Notification & Alert Management | **Database foundation only.** A notifications table exists; there is no notification service or user-facing center. |
| F09 | Analytics & Performance Monitoring | **Database foundation only.** Existing data could support later metrics; no analytics queries or dashboards exist. |
| F10 | User Profile & Personal Report Management | **Implemented but not live-integration tested (authentication/profile subset).** Profile sync, retrieval, and updates exist in source. Personal reports, supported issues, and notification preferences are planned / not implemented. |
| F11 | Fire Incident & Safety Hazard Reporting | **Database foundation only.** Incident and image tables exist; there is no reporting workflow or emergency advisory. |
| F12 | Danger Zone Mapping & Hazard Identification | **Database foundation only.** Hazard-zone structures exist; there is no authority approval or public mapping workflow. |
| F13 | Emergency Access & Safety Resource Locator | **Database foundation only.** A resource table exists, but no directory workflow is implemented and seed migrations currently add no resource records. |

No functional module is complete. These classifications describe source/schema state, not a live database or deployed application. No approved module has been removed or reduced.

## Implementation and test status

The security hardening is committed as `7f0bb73`; the GitHub/Netlify readiness changes are committed as `eb706e9`. In the reviewed checkout, `main` includes both commits and is one commit ahead of `origin/main`; this does not mean the deployment-readiness commit has been pushed or deployed.

### Implemented and locally tested

- Express application, local server, health/config endpoints, request handling, and Netlify Function wrapper.
- Authentication/RBAC baseline, profile APIs, and server-side role/authority lookup.
- Offline authentication/security tests using local generated signing keys and an in-memory database mock.
- Migration-runner tests using a simulated PostgreSQL client.

The auth/security test suite reports **49 passing assertions**; the migration-runner simulation reports **14 passing scenarios**. These tests do not verify a real PostgreSQL database, Supabase Auth, Supabase Storage, or a Netlify deployment. Migration scripts exist, but simulated runner tests are not evidence that migrations succeeded on live PostgreSQL.

### Implemented but not integration-tested

- Login and registration pages use the Supabase JavaScript client, and the backend verifies Supabase JWTs using its JWKS endpoint.
- Profile synchronization and retrieval connect the auth flow to PostgreSQL in source.
- Live Supabase credentials, email confirmation, PostgreSQL connectivity, database CA configuration, and deployed function behavior have not been verified.

### Planned or not implemented

- Functional workflows for F01–F09 and F11–F13, and personal report management/preferences within F10.
- Leaflet/OpenStreetMap map views and Chart.js analytics. These are planned client technologies, not currently implemented features.
- Image upload/storage, approved Bashundhara boundary data, server-side point-in-polygon enforcement, verified emergency-resource records, and full authority dashboards.

## Architecture and technology

- **Frontend:** HTML, CSS, and vanilla JavaScript; Supabase Auth browser client.
- **Backend:** Node.js 20 and Express.js, deployed through Netlify Functions using `serverless-http`.
- **Database/authentication:** Supabase PostgreSQL and Supabase Auth; the backend uses `pg` and verifies Supabase JWTs.
- **Maps and charts:** Leaflet with OpenStreetMap and Chart.js are planned for the approved modules; neither is currently wired into the frontend.
- **Hosting:** Netlify serves the static frontend and the API Function.
- **Object storage:** Photo upload/storage integration is not implemented.

## Project structure

```text
CivicConnect/
├── backend/
│   ├── netlify/functions/api.js
│   ├── src/
│   │   ├── config/ controllers/ middleware/ routes/
│   │   ├── scripts/ services/ utils/ validators/
│   ├── tests/
│   ├── app.js
│   ├── package.json
│   └── package-lock.json
├── database/
│   ├── migrations/                 # Ordered migration source
│   ├── schema.sql                  # Consolidated reference schema
│   └── seed.sql
├── docs/
├── frontend/
│   ├── admin/ bwa/ citizen/ dncc/
│   ├── css/
│   ├── js/
│   ├── index.html
│   ├── login.html
│   └── register.html
├── .env.example
├── .gitignore
├── netlify.toml
├── package.json
└── README.md
```

The backend owns runtime dependencies and its tracked lockfile. There is no root dependency lockfile. The migration runner uses `database/migrations/` as its authoritative migration source; `schema.sql` is a consolidated reference and is not the deployment command. `database/seed.sql` is not consumed by the migration runner.

## Local setup

### Prerequisites

- Node.js 20 or later
- npm and Git
- A configured Supabase project for live sign-in and database-backed behavior

### Install and configure

From the repository root in PowerShell:

```powershell
Set-Location backend
npm ci
Set-Location ..
Copy-Item .env.example .env
```

Fill in the local `.env` values from your own Supabase project. Do not commit `.env`; `.env.example` contains placeholders and is intended to remain tracked.

### Run locally

From the repository root:

```powershell
npm run dev
```

The API listens on the configured `PORT` (default `5000`). Open `frontend/index.html` directly or serve the `frontend` directory using a local static-file server. The browser API client targets `http://localhost:5000/api` on localhost.

Run the auth/security test suite from the repository root with:

```powershell
npm test
```

The migration-runner test is a simulation and can be run separately from `backend` using `node tests/migrate.test.js`. Neither suite proves live database or Supabase integration.

## Supabase configuration

1. Create/configure a Supabase project and use its Project URL and publishable key.
2. Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` for browser sign-in and the backend's public configuration endpoint. The code also accepts the legacy `SUPABASE_ANON_KEY` fallback.
3. Configure `DATABASE_URL` for the backend's PostgreSQL connection.
4. For remote PostgreSQL, keep certificate verification enabled (`DATABASE_SSL_REJECT_UNAUTHORIZED=true`, the default) and provide the Supabase CA using `SUPABASE_DB_CA_CERT` or a CA file path using `SUPABASE_DB_CA_PATH`.
5. Have an authorized operator review and apply the migrations to the intended database. Migrations are not run by the Netlify build.

Never put a service-role key, database password, or other private credential in frontend code or Git. The browser should receive only the public Supabase URL and publishable key.

## Netlify deployment

The root `netlify.toml` configures:

- Build command: `npm --prefix backend ci`
- Publish directory: `frontend`
- Functions directory: `backend/netlify/functions`
- Node.js runtime: 20
- `/api/*` rewrite to the API Function, followed by a frontend fallback to `/index.html`

The API Function imports the Express app and wraps it with `serverless-http`. The build command installs from the backend lockfile before Netlify packages the function.

Connect the repository to Netlify with the repository root as the base directory. Configure these values in Netlify’s environment-variable settings:

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Set to `production` for Function runtime behavior and to keep test harness routes unregistered. |
| `SUPABASE_URL` | Supabase project URL; also determines the backend JWKS issuer/URL. |
| `SUPABASE_PUBLISHABLE_KEY` | Public key returned to the frontend for Supabase Auth. |
| `DATABASE_URL` | PostgreSQL connection string used by the backend. |
| `CLIENT_URL` | Exact deployed frontend origin for CORS; use the actual Netlify site origin. |
| `SUPABASE_DB_CA_CERT` or `SUPABASE_DB_CA_PATH` | CA certificate configuration for verified remote PostgreSQL TLS, as appropriate to the deployment. |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | Keep `true` for remote/production connections. |
| `ENFORCE_GEO_RESTRICTION` | Keep `false` until an approved boundary and enforcement implementation exist. |

Do not add real values to `netlify.toml`, README, or frontend files. Verify the Netlify build log, deployed static pages, API Function, and database connectivity separately after configuring the project. The health endpoint reports whether `DATABASE_URL` is configured; it does not run a database query. No deployment has been verified by this repository review.

## Remaining work before production

- Configure and verify Supabase Auth and PostgreSQL integrations in an authorized environment.
- Review/apply migrations separately and verify the resulting database.
- Obtain and approve the Bashundhara boundary polygon before enabling geographic enforcement.
- Implement the approved module workflows without reducing the 13-module scope.
- Add verified emergency-resource records and complete end-to-end testing.
- Perform a real Netlify build and deployment smoke test; this README/configuration review is not a deployment result.
