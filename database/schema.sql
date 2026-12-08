
-- ============================================================================
-- CivicConnect Consolidated Reference Schema
-- Target Area: Bashundhara Residential Area, Dhaka, Bangladesh
--
-- PURPOSE
--   Cumulative reference of the database after migrations 001, 002, 003 and 004.
--   NOT executed directly. Use migrate.js to apply migrations.
--
-- OWNERSHIP
--   schema_migrations is managed exclusively by migrate.js.
--
-- CUMULATIVE SOURCES
--   001_initial_schema.sql
--   002_security_refinements.sql
--   003_seed_data.sql
-- ============================================================================

-- ============================================================================
-- TABLE 1: roles
-- ============================================================================
CREATE TABLE IF NOT EXISTS roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(50) UNIQUE NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 2: authorities
-- ============================================================================
CREATE TABLE IF NOT EXISTS authorities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(50) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    jurisdiction_notes TEXT,
    contact_email VARCHAR(255),
    contact_phone VARCHAR(50),
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 3: users
-- ============================================================================
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255),
    full_name VARCHAR(150) NOT NULL,
    phone_number VARCHAR(20),
    residential_block VARCHAR(10),
    house_road_info TEXT,
    is_verified BOOLEAN DEFAULT FALSE,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 4: user_roles
-- ============================================================================
CREATE TABLE IF NOT EXISTS user_roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
    authority_id UUID REFERENCES authorities(id) ON DELETE SET NULL,
    assigned_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, role_id)
);

-- ============================================================================
-- Trigger: enforce role-authority mapping
-- ============================================================================
CREATE OR REPLACE FUNCTION trg_check_user_role_authority()
RETURNS TRIGGER AS $$
DECLARE
    v_role_name VARCHAR(50);
    v_authority_code VARCHAR(50);
BEGIN
    SELECT name INTO v_role_name
    FROM roles
    WHERE id = NEW.role_id;

    IF v_role_name IS NULL THEN
        RAISE EXCEPTION 'Referenced role_id % does not exist', NEW.role_id;
    END IF;

    IF NEW.authority_id IS NOT NULL THEN
        SELECT code INTO v_authority_code
        FROM authorities
        WHERE id = NEW.authority_id;

        IF v_authority_code IS NULL THEN
            RAISE EXCEPTION 'Referenced authority_id % does not exist', NEW.authority_id;
        END IF;
    END IF;

    IF v_role_name = 'BWA_ADMIN' THEN
        IF NEW.authority_id IS NULL OR v_authority_code <> 'BWA' THEN
            RAISE EXCEPTION 'BWA_ADMIN must be assigned to the BWA authority';
        END IF;

    ELSIF v_role_name = 'DNCC_OFFICER' THEN
        IF NEW.authority_id IS NULL OR v_authority_code <> 'DNCC' THEN
            RAISE EXCEPTION 'DNCC_OFFICER must be assigned to the DNCC authority';
        END IF;

    ELSIF v_role_name IN ('CITIZEN', 'PLATFORM_ADMIN') THEN
        IF NEW.authority_id IS NOT NULL THEN
            RAISE EXCEPTION '% cannot be assigned to an administrative authority',
                v_role_name;
        END IF;

    ELSE
        RAISE EXCEPTION 'Unsupported role: %', v_role_name;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS check_user_role_authority_trigger ON user_roles;

CREATE TRIGGER check_user_role_authority_trigger
BEFORE INSERT OR UPDATE ON user_roles
FOR EACH ROW
EXECUTE FUNCTION trg_check_user_role_authority();

