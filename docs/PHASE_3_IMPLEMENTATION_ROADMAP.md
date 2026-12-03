# CivicConnect — Phase 3 Functional Development Roadmap

**Document Status:** Proposed Planning Baseline  
**Date:** 2026-12-03  
**Scope:** Planning & Architecture for Phase 3 (13 Functional Modules)  
**Target Area:** Bashundhara Residential Area (Bashundhara R/A), Dhaka, Bangladesh  

---

## 1. Current Implementation Assessment

Based on a direct inspection of the codebase (`backend/src/`, `frontend/`, `database/`, `docs/`), the project currently stands at the **Phase 2 Authentication & Security Baseline (Source-Level)**:

### 1.1 Implemented and locally tested
* **Backend Core & Hosting:** Express.js application (`backend/app.js`), local server (`backend/src/server.js`), Netlify serverless wrapper (`backend/netlify/functions/api.js`), CORS, `morgan` logging, centralized 404/error handlers, `/api/health`, and `/api/config`.
* **Authentication & RBAC Baseline:**
  * Asymmetric JWKS JWT verification using `jose` (`backend/src/middleware/auth.js`).
  * Role-based (`requireRole`) and authority-based (`requireAuthority`) middleware.
  * `POST /api/auth/sync`, `GET /api/auth/me`, `PATCH /api/auth/profile` (`backend/src/controllers/auth.controller.js`).
  * Audit logging service (`backend/src/services/auditService.js`); migration `002` defines a database trigger blocking ordinary audit-row updates/deletes when installed.
* **Database Schema & Migration Runner:**
  * 20 relational tables defined across `database/migrations/001_initial_schema.sql`, `002_security_refinements.sql`, `003_seed_data.sql`, and consolidated `database/schema.sql`.
  * PL/pgSQL triggers: `trg_check_user_role_authority`, `trg_prevent_audit_log_mutation`, `trg_check_feedback_eligibility`.
  * Idempotent Node.js migration runner (`backend/src/scripts/migrate.js`) with PostgreSQL advisory locking, two-tier signature detection, and transactional rollback.
* **Test Suites (Offline/Simulated):**
  * `backend/tests/auth.test.js` (49/49 assertions passing against an in-memory mock store & local RSA/JWKS keys).
  * `backend/tests/migrate.test.js` (14/14 scenarios passing against `SimulatedPgClient`).
  * These tests do not verify live Supabase Auth, PostgreSQL SQL/trigger behavior, or a Netlify deployment.

### 1.2 Implemented but not live-integration tested
* **Frontend Portals:** `frontend/login.html`, `frontend/register.html`, and role shells (`citizen/index.html`, `bwa/index.html`, `dncc/index.html`, `admin/index.html`) exist, but contain no live domain workflows.
  * **Registration Status (`frontend/register.html`):**
    * The previously reported unmatched `else` branch is not present in the current source.
    * Live Supabase registration, email confirmation, and profile synchronization remain **UNVERIFIED**.
* **DNCC Assignment Harness:** `PATCH /api/auth/test/complaints/:id/dncc-resolve` in `auth.routes.js` is an authorization test harness only; it does not update report statuses or write history.
* **Deployment Readiness:** Commit `eb706e9` adds backend dependency installation and Node 20 Netlify configuration. No Netlify build or deployment has been verified.

### 1.3 Database foundation only / Planned or not implemented
* The end-to-end workflows for all 13 functional domain modules remain unimplemented. Existing tables are database foundations only; F10 has an authentication/profile subset, but personal report management is not implemented.
* Server-side Bashundhara R/A geographic polygon validation (`enforceGeoRestriction` is currently `false` / `Pending`).
* Live Supabase authentication/database integration and migration execution; simulated migration tests do not demonstrate successful live PostgreSQL migrations.

