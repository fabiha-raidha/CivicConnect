# REST API Specification & Architecture
## CivicConnect API Documentation
**Current Status:** Phase 2 Authorized Baseline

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
- **Description:** Called immediately after frontend registration or login via Supabase Auth to initialize or update the user record in PostgreSQL. Automatically guarantees the `CITIZEN` role. Any client payload attempting to self-assign administrative roles is rejected with `403 Forbidden` and flagged in `audit_logs`.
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
- **Access:** Authenticated (Citizen)
- **Description:** Allows updating non-privileged attributes (`phone_number`, `residential_block`, `house_road_info`). Role and email cannot be altered.

---

## 3. System Diagnostic Endpoints

### 3.1 Health Check
- **Endpoint:** `GET /api/health`
- **Access:** Public
- **Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "status": "UP",
    "service": "CivicConnect REST API",
    "version": "1.0.0",
    "timestamp": "2026-11-25T16:48:27.501Z",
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

## 4. RBAC Verification Endpoints (Test Suite Harness)

| Method | Endpoint | Required Role | Required Authority | Purpose |
|---|---|---|---|---|
| `GET` | `/api/auth/test/citizen-only` | `CITIZEN` | None | Verifies citizen role boundary |
| `GET` | `/api/auth/test/bwa-only` | `BWA_ADMIN` | `BWA` | Verifies BWA moderator workspace |
| `GET` | `/api/auth/test/dncc-only` | `DNCC_OFFICER` | `DNCC` | Verifies DNCC municipal workspace |
| `GET` | `/api/auth/test/admin-only` | `PLATFORM_ADMIN` | None | Verifies Platform Admin console access |
| `PATCH` | `/api/auth/test/complaints/:id/dncc-resolve` | `DNCC_OFFICER` | `DNCC` | Verifies DNCC rejection of unassigned complaints |
