# REST API Specification & Architecture
## CivicConnect API Documentation
**Current Status:** Citizen report submission and personal reports, plus BWA/DNCC report-management workflows, are implemented. Live Supabase and PostgreSQL integration remain unverified.

This document describes endpoints present in source, not a deployed API contract. Notifications are created as part of report status changes; a notification center and analytics are not implemented. Fire-safety incident reporting, read-only hazard/hydrant maps, and verified emergency-resource lookup are implemented in source but are not verified against a live deployment.

---

## 1. REST Architectural Standards
- **Statelessness:** No server-side session state; uses asymmetric JWKS-verified Bearer tokens (`RS256` / `ES256`).
- **Resource Orientation:** Standard RESTful endpoints.
- **Path Normalization:** Netlify Functions prefix (`/.netlify/functions/api`) is transparently mapped to `/api`.

---

## 2. Implemented Phase 2 Authentication & Profile Endpoints

### 2.1 Profile Synchronization
- **Endpoint:** `POST /api/auth/sync`
- **Access:** Authenticated (Bearer Token required)
- **Description:** Called after frontend registration or login to initialize/update the profile in PostgreSQL. The verified token supplies the identity; role and authority are read from trusted database records. A submitted non-citizen role is rejected with `403 Forbidden` and audited. New citizen profiles receive the `CITIZEN` role; the client cannot grant itself an administrative role or authority.
- **Request Body:**
```json
{
  "full_name": "Tanvir Ahmed",
  "phone_number": "+8801711000000",
  "residential_block": "Block D",
  "house_road_info": "House 42, Road 7"
}
```
- **Response (`200 OK`):**
```json
{
  "success": true,
  "message": "User profile synchronized successfully.",
  "data": {
    "user": {
      "id": "e4b6c310-...",
      "email": "tanvir@bashundhara.com",
      "fullName": "Tanvir Ahmed",
      "phoneNumber": "+8801711000000",
      "residentialBlock": "Block D",
      "houseRoadInfo": "House 42, Road 7",
      "role": "CITIZEN",
      "authority": null
    }
  }
}
```