### 1.4 Database Readiness & Gap Analysis
Based on a direct inspection of `database/migrations/001_initial_schema.sql`, `002_security_refinements.sql`, `003_seed_data.sql`, and `database/schema.sql`, the existing 20-table schema provides the **foundation** for the 13 modules, but each milestone's implementation must verify actual constraints, relationships, indexes, and metadata requirements. The following gaps may require a `004_phase3_refinements.sql` migration:
* **F01 & F11 (`report_images`, `incident_images`):** Currently store `image_url` and `storage_path`, but lack `uploaded_by_user_id`, `mime_type`, and `file_size_bytes` if metadata auditing is desired in PostgreSQL.
* **F07 (`report_support`):** `UNIQUE(report_id, user_id)` is present. No `support_count` column exists on `reports` (must use `COUNT(*)` or add a cached column).
* **F08 (`notifications`):** Has `is_read` boolean, but lacks `read_at TIMESTAMPTZ` if read timestamps are needed.
* **F13 (`emergency_resources`):** Schema and `002` audit columns (`created_by_user_id`, `verified_by_user_id`, `verification_status`, `last_inspected_at`) are present, **but `003_seed_data.sql` seeds 0 rows** for `emergency_resources`. No verified resource directory exists. A future UI/API must show verified status and a last-verified date; align that meaning with `last_inspected_at` during implementation.
* **Geographic Enforcement:** `enforceGeoRestriction` is `false` (`Pending`). An approved Bashundhara R/A polygon is required before public production deployment.

---

## 2. Module-by-Module Breakdown (13 Functional Modules)

### F01 – Community Issue Reporting & Submission
* **Main Functionality:** Authenticated citizens submit civic issues with title, description, category, block (A–M), GPS coordinates, and photo attachments; backend generates a unique `tracking_code` (e.g., `CC-2026-0001`).
* **Frontend:**
  * *Citizen:* Issue submission form (`citizen/submit.html` or section in `citizen/index.html`) with Leaflet click-to-pin map, GPS auto-detect, and image upload preview.
  * *BWA/DNCC:* Read-only view of submitted fields in triage queues.
* **Backend:** `POST /api/reports`, `GET /api/categories`, `report.controller.js`, `report.routes.js`, image upload validator/service (Supabase Storage).
* **Database Tables:** `reports`, `report_images`, `categories`, `report_status_history`, `audit_logs`.
* **Authorization:** `CITIZEN` (or any authenticated user) to submit; `user_id` derived strictly from verified JWT.
* **Validation & Security:**
  * Validate coordinates (`-90..90`, `-180..180`), block enum, category existence, and sanitize text.
  * **Geographic Restriction:** Kept explicitly `Pending` (`enforceGeoRestriction: false`) during development/testing until an approved Bashundhara R/A polygon is provided; do not claim out-of-area reports are blocked.
  * **Image Upload Security:** Server-side file size ($\le 5\text{MB}$) and MIME-type validation, magic-byte/content inspection (e.g., verifying JPEG/PNG/WebP headers), Supabase Storage bucket policies, private evidence access via signed URLs or authorized proxy, and zero service-role keys or DB credentials in frontend code.
  * **Authorization:** Verify `req.user.id` from JWT for uploads and enforce ownership/authority checks for private evidence retrieval.
* **Key Tests:** Valid submission returns 201 + tracking code; invalid coordinates/file types rejected (400); unauthenticated rejected (401).
* **Dependencies:** Phase 2 Auth/DB.

### F02 – Geospatial Issue Discovery
* **Main Functionality:** Interactive Leaflet + OpenStreetMap view plotting active reports with status-colored markers (`Submitted`, `Verified`, `In Progress`, `Resolved`).
* **Frontend:**
  * *Citizen / Public:* Interactive map component on `index.html` / `citizen/index.html` with marker clustering and popup summaries.
  * *BWA / DNCC:* Authority-scoped map view of assigned/jurisdictional issues.
* **Backend:** `GET /api/reports/map` (lightweight geo-payload: `id`, `tracking_code`, `title`, `latitude`, `longitude`, `status`, `category_id`, `block`).
* **Database Tables:** `reports`, `categories`.
* **Authorization:** Public/Citizen read for non-archived, non-rejected reports; internal notes excluded.
* **Validation & Security:** Exclude `is_archived = TRUE` and soft-deleted reports; never expose reporter PII (email/phone) on public map pins.
* **Key Tests:** Returns valid coordinate pairs; omits archived reports; omits reporter PII.
* **Dependencies:** F01.

### F03 – Advanced Report Search & Filtering
* **Main Functionality:** Multi-parameter filtering by block, category, status, date range, and keyword search, with pagination.
* **Frontend:**
  * *Citizen / Public:* Filter bar + paginated list/card view.
  * *BWA / DNCC:* Queue filter bar (including priority and SLA age).
