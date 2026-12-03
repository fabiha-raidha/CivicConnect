# REST API Specification & Architecture
## CivicConnect API Documentation
**Current Status:** Local authentication/profile baseline; live Supabase and PostgreSQL integration are unverified.

This document describes endpoints present in source, not a deployed API contract. Civic report, moderation, assignment, notification, analytics, incident, danger-zone, and emergency-resource workflow endpoints are not implemented. Database tables or portal shells do not imply those APIs exist.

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

## 3. System Diagnostic Endpoints

### 3.1 Health Check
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

### 3.2 Public Configuration
- **Endpoint:** `GET /api/config`
- **Access:** Public
- **Purpose:** Returns the public Supabase URL and publishable key needed by the browser client. Never returns database credentials or service-role secrets.

## 4. RBAC Verification Endpoints (Non-production Test Harness)

These `/api/auth/test/*` routes are registered only when the application is not configured for production. They exist for local authorization tests and are not production features. The DNCC complaint route checks assignment eligibility only; it does not resolve a report or create lifecycle history.

| Method | Endpoint | Required Role | Required Authority | Purpose |
|---|---|---|---|---|
| `GET` | `/api/auth/test/citizen-only` | `CITIZEN` | None | Verifies citizen role boundary |
| `GET` | `/api/auth/test/bwa-only` | `BWA_ADMIN` | `BWA` | Verifies BWA moderator workspace |
| `GET` | `/api/auth/test/dncc-only` | `DNCC_OFFICER` | `DNCC` | Verifies DNCC municipal workspace |
| `GET` | `/api/auth/test/admin-only` | `PLATFORM_ADMIN` | None | Verifies Platform Admin console access |
| `PATCH` | `/api/auth/test/complaints/:id/dncc-resolve` | `DNCC_OFFICER` | `DNCC` | Verifies DNCC rejection of unassigned complaints |

`BWA_ADMIN` operations require BWA authority, and `DNCC_OFFICER` operations require DNCC authority. `PLATFORM_ADMIN` does not automatically bypass these operational authority checks. The policy does not confer operational authority on citizens or platform administrators.

## 5. Integration and implementation status

Authentication/RBAC and profile behavior have local automated tests (49 assertions reported passing with an in-memory database mock and generated signing keys). This does not verify live Supabase Auth/JWKS, PostgreSQL, or deployed behavior. Migration-runner tests use a simulated PostgreSQL client; they do not prove successful live migrations or database-trigger behavior. Netlify deployment has not been performed or verified.

CivicConnect is not an emergency dispatch service. Citizen reports must not automatically publish official danger zones. Any future geographic restriction must be enforced server-side with an approved polygon; no geographic boundary is currently approved or integrated.