### 2.2 Get Verified Profile
- **Endpoint:** `GET /api/auth/me`
- **Access:** Authenticated (Bearer Token required)
- **Description:** Returns the cryptographically verified user context, role, and authority from trusted PostgreSQL records.
- **Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "user": {
      "id": "e4b6c310-...",
      "email": "tanvir@bashundhara.com",
      "fullName": "Tanvir Ahmed",
      "role": "CITIZEN",
      "residentialBlock": "Block D",
      "authority": null,
      "isSynced": true
    }
  }
}
```

### 2.3 Update Profile
- **Endpoint:** `PATCH /api/auth/profile`
- **Access:** Authenticated user
- **Description:** Allows updating non-privileged attributes (`phone_number`, `residential_block`, `house_road_info`). Role and email cannot be altered.

---

## 3. Report Management Endpoints

All report endpoints require an authenticated Bearer token. Citizen routes require `CITIZEN`; BWA routes require `BWA_ADMIN` with BWA authority; DNCC routes require `DNCC_OFFICER` with DNCC authority. Administrative report data omits citizen profile details.

| Method | Endpoint | Access | Behavior |
|---|---|---|---|
| `GET` | `/api/reports/categories` | `CITIZEN` | Lists active report categories |
| `POST` | `/api/reports` | `CITIZEN` | Creates a report using the authenticated citizen as owner and automatically routes it to the category's configured default authority |
| `GET` | `/api/reports/map` | `CITIZEN` | Returns non-deleted, non-archived, non-rejected reports with valid coordinates and a privacy-limited map payload; reporter identity and descriptions are omitted |
| `GET` | `/api/reports/my` | `CITIZEN` | Lists only the authenticated citizen's reports |
| `GET` | `/api/reports/my/:reportId/history` | `CITIZEN` | Lists chronological status changes for the authenticated citizen's non-deleted report; only rejection reasons and official resolution notes are included |
| `GET` | `/api/reports/:reportId/images` | `CITIZEN`, BWA, DNCC | Lists private storage paths only for the report owner or the authority currently assigned to the report; use the authenticated Supabase Storage client to create short-lived signed URLs |
| `POST` | `/api/reports/:reportId/images` | `CITIZEN` | Uploads a JPEG, PNG, or WebP image (maximum 5 MB) for the citizen's own non-deleted report; the server verifies the file signature and forwards it to the private `report-images` bucket using the verified user's token |
| `GET` | `/api/reports/:reportId/assignment-history` | `CITIZEN`, BWA, DNCC, `PLATFORM_ADMIN` | Lists existing assignment records in chronological order. Citizens can access only their own non-deleted reports and receive redacted officer identity and no assignment reasons or notes. BWA/DNCC access is limited to reports currently assigned to that authority. Platform Admin has read-only oversight access with actor and reason metadata, but no citizen profile details or operational assignment notes. Missing legacy events are not reconstructed; `history_complete` and `history_gaps` report known initial-assignment or chain gaps. |
| `GET` | `/api/reports/bwa/queue` | BWA authority | Lists non-deleted BWA-assigned reports and related assignment details |
| `PATCH` | `/api/reports/bwa/:reportId/verify` | BWA authority | Verifies a `Submitted` report |
| `PATCH` | `/api/reports/bwa/:reportId/reject` | BWA authority | Rejects a `Submitted` report; requires `rejection_reason` |
| `POST` | `/api/reports/bwa/:reportId/escalate` | BWA authority | Escalates a `Verified` report to DNCC; requires `reason`, accepts optional `assignment_notes` |
| `GET` | `/api/reports/dncc/queue` | DNCC authority | Lists non-deleted DNCC-assigned reports, including direct assignments and BWA escalations |
| `PATCH` | `/api/reports/dncc/:reportId/accept` | DNCC authority | Accepts a pending DNCC assignment |
| `PATCH` | `/api/reports/dncc/:reportId/progress` | DNCC authority | Moves a directly assigned `Submitted` report to `In Progress` |
| `PATCH` | `/api/reports/dncc/:reportId/resolve` | DNCC authority | Resolves an `In Progress` report; requires `resolution_note` |

Administrative mutations lock and update the report in one database transaction. Status history, citizen notifications, verification/assignment records, official resolution responses, and required audit entries are written in that same transaction.

New submissions create one `AUTO_ASSIGNED` assignment-history row. This records automatic category routing, not an officer response; `responded_at` remains null until an officer explicitly accepts a pending DNCC assignment. `assigned_by_user_id` is `NULL` when the system generates an assignment automatically. A non-null value identifies the authenticated user who initiated the assignment, such as a BWA officer escalating to DNCC. The citizen who submitted the report remains identifiable through `reports.user_id`.

Private report image uploads require migration 007's `report-images` bucket and storage policies to be applied. For compatibility with the current schema, `report_images.image_url` and `storage_path` both store the private object path, not a public URL. Image metadata is returned only after report-owner or current-authority authorization; browsers create short-lived signed URLs through the authenticated Supabase Storage client.

For assignment history, `history_complete` is true only when the report records an initial assignment, exactly one root assignment exists, that root is first chronologically, and each later assignment's source authority matches the preceding assignment's destination. `history_gaps` may include `INITIAL_ASSIGNMENT_NOT_RECORDED`, `INITIAL_ASSIGNMENT_PROVENANCE_UNCONFIRMED`, `INITIAL_ASSIGNMENT_MISSING`, `MULTIPLE_INITIAL_ASSIGNMENTS`, `INITIAL_ASSIGNMENT_NOT_FIRST`, and `ASSIGNMENT_CHAIN_GAP`. Legacy events are never reconstructed; the endpoint returns only stored assignment rows.

Rejection reasons, escalation reasons, and resolution notes must contain at least 10 non-whitespace characters and may not exceed 2,000 characters. Optional `assignment_notes` may not exceed 2,000 characters; if omitted or blank, the escalation reason is recorded as the assignment notes. Invalid report UUIDs return `400`; invalid status transitions return `409`; reports outside the authenticated authority queue return `404`.

## 4. Fire Safety and Emergency Resources

These authenticated endpoints read the existing `incidents`, `hazard_zones`, and `emergency_resources` tables. Incident submission and personal incident history require a synchronized `CITIZEN` profile. Map and resource reads are available to authenticated citizens, BWA administrators, DNCC officers, and Platform Admin; they do not grant any report-management or hazard/resource mutation permissions.

| Method | Endpoint | Access | Behavior |
|---|---|---|---|
| `POST` | `/api/incidents` | `CITIZEN` | Records a fire/safety incident using the authenticated user as reporter; validates incident type, severity, block, text lengths, and coordinates. |
| `GET` | `/api/incidents/my` | `CITIZEN` | Returns only incidents submitted by the authenticated citizen. |
| `GET` | `/api/safety/map` | `CITIZEN`, `BWA_ADMIN`, `DNCC_OFFICER`, `PLATFORM_ADMIN` | Returns active, unexpired hazard zones and verified fire/water hydrants with valid coordinates. |
| `GET` | `/api/safety/resources` | `CITIZEN`, `BWA_ADMIN`, `DNCC_OFFICER`, `PLATFORM_ADMIN` | Returns verified emergency resources with valid coordinates. |

Incident creation is transactionally paired with a required audit entry. The tracking code and status are generated by the server; a client-supplied reporter ID is ignored. Citizen incidents are not automatically published as official hazard zones. Hazard and resource records must be entered and verified through an authorized data process; the map does not infer or fabricate locations. CivicConnect is not an emergency dispatch service; call 999 for active emergencies.

## 5. System Diagnostic Endpoints

### 5.1 Health Check
- **Endpoint:** `GET /api/health`
- **Access:** Public
- **Response (`200 OK`, illustrative only):**
```json
{
  "success": true,
  "data": {
    "status": "UP",
    "service": "CivicConnect REST API",
    "version": "1.0.0",
    "timestamp": "<runtime timestamp>",
    "uptimeSeconds": 142,
    "environment": "development",
    "database": {
      "configured": false,
      "status": "Offline / In-Memory Mock Mode Active"
    },
    "geoRestriction": {
      "targetArea": "Bashundhara Residential Area (Bashundhara R/A)",
      "status": "Pending (Awaiting approved boundary polygon)",
      "enforced": false
    }
  }
}
```

---

The response's `database.configured` value checks whether `DATABASE_URL` is set. The route does not execute a database query; its status string is not proof of live PostgreSQL connectivity. The geographic status is pending until an approved Bashundhara R/A polygon is supplied and server-side enforcement is implemented.

### 5.2 Public Configuration
- **Endpoint:** `GET /api/config`
- **Access:** Public
- **Purpose:** Returns the public Supabase URL and publishable key needed by the browser client. Never returns database credentials or service-role secrets.

## 6. RBAC Verification Endpoints (Non-production Test Harness)

These `/api/auth/test/*` routes are registered only when the application is not configured for production. They exist for local authorization tests and are not production features. The DNCC complaint route checks assignment eligibility only; it does not resolve a report or create lifecycle history.

| Method | Endpoint | Required Role | Required Authority | Purpose |
|---|---|---|---|---|
| `GET` | `/api/auth/test/citizen-only` | `CITIZEN` | None | Verifies citizen role boundary |
| `GET` | `/api/auth/test/bwa-only` | `BWA_ADMIN` | `BWA` | Verifies BWA moderator workspace |
| `GET` | `/api/auth/test/dncc-only` | `DNCC_OFFICER` | `DNCC` | Verifies DNCC municipal workspace |
| `GET` | `/api/auth/test/admin-only` | `PLATFORM_ADMIN` | None | Verifies Platform Admin console access |
| `PATCH` | `/api/auth/test/complaints/:id/dncc-resolve` | `DNCC_OFFICER` | `DNCC` | Verifies DNCC rejection of unassigned complaints |

`BWA_ADMIN` operations require BWA authority, and `DNCC_OFFICER` operations require DNCC authority. `PLATFORM_ADMIN` does not automatically bypass these operational authority checks. The policy does not confer operational authority on citizens or platform administrators.

## 7. Integration and implementation status

Authentication/RBAC, citizen report submission, and My Reports behavior have local automated tests with an in-memory database mock and generated signing keys. The BWA/DNCC workflow has not been verified against a live PostgreSQL database or deployed environment. This does not verify live Supabase Auth/JWKS, PostgreSQL, or deployed behavior. Migration-runner tests use a simulated PostgreSQL client; they do not prove successful live migrations or database-trigger behavior. Netlify deployment has not been performed or verified.

CivicConnect is not an emergency dispatch service. Citizen reports must not automatically publish official danger zones. Any future geographic restriction must be enforced server-side with an approved polygon; no geographic boundary is currently approved or integrated.