* **Backend:** `GET /api/reports` with query params (`block`, `category_id`, `status`, `from`, `to`, `q`, `page`, `limit`).
* **Database Tables:** `reports`, `categories`, `authorities`.
* **Authorization:** Public/Citizen sees public reports; BWA/DNCC sees authority-scoped queues.
* **Validation & Security:** Parameterized SQL queries (`$1, $2...`) to prevent SQL injection; enforce max `limit` (e.g., 50) to prevent DoS.
* **Key Tests:** Combined filters return accurate subsets; SQL injection payloads safely parameterized; pagination metadata accurate.
* **Dependencies:** F01.

### F04 – Report Verification & Moderation
* **Main Functionality:** BWA moderators review `Submitted` reports and mark them `Verified`, `Rejected` (with mandatory reason), or `Info_Requested`.
* **Frontend:**
  * *BWA Dashboard:* Moderation queue + inspection modal with approve/reject/request-info controls.
* **Backend:** `PATCH /api/reports/:id/verify` (`moderation.controller.js`).
* **Database Tables:** `reports`, `report_verifications`, `report_status_history`, `audit_logs`.
* **Authorization:** `BWA_ADMIN` with BWA authority only. Citizens and `DNCC_OFFICER` are blocked (403). `PLATFORM_ADMIN` is not an operational-authority bypass.
* **Validation & Security:** Mandatory `rejection_reason` when decision is `Rejected`; atomic transaction updating `reports.status`, `report_verifications`, and `report_status_history`.
* **Key Tests:** BWA approves/rejects successfully; Citizen/DNCC blocked (403); missing rejection reason returns 400.
* **Dependencies:** F01, F06.

### F05 – Complaint Assignment & Escalation
* **Main Functionality:** Formal handoff of verified complaints from BWA to DNCC (or internal BWA assignment) with transfer notes and acceptance tracking.
* **Frontend:**
  * *BWA Dashboard:* "Escalate to DNCC" action with mandatory reason.
  * *DNCC Dashboard:* Incoming escalated queue with Accept/Respond actions.
* **Backend:** `POST /api/assignments`, `PATCH /api/assignments/:id/respond`.
* **Database Tables:** `assignments`, `reports`, `authorities`, `report_status_history`, `audit_logs`.
* **Authorization:** Only `BWA_ADMIN` can escalate BWA reports to DNCC; only `DNCC_OFFICER` can respond to/manage reports assigned to DNCC.
* **Validation & Security:** Verify `assigned_authority_id` ownership before transition; prevent BWA from closing DNCC-assigned reports.
* **Key Tests:** BWA escalates to DNCC; DNCC cannot access unassigned BWA reports (403); BWA cannot resolve DNCC-assigned reports (403).
* **Dependencies:** F04, F06.

### F06 – Issue Lifecycle & Resolution Management
* **Main Functionality:** Enforces valid state transitions (`Submitted` $\rightarrow$ `Under Review` $\rightarrow$ `Verified` $\rightarrow$ `Assigned` $\rightarrow$ `In Progress` $\rightarrow$ `Resolved` $\rightarrow$ `Closed`, plus `Rejected` / `Reopened`) and logs every change in `report_status_history`.
* **Frontend:**
  * *Citizen:* Visual status timeline on report detail page (`GET /api/reports/:trackingCode`).
  * *BWA / DNCC:* Status update controls restricted to valid next states.
* **Backend:** `PATCH /api/reports/:id/status`, `GET /api/reports/:trackingCode/history`.
* **Database Tables:** `reports`, `report_status_history`, `audit_logs`.
* **Authorization:** Authority-scoped (`BWA_ADMIN` for BWA reports, `DNCC_OFFICER` for DNCC reports).
* **Validation & Security:** State-machine transition map; reject invalid jumps (e.g., `Submitted` $\rightarrow$ `Closed`).
* **Key Tests:** Valid transitions succeed and append history; invalid transitions return 400/409.
* **Dependencies:** F01.

