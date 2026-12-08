-- ============================================================================
-- Migration 004: Performance Indexes
-- Purpose: Add indexes used by report, incident, notification and audit queries.
-- Idempotent: Safe to retry.
-- ============================================================================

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
