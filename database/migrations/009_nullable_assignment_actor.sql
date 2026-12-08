-- ============================================================================
-- Migration 009: Nullable Assignment Actor
--
-- Automatic assignments have no human assignment actor. Existing assignment
-- actors remain unchanged; non-null values continue to reference users.
-- ============================================================================

ALTER TABLE public.assignments
    ALTER COLUMN assigned_by_user_id DROP NOT NULL;