### F07 – Community Engagement & Feedback
* **Main Functionality:** Public comments, authority-only internal notes (`is_internal_note`), citizen "Support" (upvote) toggle, and post-resolution 1–5 star feedback.
* **Frontend:**
  * *Citizen:* Comment thread, "Support" button with count, and 1–5 star feedback form on `Resolved` reports.
  * *BWA / DNCC:* Toggle for "Internal Note" (hidden from citizens).
* **Backend:** `POST /api/reports/:id/comments`, `POST /api/reports/:id/support`, `POST /api/reports/:id/feedback`.
* **Database Tables:** `comments`, `report_support`, `feedback`.
* **Authorization:** Citizens cannot view `is_internal_note = TRUE` comments; only the originating citizen (`reports.user_id`) can submit feedback on `Resolved`/`Closed` reports (enforced by `trg_check_feedback_eligibility`).
* **Validation & Security:** Unique `(report_id, user_id)` on `report_support`; unique `report_id` on `feedback`; rating `1..5`.
* **Key Tests:** Internal notes stripped from citizen responses; duplicate support prevented/toggled; non-author feedback rejected by DB trigger.
* **Dependencies:** F01, F06.

### F08 – Notification & Alert Management
* **Main Functionality:** In-app notification center alerting citizens on status changes, assignment updates, and feedback requests.
* **Frontend:**
  * *Citizen / Admin:* Notification bell/badge in header + notification dropdown/panel.
* **Backend:** `GET /api/notifications`, `PATCH /api/notifications/:id/read`, `notificationService.js`.
* **Database Tables:** `notifications`.
* **Authorization:** Users can only read/mark-read their own notifications (`user_id = req.user.id`).
* **Validation & Security:** Ownership check on `PATCH`.
* **Key Tests:** Status change creates notification; user cannot mark another user's notification read (403).
* **Dependencies:** F04, F05, F06.

### F09 – Analytics & Performance Monitoring
* **Main Functionality:** Authority-specific metrics (resolution times, block distribution, category breakdown, backlog counts) rendered with Chart.js.
* **Frontend:**
  * *BWA / DNCC / Admin Dashboards:* Chart.js bar/pie/line charts + KPI summary cards.
* **Backend:** `GET /api/analytics/summary` (scoped by authority for BWA/DNCC, system-wide for `PLATFORM_ADMIN`).
* **Database Tables:** `reports`, `categories`, `authorities`, `feedback`.
* **Authorization:** `BWA_ADMIN`, `DNCC_OFFICER`, `PLATFORM_ADMIN` only; Citizens blocked (403).
* **Validation & Security:** Read-only aggregate queries; BWA/DNCC scoped to their own authority data.
* **Key Tests:** Accurate counts per block/category; Citizen blocked (403).
* **Dependencies:** F01, F06, F07.

### F10 – User Profile & Personal Report Management
* **Main Functionality:** Resident dashboard showing personal submitted reports, upvoted issues, and profile settings.
* **Frontend:**
  * *Citizen:* `citizen/index.html` tabs for "My Reports", "Supported Issues", and "Profile".
* **Backend:** `GET /api/reports/my`, `GET /api/reports/supported` (extends existing `auth.controller.js` profile endpoints).
* **Database Tables:** `users`, `reports`, `report_support`, `notifications`.
* **Authorization:** Authenticated user's own data only.
* **Validation & Security:** Strict `user_id = req.user.id` filtering.
* **Key Tests:** Returns only logged-in user's reports; unauthenticated blocked (401).
* **Dependencies:** F01, F07.

### F11 – Fire Incident & Safety Hazard Reporting
* **Main Functionality:** Dedicated form for reporting gas leaks, electrical short circuits, fire outbreaks, or blocked access, with a prominent advisory that CivicConnect is **not** an emergency dispatch service (dial 999).
* **Frontend:**
  * *Citizen:* Safety/Hazard report form with emergency 999 banner.
  * *BWA / Admin:* Incident review queue.
* **Backend:** `POST /api/incidents`, `GET /api/incidents`, `PATCH /api/incidents/:id/verify`.
* **Database Tables:** `incidents`, `incident_images`, `audit_logs`.
* **Authorization:** Citizens submit; verification must use an explicitly authorized role/authority policy. `PLATFORM_ADMIN` does not automatically bypass BWA/DNCC operational authorization.
* **Validation & Security:** Coordinate validation, severity enum, mandatory 999 disclaimer in UI, and full image upload security (server-side size/type & magic-byte validation, Supabase Storage bucket policies, authorized evidence access, and no privileged keys in frontend code).
* **Key Tests:** Incident created; only authorized roles can verify.
* **Dependencies:** Phase 2 Auth/DB.

