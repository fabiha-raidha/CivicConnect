-- Migration 006: Enforce one system role per user.
--
-- CivicConnect uses one system role per account:
-- CITIZEN, BWA_ADMIN, DNCC_OFFICER, or PLATFORM_ADMIN.
--
-- Existing data was checked before introducing this constraint.

CREATE UNIQUE INDEX IF NOT EXISTS
    uq_user_roles_one_role_per_user
ON public.user_roles (user_id);
