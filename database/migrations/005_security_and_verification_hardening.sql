
-- Migration 005: Security and Verification Hardening
--
-- Reconciles the migration history with the intended schema.
-- Safe for the current database, where these changes are
-- already present. Also applies them on a fresh installation.

-- 1. Restrict deletion of reports with status history.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.report_status_history'::regclass
          AND conname = 'report_status_history_report_id_fkey'
          AND contype = 'f'
          AND confdeltype <> 'r'
    ) THEN
        ALTER TABLE public.report_status_history
            DROP CONSTRAINT report_status_history_report_id_fkey;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.report_status_history'::regclass
          AND conname = 'report_status_history_report_id_fkey'
          AND contype = 'f'
    ) THEN
        ALTER TABLE public.report_status_history
            ADD CONSTRAINT report_status_history_report_id_fkey
            FOREIGN KEY (report_id)
            REFERENCES public.reports(id)
            ON DELETE RESTRICT;
    END IF;
END
$$;

-- 2. Restrict deletion of users referenced in audit logs.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.audit_logs'::regclass
          AND conname = 'audit_logs_user_id_fkey'
          AND contype = 'f'
          AND confdeltype <> 'r'
    ) THEN
        ALTER TABLE public.audit_logs
            DROP CONSTRAINT audit_logs_user_id_fkey;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.audit_logs'::regclass
          AND conname = 'audit_logs_user_id_fkey'
          AND contype = 'f'
    ) THEN
        ALTER TABLE public.audit_logs
            ADD CONSTRAINT audit_logs_user_id_fkey
            FOREIGN KEY (user_id)
            REFERENCES public.users(id)
            ON DELETE RESTRICT;
    END IF;
END
$$;

-- 3. Ensure emergency-resource verification fields are safe.
-- Preserve existing non-null values.
UPDATE public.emergency_resources
SET is_verified = COALESCE(
    verification_status = 'VERIFIED',
    FALSE
)
WHERE is_verified IS NULL;

UPDATE public.emergency_resources
SET verification_status =
    CASE
        WHEN is_verified IS TRUE THEN 'VERIFIED'
        ELSE 'PENDING_VERIFICATION'
    END
WHERE verification_status IS NULL;

ALTER TABLE public.emergency_resources
    ALTER COLUMN is_verified SET DEFAULT FALSE,
    ALTER COLUMN is_verified SET NOT NULL,
    ALTER COLUMN verification_status
        SET DEFAULT 'PENDING_VERIFICATION',
    ALTER COLUMN verification_status SET NOT NULL;

-- 4. Do not automatically mark resources as inspected.
ALTER TABLE public.emergency_resources
    ALTER COLUMN last_inspected_at DROP DEFAULT;

-- 5. Enforce strict role-to-authority mapping.
CREATE OR REPLACE FUNCTION public.trg_check_user_role_authority()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
    v_role_name VARCHAR(50);
    v_authority_code VARCHAR(50);
BEGIN
    SELECT name
    INTO v_role_name
    FROM public.roles
    WHERE id = NEW.role_id;

    IF v_role_name IS NULL THEN
        RAISE EXCEPTION
            'Referenced role_id % does not exist in roles table',
            NEW.role_id;
    END IF;

    IF NEW.authority_id IS NOT NULL THEN
        SELECT code
        INTO v_authority_code
        FROM public.authorities
        WHERE id = NEW.authority_id;

        IF v_authority_code IS NULL THEN
            RAISE EXCEPTION
                'Referenced authority_id % does not exist in authorities table',
                NEW.authority_id;
        END IF;
    ELSE
        v_authority_code := NULL;
    END IF;

    IF v_role_name = 'BWA_ADMIN' THEN
        IF NEW.authority_id IS NULL THEN
            RAISE EXCEPTION
                'BWA_ADMIN role must be assigned to an authority (BWA authority is required)';
        END IF;

        IF v_authority_code <> 'BWA' THEN
            RAISE EXCEPTION
                'Invalid authority mapping: BWA_ADMIN can only be assigned to the BWA authority (attempted: %)',
                v_authority_code;
        END IF;

    ELSIF v_role_name = 'DNCC_OFFICER' THEN
        IF NEW.authority_id IS NULL THEN
            RAISE EXCEPTION
                'DNCC_OFFICER role must be assigned to an authority (DNCC authority is required)';
        END IF;

        IF v_authority_code <> 'DNCC' THEN
            RAISE EXCEPTION
                'Invalid authority mapping: DNCC_OFFICER can only be assigned to the DNCC authority (attempted: %)',
                v_authority_code;
        END IF;

    ELSIF v_role_name = 'CITIZEN' THEN
        IF NEW.authority_id IS NOT NULL THEN
            RAISE EXCEPTION
                'Invalid authority mapping: CITIZEN role cannot be assigned to an administrative authority';
        END IF;

    ELSIF v_role_name = 'PLATFORM_ADMIN' THEN
        IF NEW.authority_id IS NOT NULL THEN
            RAISE EXCEPTION
                'Invalid authority mapping: PLATFORM_ADMIN role has platform-level scope and cannot be assigned to a specific residential or municipal authority';
        END IF;

    ELSE
        RAISE EXCEPTION 'Unsupported role: %', v_role_name;
    END IF;

    RETURN NEW;
END;
$function$;