### F12 – Danger Zone Mapping & Hazard Identification
* **Main Functionality:** Official, verified danger perimeters displayed on the safety map. Citizen incident reports never auto-publish as danger zones.
* **Frontend:**
  * *Citizen / Public:* Red circular/polygon overlays on Leaflet map + active hazard banner.
  * *BWA / Admin:* Danger zone creation & deactivation controls.
* **Backend:** `GET /api/hazard-zones`, `POST /api/hazard-zones`, `PATCH /api/hazard-zones/:id/deactivate`.
* **Database Tables:** `hazard_zones`, `hazard_zone_incidents`.
* **Authorization:** Public read for active zones; create/update is restricted to the explicitly authorized operational authority. A platform-admin role does not automatically grant BWA/DNCC operational access.
* **Validation & Security:** Validate `center_latitude`, `center_longitude`, `radius_meters`; record `authorized_by_user_id`.
* **Key Tests:** Citizen blocked from creating hazard zones (403); authorized admin publishes & deactivates zone.
* **Dependencies:** F11.

### F13 – Emergency Access & Safety Resource Locator
* **Main Functionality:** Verified directory of local emergency resources (Evercare Hospital, Kurmitola Fire Station, security booths, assembly fields) with `tel:` click-to-call and map pins.
* **Frontend:**
  * *Citizen / Public:* Filterable directory + map pins showing `is_verified` badge and `last_inspected_at` date.
  * *Admin:* CRUD & verification management.
* **Backend:** `GET /api/emergency-resources`, `POST /api/emergency-resources`, `PATCH /api/emergency-resources/:id/verify`.
* **Database Tables:** `emergency_resources`.
* **Authorization:** Public read; create/verify is limited to explicitly authorized resource stewards. Platform administration must not silently bypass operational authority.
* **Validation & Security:** Coordinates must be verified; public listings require a verified status and a last-verified date. The current schema uses `last_inspected_at`; no resource rows are seeded.
* **Key Tests:** Public GET returns only verified resources with a last-verified date; Citizen is blocked from modifying the directory (403).
* **Dependencies:** Phase 2 Auth/DB.

---

## 3. Recommended Implementation Sequence

1. **Live Integration & Verification Prerequisite (Pre-Milestone 1):** Configure an authorized Supabase project, verify registration/JWKS and database connectivity, and have an authorized operator review and apply migrations. The current registration source has no unmatched `else` branch; live registration remains unverified.
2. **Milestone 1:** F01 (Issue Reporting) + F10 (Personal Report List) — *Establishes the core data pipeline end-to-end.*
3. **Milestone 2:** F02 (Geospatial Map) + F03 (Search & Filtering) — *Makes submitted reports discoverable.*
4. **Milestone 3:** F06 (Lifecycle & Status History) + F04 (BWA Moderation) + F05 (BWA-to-DNCC Escalation) — *Establishes the dual-authority operational workflow.*
5. **Milestone 4:** F07 (Comments, Support, Feedback) + F08 (Notifications) — *Completes the citizen engagement and two-phase verification loop.*
6. **Milestone 5:** F11 (Fire/Hazard Reporting) + F12 (Danger Zones) + F13 (Emergency Resource Locator) — *Delivers the Public Safety & Emergency module.*
7. **Milestone 6:** F09 (Analytics & Chart.js Dashboards) + Geographic Polygon Enforcement — *Delivers executive insights and final perimeter enforcement.*

---

## 4. Milestone-Based Development Roadmap

### Milestone 1: Core Issue Submission & Personal Tracking
* **Objective:** Enable citizens to submit geo-tagged civic reports and view their own submissions end-to-end.
* **Features Included:** F01, F10 (partial: "My Reports").
* **Required for First Working Demo vs. Deferred:**
  * *Required:* Login, `GET /api/categories`, `POST /api/reports` (with JWT-derived `user_id`, unique tracking code, PostgreSQL persistence), `GET /api/reports/my`, ownership isolation.
  * *Can be deferred to M1.1 / M2:* Image uploads (if included in M1, must enforce full magic-byte, size/type, bucket policy, and auth checks); map pin-picker (can start with numeric lat/lng inputs).