-- ============================================================================
-- TABLE 5: categories
-- ============================================================================
CREATE TABLE IF NOT EXISTS categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(100) UNIQUE NOT NULL,
    code VARCHAR(50) UNIQUE NOT NULL,
    description TEXT,
    default_authority_id UUID REFERENCES authorities(id),
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 6: reports
-- ============================================================================
CREATE TABLE IF NOT EXISTS reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tracking_code VARCHAR(30) UNIQUE NOT NULL,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    category_id UUID NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    title VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,
    latitude DECIMAL(10,8) NOT NULL
        CONSTRAINT chk_reports_lat
        CHECK (latitude >= -90.0 AND latitude <= 90.0),
    longitude DECIMAL(11,8) NOT NULL
        CONSTRAINT chk_reports_lng
        CHECK (longitude >= -180.0 AND longitude <= 180.0),
    location_description TEXT,
    block VARCHAR(10) NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'Submitted',
    priority VARCHAR(20) DEFAULT 'Medium',
    assigned_authority_id UUID REFERENCES authorities(id),
    initial_assignment_recorded BOOLEAN NOT NULL DEFAULT FALSE,
    is_archived BOOLEAN DEFAULT FALSE,
    deleted_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 7: report_images
-- ============================================================================
CREATE TABLE IF NOT EXISTS report_images (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    image_url TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    caption VARCHAR(255),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 8: report_verifications
-- ============================================================================
CREATE TABLE IF NOT EXISTS report_verifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    moderator_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    decision VARCHAR(50) NOT NULL,
    rejection_reason TEXT,
    moderator_notes TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 9: assignments
-- ============================================================================
CREATE TABLE IF NOT EXISTS assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    from_authority_id UUID REFERENCES authorities(id),
    to_authority_id UUID NOT NULL REFERENCES authorities(id),
    assigned_by_user_id UUID REFERENCES users(id),
    reason TEXT,
    assignment_notes TEXT,
    status VARCHAR(50) DEFAULT 'PENDING_ACCEPTANCE',
    assigned_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    responded_at TIMESTAMPTZ,
    superseded_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_assignments_one_initial_per_report
    ON assignments (report_id)
    WHERE from_authority_id IS NULL;

-- ============================================================================
-- TABLE 10: report_status_history
-- Preserve status history when reports are retained.
-- ============================================================================
CREATE TABLE IF NOT EXISTS report_status_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id UUID NOT NULL REFERENCES reports(id) ON DELETE RESTRICT,
    previous_status VARCHAR(50),
    new_status VARCHAR(50) NOT NULL,
    changed_by_user_id UUID NOT NULL REFERENCES users(id),
    change_reason TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 11: comments
-- ============================================================================
CREATE TABLE IF NOT EXISTS comments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    content TEXT NOT NULL,
    is_official_response BOOLEAN DEFAULT FALSE,
    is_internal_note BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 12: report_support
-- ============================================================================
CREATE TABLE IF NOT EXISTS report_support (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    supported_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (report_id, user_id)
);

-- ============================================================================
-- TABLE 13: feedback
-- ============================================================================
CREATE TABLE IF NOT EXISTS feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id UUID UNIQUE NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    rating INTEGER CHECK (rating >= 1 AND rating <= 5),
    comments TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- Trigger: feedback eligibility
-- ============================================================================
CREATE OR REPLACE FUNCTION trg_check_feedback_eligibility()
RETURNS TRIGGER AS $$
DECLARE
    v_report_user_id UUID;
    v_report_status VARCHAR(50);
BEGIN
    SELECT user_id, status
    INTO v_report_user_id, v_report_status
    FROM reports
    WHERE id = NEW.report_id;

    IF v_report_user_id IS NULL THEN
        RAISE EXCEPTION 'Referenced report does not exist';
    END IF;

    IF v_report_user_id <> NEW.user_id THEN
        RAISE EXCEPTION 'Only the report submitter can provide feedback';
    END IF;

    IF v_report_status NOT IN ('Resolved', 'Closed') THEN
        RAISE EXCEPTION 'Feedback is only permitted for Resolved or Closed reports';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS feedback_eligibility_trigger ON feedback;

CREATE TRIGGER feedback_eligibility_trigger
BEFORE INSERT OR UPDATE ON feedback
FOR EACH ROW
EXECUTE FUNCTION trg_check_feedback_eligibility();

-- ============================================================================
-- TABLE 14: notifications
-- ============================================================================
CREATE TABLE IF NOT EXISTS notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    report_id UUID REFERENCES reports(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    type VARCHAR(50) NOT NULL,
    is_read BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 15: audit_logs
-- Append-only audit records. User deletion is restricted to preserve attribution.
-- ============================================================================
CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
    action VARCHAR(100) NOT NULL,
    entity_type VARCHAR(50),
    entity_id UUID,
    ip_address VARCHAR(50),
    user_agent TEXT,
    details JSONB,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- Trigger: immutable audit logs
-- ============================================================================
CREATE OR REPLACE FUNCTION trg_prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Audit log entries are immutable and cannot be updated or deleted.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_logs_immutable_trigger ON audit_logs;

CREATE TRIGGER audit_logs_immutable_trigger
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW
EXECUTE FUNCTION trg_prevent_audit_log_mutation();

-- ============================================================================
-- TABLE 16: incidents
-- ============================================================================
CREATE TABLE IF NOT EXISTS incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tracking_code VARCHAR(30) UNIQUE NOT NULL,
    reporter_user_id UUID NOT NULL REFERENCES users(id),
    incident_type VARCHAR(50) NOT NULL,
    severity VARCHAR(20) NOT NULL,
    title VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,
    latitude DECIMAL(10,8) NOT NULL
        CONSTRAINT chk_incidents_lat
        CHECK (latitude >= -90.0 AND latitude <= 90.0),
    longitude DECIMAL(11,8) NOT NULL
        CONSTRAINT chk_incidents_lng
        CHECK (longitude >= -180.0 AND longitude <= 180.0),
    location_description TEXT,
    block VARCHAR(10) NOT NULL,
    occurrence_time TIMESTAMPTZ NOT NULL,
    status VARCHAR(50) DEFAULT 'Reported',
    verified_by_user_id UUID REFERENCES users(id),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 17: incident_images
-- ============================================================================
CREATE TABLE IF NOT EXISTS incident_images (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    image_url TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 18: hazard_zones
-- ============================================================================
CREATE TABLE IF NOT EXISTS hazard_zones (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title VARCHAR(200) NOT NULL,
    hazard_type VARCHAR(50) NOT NULL,
    severity VARCHAR(20) NOT NULL,
    description TEXT NOT NULL,
    radius_meters INTEGER NOT NULL DEFAULT 50,
    center_latitude DECIMAL(10,8) NOT NULL
        CONSTRAINT chk_hz_lat
        CHECK (center_latitude >= -90.0 AND center_latitude <= 90.0),
    center_longitude DECIMAL(11,8) NOT NULL
        CONSTRAINT chk_hz_lng
        CHECK (center_longitude >= -180.0 AND center_longitude <= 180.0),
    polygon_geojson JSONB,
    block VARCHAR(10) NOT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    authorized_by_user_id UUID NOT NULL REFERENCES users(id),
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- TABLE 19: hazard_zone_incidents
-- ============================================================================
CREATE TABLE IF NOT EXISTS hazard_zone_incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    hazard_zone_id UUID NOT NULL REFERENCES hazard_zones(id) ON DELETE CASCADE,
    incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (hazard_zone_id, incident_id)
);

-- ============================================================================
-- TABLE 20: emergency_resources
-- ============================================================================
CREATE TABLE IF NOT EXISTS emergency_resources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) NOT NULL,
    category VARCHAR(50) NOT NULL,
    address TEXT NOT NULL,
    block VARCHAR(10),
    contact_phone VARCHAR(50) NOT NULL,
    secondary_phone VARCHAR(50),
    latitude DECIMAL(10,8) NOT NULL
        CONSTRAINT chk_er_lat
        CHECK (latitude >= -90.0 AND latitude <= 90.0),
    longitude DECIMAL(11,8) NOT NULL
        CONSTRAINT chk_er_lng
        CHECK (longitude >= -180.0 AND longitude <= 180.0),
    is_verified BOOLEAN NOT NULL DEFAULT FALSE,
    verification_status VARCHAR(30) NOT NULL DEFAULT 'PENDING_VERIFICATION',
    last_inspected_at TIMESTAMPTZ,
    operational_hours VARCHAR(100) DEFAULT '24/7',
    created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    verified_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- INDEXES
-- ============================================================================
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_roles_one_role_per_user
    ON user_roles(user_id);

CREATE INDEX IF NOT EXISTS idx_reports_user_id
    ON reports(user_id);

CREATE INDEX IF NOT EXISTS idx_reports_status
    ON reports(status);

CREATE INDEX IF NOT EXISTS idx_reports_block
    ON reports(block);

CREATE INDEX IF NOT EXISTS idx_reports_category_id
    ON reports(category_id);

CREATE INDEX IF NOT EXISTS idx_reports_created_at
    ON reports(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_incidents_status
    ON incidents(status);

CREATE INDEX IF NOT EXISTS idx_incidents_block
    ON incidents(block);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
    ON notifications(user_id)
    WHERE is_read = FALSE;

CREATE INDEX IF NOT EXISTS idx_audit_logs_action
    ON audit_logs(action);

CREATE INDEX IF NOT EXISTS idx_emergency_resources_category
    ON emergency_resources(category);

-- ============================================================================
-- SEED DATA (from migration 003)
-- ============================================================================

-- 1. Standard system roles
INSERT INTO roles (id, name, description) VALUES
    ('00000000-0000-0000-0000-000000000001',
     'CITIZEN',
     'Registered resident of Bashundhara R/A with reporting privileges'),

    ('00000000-0000-0000-0000-000000000002',
     'BWA_ADMIN',
     'Bashundhara Welfare Association moderator and community manager'),

    ('00000000-0000-0000-0000-000000000003',
     'DNCC_OFFICER',
     'City Corporation authority official handling municipal resolutions'),

    ('00000000-0000-0000-0000-000000000004',
     'PLATFORM_ADMIN',
     'Super administrator managing users, roles, and system configurations')
ON CONFLICT (name) DO NOTHING;

-- 2. Standard administrative authorities.
-- Contact details are NULL until independently verified.
INSERT INTO authorities (
    id, code, name, description, contact_email, contact_phone
) VALUES
    (
        '10000000-0000-0000-0000-000000000001',
        'BWA',
        'Bashundhara Welfare Association',
        'Local residential welfare association governing Bashundhara R/A',
        NULL,
        NULL
    ),
    (
        '10000000-0000-0000-0000-000000000002',
        'DNCC',
        'Dhaka North City Corporation',
        'Municipal civic authority for drainage, waste disposal, and arterial infrastructure',
        NULL,
        NULL
    )
ON CONFLICT (code) DO NOTHING;

-- 3. Initial issue categories.
-- Resolve authority IDs by unique authority code, not assumed UUID.
INSERT INTO categories (
    name, code, description, default_authority_id
)
SELECT
    seed.name,
    seed.code,
    seed.description,
    authority.id
FROM (
    VALUES
        (
            'Waste Management & Garbage Collection',
            'WASTE_MGMT',
            'Uncollected garbage, overflowing roadside bins, illegal dumping',
            'DNCC'
        ),
        (
            'Road & Pavement Damage',
            'ROAD_DAMAGE',
            'Potholes, broken footpaths, damaged curbs',
            'BWA'
        ),
        (
            'Street Lighting & Electrical Wiring',
            'STREET_LIGHT',
            'Non-functioning streetlights, dangling overhead cables',
            'BWA'
        ),
        (
            'Drainage & Waterlogging',
            'DRAINAGE',
            'Clogged storm drains, stagnant water on roads during rain',
            'DNCC'
        ),
        (
            'Community Security & Noise',
            'COMMUNITY_SECURITY',
            'Suspicious activity, gate security concerns, excessive noise',
            'BWA'
        ),
        (
            'Public Safety & Fire Hazard',
            'PUBLIC_SAFETY',
            'Hazardous electrical transformer, blocked fire truck access',
            'BWA'
        )
) AS seed(name, code, description, authority_code)
JOIN authorities AS authority
    ON authority.code = seed.authority_code
ON CONFLICT (code) DO NOTHING;
