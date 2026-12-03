# Test Plan & Verification Cases
## CivicConnect Phase 2 Test Results

---

## 1. Test Suite Summary
- **Test File:** `backend/tests/auth.test.js`
- **Total Tests:** 36
- **Passed:** 36
- **Failed:** 0
- **Execution Date:** 2026-11-25

---

## 2. Detailed Test Results

| Case ID | Feature Under Test | Input / Action | Result | Status |
|---|---|---|---|---|
| **TC-01** | Missing Token | `GET /api/auth/me` without Authorization header | HTTP 401 `UNAUTHORIZED` | **PASSED** |
| **TC-02** | Malformed Token | `GET /api/auth/me` with `Bearer invalid.bogus.token` | HTTP 401 `INVALID_TOKEN` | **PASSED** |
| **TC-03** | Expired Token | `GET /api/auth/me` with expired RS256 signature | HTTP 401 `INVALID_TOKEN` | **PASSED** |
| **TC-04** | Profile Sync | `POST /api/auth/sync` with valid citizen token & block | HTTP 200 `success: true` | **PASSED** |
| **TC-05** | Role Guarantee | Inspect synchronized user role | Role is strictly `CITIZEN` | **PASSED** |
| **TC-06** | Block Recording | Inspect stored block | Stored as `Block D` | **PASSED** |
| **TC-07** | Role Self-Selection Reject | `POST /api/auth/sync` with `role: 'PLATFORM_ADMIN'` | HTTP 403 `FORBIDDEN_ROLE_SELF_SELECTION` | **PASSED** |
| **TC-08** | Profile Retrieval | `GET /api/auth/me` with valid citizen token | HTTP 200 OK | **PASSED** |
| **TC-09** | Email Attribute | Inspect returned email | Matches verified token sub | **PASSED** |
| **TC-10** | Role Attribute | Inspect returned role | Matches database role `CITIZEN` | **PASSED** |
| **TC-11** | Citizen RBAC (BWA) | Citizen token hitting `/api/auth/test/bwa-only` | HTTP 403 `FORBIDDEN_ROLE` | **PASSED** |
| **TC-12** | Citizen RBAC (DNCC) | Citizen token hitting `/api/auth/test/dncc-only` | HTTP 403 `FORBIDDEN_ROLE` | **PASSED** |
| **TC-13** | Citizen RBAC (Admin) | Citizen token hitting `/api/auth/test/admin-only` | HTTP 403 `FORBIDDEN_ROLE` | **PASSED** |
| **TC-14** | BWA Officer Access | BWA officer token hitting `/api/auth/test/bwa-only` | HTTP 200 `Authorized for BWA` | **PASSED** |
| **TC-15** | BWA/DNCC Isolation | BWA officer token hitting `/api/auth/test/dncc-only` | HTTP 403 `FORBIDDEN_AUTHORITY` | **PASSED** |
| **TC-16** | DNCC Officer Access | DNCC officer token hitting `/api/auth/test/dncc-only` | HTTP 200 `Authorized for DNCC` | **PASSED** |
| **TC-17** | DNCC/BWA Isolation | DNCC officer token hitting `/api/auth/test/bwa-only` | HTTP 403 `FORBIDDEN_AUTHORITY` | **PASSED** |
| **TC-18** | DNCC Unassigned Ticket | DNCC officer resolving unassigned complaint | HTTP 403 `FORBIDDEN_UNASSIGNED_COMPLAINT` | **PASSED** |
| **TC-19** | DNCC Assigned Ticket | DNCC officer resolving officially assigned complaint | HTTP 200 `Eligible for DNCC resolution` | **PASSED** |
| **TC-20** | Admin Access | Platform Admin hitting `/api/auth/test/admin-only` | HTTP 200 `Authorized for Admin` | **PASSED** |
| **TC-21** | Audit Log Generation | Inspect `audit_logs` entries | Minimum 2 entries recorded | **PASSED** |
| **TC-22** | Audit User Attribution | Inspect `USER_PROFILE_SYNCED` actor | Attributed to verified citizen UUID | **PASSED** |
| **TC-23** | Security Alert Audit | Inspect `SECURITY_ALERT_ROLE_SELF_SELECTION_REJECTED` | Attributed to rogue user with details | **PASSED** |
| **TC-24** | Health Check Status | `GET /api/health` | HTTP 200 `UP` | **PASSED** |
| **TC-25** | Health Geo Enforcement | Inspect `data.geoRestriction.enforced` | Returns `false` (Truthful reporting) | **PASSED** |
| **TC-26** | Health Boundary Status | Inspect `data.geoRestriction.status` | Returns `Pending (Awaiting polygon)` | **PASSED** |
| **TC-27** | DB Trigger BWA/DNCC Reject | `INSERT INTO user_roles` BWA_ADMIN &rarr; DNCC | Error: Invalid authority mapping | **PASSED** |
| **TC-28** | DB Trigger DNCC/BWA Reject | `INSERT INTO user_roles` DNCC_OFFICER &rarr; BWA | Error: Invalid authority mapping | **PASSED** |
| **TC-29** | DB Trigger Citizen Auth Reject | `INSERT INTO user_roles` CITIZEN &rarr; BWA | Error: CITIZEN cannot have authority | **PASSED** |
| **TC-30** | DB Trigger Admin Auth Reject | `INSERT INTO user_roles` PLATFORM_ADMIN &rarr; DNCC | Error: PLATFORM_ADMIN cannot have authority | **PASSED** |
| **TC-31** | DB Trigger Valid BWA Assignment | `INSERT INTO user_roles` BWA_ADMIN &rarr; BWA | Successfully inserted | **PASSED** |
| **TC-32** | DB Trigger Valid DNCC Assignment| `INSERT INTO user_roles` DNCC_OFFICER &rarr; DNCC | Successfully inserted | **PASSED** |