* **Frontend Deliverables:** Citizen report submission form, "My Reports" list in `citizen/index.html`.
* **Backend Deliverables:** `report.routes.js`, `report.controller.js`, `report.validator.js`, and (when image upload is enabled) magic-byte validator + Supabase Storage helper.
* **Database Changes:** None for core M1 (`reports`, `categories`, `report_status_history`); optional `004` migration if storing image metadata (`mime_type`, `file_size_bytes`).
* **API Endpoints:** `GET /api/categories`, `POST /api/reports`, `GET /api/reports/my`, `GET /api/reports/:trackingCode`.
* **Required Tests:** Report creation, tracking code uniqueness, coordinate/input validation, JWT user derivation, cross-citizen isolation (403/404), and image security tests (if included).
* **Acceptance Criteria:**
  1. A citizen can log in.
  2. The citizen can retrieve available report categories.
  3. The citizen can submit a report with validated information.
  4. The backend derives the user ID from the verified JWT.
  5. The backend generates a unique tracking code.
  6. The report is persisted in PostgreSQL.
  7. The citizen can view the report in My Reports.
  8. A different citizen cannot access private report information.
  9. Image uploads, if included, follow all server-side size, type, magic-byte, bucket policy, and authorization requirements.
* **Note on Geographic Restriction:** Milestone 1 is developed and tested with `enforceGeoRestriction: false` (validating only standard `-90..90` / `-180..180` ranges). Out-of-area blocking is **not** claimed until the approved Bashundhara R/A polygon is configured prior to production.
* **Dependencies:** Live Supabase setup & `register.html` verification.
* **Estimated Complexity:** Medium.

### Milestone 2: Geospatial Discovery & Search/Filtering
* **Objective:** Allow residents and authorities to discover and filter reports on an interactive map and list.
* **Features Included:** F02, F03.
* **Frontend Deliverables:** Leaflet.js + OpenStreetMap view with status-colored pins; multi-filter bar (block, category, status, keyword) + pagination.
* **Backend Deliverables:** `GET /api/reports` (paginated search), `GET /api/reports/map`.
* **Database Changes:** None (indexes already in `schema.sql`).
* **API Endpoints:** `GET /api/reports`, `GET /api/reports/map`.
* **Required Tests:** Filter combinations, pagination, PII omission on public endpoints.
* **Acceptance Criteria:** Map renders pins accurately; filters update both list and map views.
* **Dependencies:** Milestone 1.
* **Estimated Complexity:** Low–Medium.

### Milestone 3: Dual-Authority Moderation, Lifecycle & Escalation
* **Objective:** Enable BWA to verify/reject reports, manage lifecycle states, and formally escalate municipal issues to DNCC.
* **Features Included:** F04, F05, F06.
* **Frontend Deliverables:** Functional `bwa/index.html` triage queue & escalation modal; `dncc/index.html` escalated queue & status controls.
* **Backend Deliverables:** `moderation.controller.js`, `assignment.controller.js`, state-machine transition helper.
* **Database Changes:** None (uses `report_verifications`, `assignments`, `report_status_history`).
* **API Endpoints:** `PATCH /api/reports/:id/verify`, `POST /api/assignments`, `PATCH /api/assignments/:id/respond`, `PATCH /api/reports/:id/status`.
* **Required Tests:** BWA/DNCC isolation (403 checks), invalid state transition rejection, audit/history logging.
* **Acceptance Criteria:** BWA verifies a report, escalates it to DNCC, DNCC accepts and moves it to `In Progress` $\rightarrow$ `Resolved`.
* **Dependencies:** Milestone 1, Milestone 2.
* **Estimated Complexity:** High.

