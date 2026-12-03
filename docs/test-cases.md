# Test Plan & Verification Cases
## CivicConnect Authentication, Security, and Migration Test Status

---

## 1. Test Suite Summary
- **Test File:** `backend/tests/auth.test.js`
- **Assertions:** 49
- **Passed:** 49
- **Failed:** 0
- **Recorded result:** Local Task 01 security-hardening validation
- **Test File:** `backend/tests/migrate.test.js`
- **Migration-runner scenarios:** 14/14 passed using `SimulatedPgClient`

The TC rows below are behavior scenarios, not a count of the suite's individual assertions. The authentication suite uses locally generated RSA/JWKS keys and an in-memory database mock. The migration suite simulates a PostgreSQL client. Neither suite connects to Supabase or executes SQL against PostgreSQL; passing results do not prove live migrations, database triggers, or Supabase Auth integration.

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
| **TC-09** | Email Attribute | Inspect returned email | Matches verified token email claim | **PASSED** |
| **TC-10** | Role Attribute | Inspect returned role | Matches database role `CITIZEN` | **PASSED** |
| **TC-11** | Citizen RBAC (BWA) | Citizen token hitting `/api/auth/test/bwa-only` | HTTP 403 `FORBIDDEN_ROLE` | **PASSED** |
| **TC-12** | Citizen RBAC (DNCC) | Citizen token hitting `/api/auth/test/dncc-only` | HTTP 403 `FORBIDDEN_ROLE` | **PASSED** |
| **TC-13** | Citizen RBAC (Admin) | Citizen token hitting `/api/auth/test/admin-only` | HTTP 403 `FORBIDDEN_ROLE` | **PASSED** |
| **TC-14** | BWA Officer Access | BWA officer token hitting `/api/auth/test/bwa-only` | HTTP 200 `Authorized for BWA` | **PASSED** |
| **TC-15** | BWA/DNCC Isolation | BWA officer token hitting `/api/auth/test/dncc-only` | HTTP 403 `FORBIDDEN_AUTHORITY` | **PASSED** |
| **TC-16** | DNCC Officer Access | DNCC officer token hitting `/api/auth/test/dncc-only` | HTTP 200 `Authorized for DNCC` | **PASSED** |
| **TC-17** | DNCC/BWA Isolation | DNCC officer token hitting `/api/auth/test/bwa-only` | HTTP 403 `FORBIDDEN_AUTHORITY` | **PASSED** |
| **TC-18** | DNCC Harness: Unassigned Report | DNCC officer checks unassigned report through test harness | HTTP 403 `FORBIDDEN_UNASSIGNED_COMPLAINT` | **PASSED** |
| **TC-19** | DNCC Harness: Assigned Eligibility | DNCC officer checks officially assigned report through test harness | HTTP 200 eligibility response; no resolution occurs | **PASSED** |
| **TC-20** | Admin Access | Platform Admin hitting `/api/auth/test/admin-only` | HTTP 200 `Authorized for Platform Administrator` | **PASSED** |
| **TC-21** | Audit Log Generation | Inspect `audit_logs` entries | Minimum 2 entries recorded | **PASSED** |
| **TC-22** | Audit User Attribution | Inspect `USER_PROFILE_SYNCED` actor | Attributed to verified citizen UUID | **PASSED** |
| **TC-23** | Security Alert Audit | Inspect `SECURITY_ALERT_ROLE_SELF_SELECTION_REJECTED` | Attributed to rogue user with details | **PASSED** |
| **TC-24** | Health Check Status | `GET /api/health` | HTTP 200 `UP` | **PASSED** |
| **TC-25** | Health Geo Enforcement | Inspect `data.geoRestriction.enforced` | Returns `false` (Truthful reporting) | **PASSED** |
| **TC-26** | Health Boundary Status | Inspect `data.geoRestriction.status` | Returns `Pending (Awaiting polygon)` | **PASSED** |
| **TC-27** | Mock role-authority rule: BWA/DNCC mismatch | In-memory `user_roles` insert: BWA_ADMIN &rarr; DNCC | Mock rejects invalid authority mapping | **PASSED (MOCK)** |
| **TC-28** | Mock role-authority rule: DNCC/BWA mismatch | In-memory `user_roles` insert: DNCC_OFFICER &rarr; BWA | Mock rejects invalid authority mapping | **PASSED (MOCK)** |
| **TC-29** | Mock role-authority rule: citizen authority | In-memory `user_roles` insert: CITIZEN &rarr; BWA | Mock rejects administrative authority | **PASSED (MOCK)** |
| **TC-30** | Mock role-authority rule: platform admin authority | In-memory `user_roles` insert: PLATFORM_ADMIN &rarr; DNCC | Mock rejects municipal authority | **PASSED (MOCK)** |
| **TC-31** | Mock valid BWA assignment | In-memory `user_roles` insert: BWA_ADMIN &rarr; BWA | Mock accepts valid mapping | **PASSED (MOCK)** |
| **TC-32** | Mock valid DNCC assignment | In-memory `user_roles` insert: DNCC_OFFICER &rarr; DNCC | Mock accepts valid mapping | **PASSED (MOCK)** |

## 3. Additional Task 01 security coverage

The 49 assertions also cover the Task 01 hardening additions:

- BWA and DNCC authority isolation; `PLATFORM_ADMIN` cannot bypass either operational authority guard.
- Malformed JWT responses do not disclose verifier details; authentication diagnostics are retained server-side.
- Test/harness routes return 404 when production configuration is enabled, while ordinary auth routes remain registered.
- Required audit writes fail closed for security-sensitive profile synchronization; ordinary profile updates continue when best-effort audit logging fails.
- Rejected administrative-role self-selection is audited, and the health response reports geographic enforcement as disabled/pending.

The database-trigger-like checks in TC-27 through TC-32 are implemented by the in-memory test double. They are not database trigger tests. Migration runner simulations are separately reported above and likewise do not execute migration SQL.
