# Entity-Relationship Documentation (ERD)
## CivicConnect Database Architecture (Phase 2 Refinements)
**Platform:** PostgreSQL (Supabase Free Tier)

---

## 1. Security & Integrity Triggers

### 1.1 Dynamic Authority Requirement (`user_roles`)
Enforces at the database engine level that administrative officers (`BWA_ADMIN`, `DNCC_OFFICER`) must have an active `authority_id` assigned. Citizens and Platform Administrators do not require an authority link. Evaluated via dynamic role name lookup rather than hardcoded UUIDs.

### 1.2 Immutable Audit Logs (`audit_logs`)
Trigger `audit_logs_immutable_trigger` strictly prohibits `UPDATE` and `DELETE` operations on `audit_logs`, guaranteeing an immutable append-only ledger.

### 1.3 Verified Feedback Eligibility (`feedback`)
Trigger `feedback_eligibility_trigger` guarantees that:
1. Feedback can only be submitted by the citizen who created the report (`feedback.user_id = reports.user_id`).
2. Feedback is only accepted when `reports.status IN ('Resolved', 'Closed')`.

### 1.4 Coordinate Boundary Constraints
Global mathematical ranges (`-90 <= latitude <= 90`, `-180 <= longitude <= 180`) are enforced on `reports`, `incidents`, `hazard_zones`, and `emergency_resources`.

---

## 2. Updated Table Dictionary (Phase 2 Additions)

| Table Name | New Attributes / Constraints | Purpose |
|---|---|---|
| `reports` | `is_archived BOOLEAN DEFAULT FALSE`<br>`deleted_at TIMESTAMPTZ DEFAULT NULL` | Soft deletion preventing destruction of historical civic records |
| `emergency_resources` | `created_by_user_id UUID`<br>`verified_by_user_id UUID`<br>`verification_status VARCHAR(30)`<br>`last_inspected_at TIMESTAMPTZ` | Administrative accountability for hospital/fire facilities |
| `audit_logs` | Append-only database trigger | Prevents tampering with security logs |
| `user_roles` | Dynamic authority trigger | Enforces strict authority linkage without hardcoded UUIDs |
| `feedback` | `uq_feedback_report UNIQUE (report_id)` + author verification trigger | Guarantees single authentic feedback per resolved complaint |