### Milestone 4: Community Engagement, Feedback & Notifications
* **Objective:** Complete the accountability loop with upvoting, comments/internal notes, citizen feedback, and notifications.
* **Features Included:** F07, F08, F10 (Supported Issues).
* **Frontend Deliverables:** "Support" button, comment thread (with internal note toggle for admins), 1–5 star feedback modal, header notification bell.
* **Backend Deliverables:** `engagement.controller.js`, `notification.controller.js`, `notificationService.js`.
* **Database Changes:** None (uses `comments`, `report_support`, `feedback`, `notifications`).
* **API Endpoints:** `POST /api/reports/:id/support`, `POST /api/reports/:id/comments`, `POST /api/reports/:id/feedback`, `GET /api/notifications`, `PATCH /api/notifications/:id/read`.
* **Required Tests:** Internal note hiding, DB trigger `trg_check_feedback_eligibility` verification, notification ownership.
* **Acceptance Criteria:** Citizens can upvote/comment; only the report author can rate a `Resolved` report; notifications appear on status change.
* **Dependencies:** Milestone 3.
* **Estimated Complexity:** Medium.

### Milestone 5: Public Safety, Danger Zones & Emergency Locator
* **Objective:** Deliver fire/hazard reporting, authorized danger-zone mapping, and the verified emergency resource directory.
* **Features Included:** F11, F12, F13.
* **Frontend Deliverables:** Hazard report form (with 999 advisory), Danger Zone overlay on Leaflet map, Emergency Resource directory with `tel:` links and last-verified dates.
* **Backend Deliverables:** `safety.controller.js`, `safety.routes.js`.
* **Database Changes:** Seed initial verified `emergency_resources` rows (optional).
* **API Endpoints:** `POST /api/incidents`, `GET /api/incidents`, `GET /api/hazard-zones`, `POST /api/hazard-zones`, `PATCH /api/hazard-zones/:id/deactivate`, `GET /api/emergency-resources`, `POST /api/emergency-resources`.
* **Required Tests:** Citizen blocked from publishing danger zones (403); emergency resources include verification metadata.
* **Acceptance Criteria:** Authorized admin publishes a danger zone visible to all users; directory displays verified local facilities.
* **Dependencies:** Milestone 2.
* **Estimated Complexity:** Medium.

### Milestone 6: Analytics & Production Readiness
* **Objective:** Provide authority performance analytics and finalize production prerequisites.
* **Features Included:** F09.
* **Note on Geographic Enforcement:** Server-side Bashundhara R/A polygon enforcement is a **mandatory prerequisite for public production deployment**, not merely a Milestone 6 feature. It remains `Pending` until an approved polygon is supplied.
* **Frontend Deliverables:** Chart.js dashboards in `bwa/index.html`, `dncc/index.html`, and `admin/index.html`.
* **Backend Deliverables:** `analytics.controller.js`, point-in-polygon validator (`backend/src/validators/geo.validator.js`).
* **Database Changes:** None.
* **API Endpoints:** `GET /api/analytics/summary`.
* **Required Tests:** Aggregate accuracy, authority scoping, point-in-polygon accept/reject tests.
* **Acceptance Criteria:** Charts render live metrics; out-of-bounds coordinates are rejected server-side once the approved polygon is configured.
* **Dependencies:** Milestones 1–5 + Approved Bashundhara R/A Polygon.
* **Estimated Complexity:** Medium.

### Postponable Features (Without Affecting Core Platform)
* Advanced Chart.js trend forecasting (F09).
* `Info_Requested` sub-workflow (can start with `Verified` / `Rejected`).
* Real-time WebSocket/SSE push notifications (polling on page load/refresh is sufficient for v1.0).

---

## 5. Database Dependency Assessment

`database/migrations/001_initial_schema.sql` through `003_seed_data.sql`, run by `backend/src/scripts/migrate.js`, are authoritative. `database/schema.sql` is a consolidated reference snapshot, and `database/seed.sql` is not consumed by the migration runner.

* **Schema Foundation:** Migrations `001`–`003` define tables and security/seed changes used as a foundation for the modules. Tables do not implement module APIs/workflows or prove that SQL has been applied to a live database.
* **Live Execution Required:** Migrations `001`, `002`, and `003` have not been verified on live Supabase PostgreSQL. An authorized operator must review and apply them before backend testing against that live database. `14/14` simulated runner scenarios are not live migration evidence.
* **Storage:** Supabase Storage bucket (e.g., `report-evidence`) must be configured on the free tier for F01/F11 image uploads.

---

## 6. API Planning Summary

