-- ============================================================================
-- Migration 008: Assignment History Provenance
--
-- Adds provenance markers for new initial assignments and records when an
-- assignment is superseded. Existing reports remain marked as having no
-- guaranteed initial assignment history.
-- ============================================================================

DO $$
DECLARE
    duplicate_roots TEXT;
BEGIN
    SELECT string_agg(
        format('%s (root assignments: %s)', report_id, root_count),
        ', '
        ORDER BY report_id
    )
    INTO duplicate_roots
    FROM (
        SELECT report_id, COUNT(*) AS root_count
        FROM public.assignments
        WHERE from_authority_id IS NULL
        GROUP BY report_id
        HAVING COUNT(*) > 1
    ) AS duplicates;

    IF duplicate_roots IS NOT NULL THEN
        RAISE EXCEPTION
            'Migration 008 stopped: duplicate root assignments exist; review these report IDs before retrying: %',
            duplicate_roots;
    END IF;
END
$$;

ALTER TABLE public.assignments
    ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ;

ALTER TABLE public.reports
    ADD COLUMN IF NOT EXISTS initial_assignment_recorded
        BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_assignments_one_initial_per_report
    ON public.assignments (report_id)
    WHERE from_authority_id IS NULL;
