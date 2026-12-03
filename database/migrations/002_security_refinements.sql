-- ============================================================================
-- Migration 002: Security Refinements & Integrity Guards
-- Project: CivicConnect (Phase 2 Authorization Standards)
-- ============================================================================

-- 1. Exact Role-Authority Mapping Trigger
-- Validates:
--   - BWA_ADMIN must be linked to BWA authority ONLY
--   - DNCC_OFFICER must be linked to DNCC authority ONLY
--   - CITIZEN cannot have an administrative authority assigned (must be NULL)
--   - PLATFORM_ADMIN has platform-level scope and cannot hold a municipal authority (must be NULL)
CREATE OR REPLACE FUNCTION trg_check_user_role_authority()
RETURNS TRIGGER AS $$
DECLARE
    v_role_name VARCHAR(50);
    v_authority_code VARCHAR(50);
BEGIN
    -- 1. Resolve role name from roles table
    SELECT name INTO v_role_name FROM roles WHERE id = NEW.role_id;
    IF v_role_name IS NULL THEN
        RAISE EXCEPTION 'Referenced role_id % does not exist in roles table', NEW.role_id;
    END IF;

    -- 2. Resolve authority code if authority_id is provided
    IF NEW.authority_id IS NOT NULL THEN
        SELECT code INTO v_authority_code FROM authorities WHERE id = NEW.authority_id;
        IF v_authority_code IS NULL THEN
            RAISE EXCEPTION 'Referenced authority_id % does not exist in authorities table', NEW.authority_id;
        END IF;
    ELSE
        v_authority_code := NULL;
    END IF;

    -- 3. Strict Role-to-Authority Enforcement Rules
    IF v_role_name = 'BWA_ADMIN' THEN
        IF NEW.authority_id IS NULL THEN
            RAISE EXCEPTION 'BWA_ADMIN role must be assigned to an authority (BWA authority is required)';
        END IF;
        IF v_authority_code <> 'BWA' THEN
            RAISE EXCEPTION 'Invalid authority mapping: BWA_ADMIN can only be assigned to the BWA authority (attempted: %)', v_authority_code;
        END IF;

    ELSIF v_role_name = 'DNCC_OFFICER' THEN
        IF NEW.authority_id IS NULL THEN
            RAISE EXCEPTION 'DNCC_OFFICER role must be assigned to an authority (DNCC authority is required)';
        END IF;
        IF v_authority_code <> 'DNCC' THEN
            RAISE EXCEPTION 'Invalid authority mapping: DNCC_OFFICER can only be assigned to the DNCC authority (attempted: %)', v_authority_code;
        END IF;

    ELSIF v_role_name = 'CITIZEN' THEN
        IF NEW.authority_id IS NOT NULL THEN
            RAISE EXCEPTION 'Invalid authority mapping: CITIZEN role cannot be assigned to an administrative authority';
        END IF;

    ELSIF v_role_name = 'PLATFORM_ADMIN' THEN
        IF NEW.authority_id IS NOT NULL THEN
            RAISE EXCEPTION 'Invalid authority mapping: PLATFORM_ADMIN role has platform-level scope and cannot be assigned to a specific residential or municipal authority';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS check_user_role_authority_trigger ON user_roles;
CREATE TRIGGER check_user_role_authority_trigger
BEFORE INSERT OR UPDATE ON user_roles
FOR EACH ROW EXECUTE FUNCTION trg_check_user_role_authority();

-- 2. Append-Only Protection for Audit Logs
CREATE OR REPLACE FUNCTION trg_prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Audit log entries are strictly immutable and cannot be updated or deleted.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_logs_immutable_trigger ON audit_logs;
CREATE TRIGGER audit_logs_immutable_trigger
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION trg_prevent_audit_log_mutation();

-- 3. Emergency Resources Audit & Verification Fields
ALTER TABLE emergency_resources
    ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS verified_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS verification_status VARCHAR(30) DEFAULT 'VERIFIED',
    ADD COLUMN IF NOT EXISTS last_inspected_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;

-- 4. Soft Deletion on Reports
ALTER TABLE reports
    ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

-- 5. Feedback Verification (Feedback must belong to report author and report must be resolved)
CREATE OR REPLACE FUNCTION trg_check_feedback_eligibility()
RETURNS TRIGGER AS $$
DECLARE
    v_report_user_id UUID;
    v_report_status VARCHAR(50);
BEGIN
    SELECT user_id, status INTO v_report_user_id, v_report_status 
    FROM reports WHERE id = NEW.report_id;
    
    IF v_report_user_id IS NULL THEN
        RAISE EXCEPTION 'Referenced report does not exist';
    END IF;

    IF v_report_user_id <> NEW.user_id THEN
        RAISE EXCEPTION 'Only the citizen who submitted the report can provide feedback on its resolution';
    END IF;

    IF v_report_status NOT IN ('Resolved', 'Closed') THEN
        RAISE EXCEPTION 'Feedback can only be submitted for Resolved or Closed reports (Current status: %)', v_report_status;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS feedback_eligibility_trigger ON feedback;
CREATE TRIGGER feedback_eligibility_trigger
BEFORE INSERT OR UPDATE ON feedback
FOR EACH ROW EXECUTE FUNCTION trg_check_feedback_eligibility();

-- 6. Coordinate Range Validation Constraints (Global decimal degrees)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_reports_lat') THEN
        ALTER TABLE reports ADD CONSTRAINT chk_reports_lat CHECK (latitude >= -90.0 AND latitude <= 90.0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_reports_lng') THEN
        ALTER TABLE reports ADD CONSTRAINT chk_reports_lng CHECK (longitude >= -180.0 AND longitude <= 180.0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_incidents_lat') THEN
        ALTER TABLE incidents ADD CONSTRAINT chk_incidents_lat CHECK (latitude >= -90.0 AND latitude <= 90.0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_incidents_lng') THEN
        ALTER TABLE incidents ADD CONSTRAINT chk_incidents_lng CHECK (longitude >= -180.0 AND longitude <= 180.0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_hz_lat') THEN
        ALTER TABLE hazard_zones ADD CONSTRAINT chk_hz_lat CHECK (center_latitude >= -90.0 AND center_latitude <= 90.0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_hz_lng') THEN
        ALTER TABLE hazard_zones ADD CONSTRAINT chk_hz_lng CHECK (center_longitude >= -180.0 AND center_longitude <= 180.0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_er_lat') THEN
        ALTER TABLE emergency_resources ADD CONSTRAINT chk_er_lat CHECK (latitude >= -90.0 AND latitude <= 90.0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_er_lng') THEN
        ALTER TABLE emergency_resources ADD CONSTRAINT chk_er_lng CHECK (longitude >= -180.0 AND longitude <= 180.0);
    END IF;
END $$;