| Module | Base Path | Key Endpoints |
| :--- | :--- | :--- |
| **F01, F02, F03, F06, F10** | `/api/reports` | `POST /`, `GET /`, `GET /map`, `GET /my`, `GET /:trackingCode`, `PATCH /:id/status` |
| **F04** | `/api/reports` | `PATCH /:id/verify` |
| **F05** | `/api/assignments` | `POST /`, `PATCH /:id/respond` |
| **F07** | `/api/reports` | `POST /:id/support`, `POST /:id/comments`, `POST /:id/feedback` |
| **F08** | `/api/notifications` | `GET /`, `PATCH /:id/read` |
| **F09** | `/api/analytics` | `GET /summary` |
| **F11, F12, F13** | `/api/incidents`, `/api/hazard-zones`, `/api/emergency-resources` | `GET /`, `POST /`, `PATCH /:id/deactivate` |

---

## 7. Security & RBAC Considerations

* **Authentication:** Protected routes must use the existing authentication middleware (asymmetric JWKS verification via `jose`); role and authority must come from trusted backend/database records.
* **Role & Authority Policy:**
  * `BWA_ADMIN`: BWA operational authority only.
  * `DNCC_OFFICER`: DNCC operational authority only.
  * `CITIZEN`: Citizen functionality only.
  * `PLATFORM_ADMIN`: Platform-level administration and system oversight only. Must **not** automatically bypass BWA/DNCC authority restrictions or perform municipal operational decisions.
  * **Implemented Baseline:** `requireAuthority` requires the matching operational role and authority; local tests cover BWA/DNCC isolation and deny `PLATFORM_ADMIN` bypass. This does not grant platform administrators operational authority.
* **Phase 3 Security Requirements:** Use parameterized SQL, validate/sanitize input, and validate uploads server-side (including type, content, and size). Do not describe these protections as implemented until the workflows exist and are tested.
* **Internal Notes Protection:** Future comment queries must exclude `is_internal_note = TRUE` for citizens and public readers.
* **Audit Trail:** Future sensitive actions should write audit events. The database trigger blocks ordinary row updates/deletes when installed, but this is not an absolute tamper-proof guarantee.

---

## 8. Testing Strategy

1. **Unit & Integration Tests (Backend):** Extend `backend/tests/` per milestone (e.g., `reports.test.js`, `moderation.test.js`, `safety.test.js`) using `supertest` and `assert`.
2. **Live PostgreSQL Verification:** Once Supabase is connected, run trigger and constraint tests against real PostgreSQL (verifying `trg_check_user_role_authority`, `trg_check_feedback_eligibility`, `trg_prevent_audit_log_mutation`).
3. **End-to-End Manual Verification:** For each milestone, verify the complete flow in the browser (Frontend $\rightarrow$ Express API $\rightarrow$ Supabase DB $\rightarrow$ UI update) across `CITIZEN`, `BWA_ADMIN`, and `DNCC_OFFICER` accounts.

---

## 9. Risks & Unresolved Decisions

1. **Live Supabase Connectivity & Migration Execution:** No live PostgreSQL connection has been established and migrations `001`–`003` have not yet been executed on Supabase.
2. **Live JWT/JWKS Verification:** Asymmetric token verification against the live Supabase JWKS endpoint remains unverified.
3. **Approved Bashundhara R/A Polygon:** Geographic enforcement (`enforceGeoRestriction`) remains `Pending` until an approved coordinate polygon is provided (mandatory before public production deployment).
4. **Additional Database Migration Requirements:** Whether to add a `004_phase3_refinements.sql` migration for image metadata, notification `read_at` timestamps, and `emergency_resources` seed data.
5. **Live Registration & Profile Synchronization:** Live Supabase Auth sign-up, email confirmation, and `POST /api/auth/sync` against real PostgreSQL remain unverified.

---

## 10. Recommended First Implementation Milestone

**Recommendation:** Begin with **Live Supabase Integration & Verification**, immediately followed by **Milestone 1 (F01: Issue Reporting + F10: My Reports)**.

*Rationale:* Running `npm run migrate` on live Supabase and verifying live registration/JWKS validates the Phase 2 foundation on real infrastructure. Milestone 1 then delivers the first complete vertical slice (Citizen submits report $\rightarrow$ Backend validates & stores in PostgreSQL $\rightarrow$ Citizen sees report in dashboard).
