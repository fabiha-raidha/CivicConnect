-- ============================================================================
-- Migration 003: Idempotent Seed Data (Roles, Authorities, Categories)
-- Project: CivicConnect (Bashundhara R/A)
-- Safe for execution following 001_initial_schema.sql and 002_security_refinements.sql
-- ============================================================================

-- 1. Insert Standard System Roles
INSERT INTO roles (id, name, description) VALUES
    ('00000000-0000-0000-0000-000000000001', 'CITIZEN', 'Registered resident of Bashundhara R/A with reporting privileges'),
    ('00000000-0000-0000-0000-000000000002', 'BWA_ADMIN', 'Bashundhara Welfare Association moderator and community manager'),
    ('00000000-0000-0000-0000-000000000003', 'DNCC_OFFICER', 'City Corporation authority official handling municipal resolutions'),
    ('00000000-0000-0000-0000-000000000004', 'PLATFORM_ADMIN', 'Super administrator managing users, roles, and system configurations')
ON CONFLICT (name) DO NOTHING;

-- 2. Insert Standard Administrative Authorities
INSERT INTO authorities (id, code, name, description, contact_email, contact_phone) VALUES
    ('10000000-0000-0000-0000-000000000001', 'BWA', 'Bashundhara Welfare Association', 'Local residential welfare association governing Bashundhara R/A', 'info@bwa-bashundhara.org', '+88028431000'),
    ('10000000-0000-0000-0000-000000000002', 'DNCC', 'Dhaka North City Corporation', 'Municipal civic authority for drainage, waste disposal, and arterial infrastructure', 'contact@dncc.gov.bd', '16106')
ON CONFLICT (code) DO NOTHING;

-- 3. Insert Initial Issue Categories
INSERT INTO categories (name, code, description, default_authority_id) VALUES
    ('Waste Management & Garbage Collection', 'WASTE_MGMT', 'Uncollected garbage, overflowing roadside bins, illegal dumping', '10000000-0000-0000-0000-000000000002'),
    ('Road & Pavement Damage', 'ROAD_DAMAGE', 'Potholes, broken footpaths, damaged curbs', '10000000-0000-0000-0000-000000000001'),
    ('Street Lighting & Electrical Wiring', 'STREET_LIGHT', 'Non-functioning streetlights, dangling overhead cables', '10000000-0000-0000-0000-000000000001'),
    ('Drainage & Waterlogging', 'DRAINAGE', 'Clogged storm drains, stagnant water on roads during rain', '10000000-0000-0000-0000-000000000002'),
    ('Community Security & Noise', 'COMMUNITY_SECURITY', 'Suspicious activity, gate security concerns, excessive noise', '10000000-0000-0000-0000-000000000001'),
    ('Public Safety & Fire Hazard', 'PUBLIC_SAFETY', 'Hazardous electrical transformer, blocked fire truck access', '10000000-0000-0000-0000-000000000001')
ON CONFLICT (code) DO NOTHING;

