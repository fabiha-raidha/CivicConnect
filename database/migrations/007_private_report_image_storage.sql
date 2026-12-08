
-- ============================================================
-- CivicConnect
-- Migration 007: Private Report Image Storage
--
-- Creates a private Storage bucket and restricts access to:
--   1. Citizens who own the report.
--   2. BWA administrators assigned to the report's authority.
--   3. DNCC officers assigned to the report's authority.
--
-- No public image access.
-- No client-side service-role credentials.
-- ============================================================


-- 1. Create or enforce the private report-images bucket.

INSERT INTO storage.buckets (
    id,
    name,
    public,
    file_size_limit,
    allowed_mime_types
)
VALUES (
    'report-images',
    'report-images',
    FALSE,
    5242880,
    ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
)
ON CONFLICT (id) DO UPDATE
SET
    name = EXCLUDED.name,
    public = FALSE,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;


-- 2. Create the authorization helper.
--
-- Expected object path:
--   {citizen-user-id}/{report-id}/{random-filename}.jpg
--
-- SECURITY DEFINER allows this function to read application
-- tables without granting authenticated users direct access.
--
-- The empty search_path and fully qualified references help
-- prevent object-shadowing attacks.

CREATE OR REPLACE FUNCTION public.can_access_report_image(
    p_object_name TEXT,
    p_operation TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_user_id UUID := auth.uid();
    v_path_parts TEXT[];
    v_owner_id UUID;
    v_report_id UUID;
    v_report_owner_id UUID;
    v_assigned_authority_id UUID;
BEGIN
    IF v_user_id IS NULL
       OR p_object_name IS NULL
       OR p_operation IS NULL
       OR p_operation NOT IN ('upload', 'read')
    THEN
        RETURN FALSE;
    END IF;

    -- Require exactly three path segments.
    v_path_parts := pg_catalog.string_to_array(
        p_object_name,
        '/'
    );

    IF pg_catalog.cardinality(v_path_parts) <> 3
       OR v_path_parts[3] !~
          '^[A-Za-z0-9_-]{1,80}\.(jpg|jpeg|png|webp)$'
    THEN
        RETURN FALSE;
    END IF;

    -- Parse the user and report UUIDs safely.
    BEGIN
        v_owner_id := v_path_parts[1]::UUID;
        v_report_id := v_path_parts[2]::UUID;
    EXCEPTION
        WHEN invalid_text_representation THEN
            RETURN FALSE;
    END;

    -- Require canonical UUID folder names.
    IF v_path_parts[1] <> v_owner_id::TEXT
       OR v_path_parts[2] <> v_report_id::TEXT
    THEN
        RETURN FALSE;
    END IF;

    -- Require an active CivicConnect account.
    IF NOT EXISTS (
        SELECT 1
        FROM public.users AS u
        WHERE u.id = v_user_id
          AND u.is_active IS TRUE
    ) THEN
        RETURN FALSE;
    END IF;

    -- Retrieve the report owner and current authority assignment.
    SELECT
        r.user_id,
        r.assigned_authority_id
    INTO
        v_report_owner_id,
        v_assigned_authority_id
    FROM public.reports AS r
    WHERE r.id = v_report_id
      AND r.deleted_at IS NULL;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    -- The path must identify the actual report owner.
    IF v_owner_id IS DISTINCT FROM v_report_owner_id THEN
        RETURN FALSE;
    END IF;

    -- Only the report owner can upload.
    IF p_operation = 'upload' THEN
        RETURN v_user_id = v_report_owner_id;
    END IF;

    -- Citizens can read their own report images.
    IF v_user_id = v_report_owner_id THEN
        RETURN TRUE;
    END IF;

    -- Staff can read images only when their role and authority
    -- match the report's current assigned authority.
    RETURN EXISTS (
        SELECT 1
        FROM public.user_roles AS ur
        JOIN public.roles AS ro
          ON ro.id = ur.role_id
        JOIN public.authorities AS a
          ON a.id = ur.authority_id
        WHERE ur.user_id = v_user_id
          AND ur.authority_id = v_assigned_authority_id
          AND (
              (ro.name = 'BWA_ADMIN' AND a.code = 'BWA')
              OR
              (ro.name = 'DNCC_OFFICER' AND a.code = 'DNCC')
          )
    );
END;
$function$;


-- 3. Explicitly assign the trusted function owner.

ALTER FUNCTION public.can_access_report_image(TEXT, TEXT)
OWNER TO postgres;


-- 4. Restrict function execution privileges.

REVOKE ALL ON FUNCTION
    public.can_access_report_image(TEXT, TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.can_access_report_image(TEXT, TEXT)
TO authenticated;


-- 5. Permit authenticated users to read authorized images.

CREATE POLICY "report_images_authenticated_read"
ON storage.objects
FOR SELECT
TO authenticated
USING (
    bucket_id = 'report-images'
    AND public.can_access_report_image(name, 'read')
);


-- 6. Permit authenticated citizens to upload to their own reports.

CREATE POLICY "report_images_authenticated_upload"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
    bucket_id = 'report-images'
    AND public.can_access_report_image(name, 'upload')
);


-- No UPDATE or DELETE policy is created in this migration.
-- Public access is intentionally disabled.
