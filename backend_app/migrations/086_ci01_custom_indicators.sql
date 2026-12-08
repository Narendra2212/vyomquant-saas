-- ═══════════════════════════════════════════════════════════════════════════════
-- 086 — CI-01: custom indicators (saved, reusable groups of builder blocks)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- WHY
--   Every paid plan advertises a number of "custom indicators" (3 / 10 / 30 / 75),
--   but there was nowhere to keep one: core/usage_ledger.py listed the resource as
--   UNCOUNTABLE because no per-account store existed.
--
-- WHAT A CUSTOM INDICATOR IS
--   A named fragment of a strategy graph: indicator, maths, logic and feature
--   blocks plus the edges between them. The builder saves a selection of blocks as
--   one, and inserting one pastes a copy of those blocks into a strategy. The
--   strategy therefore stays an ordinary graph of registry blocks, so the
--   validator, compiler, engine and marketplace need no change, and editing or
--   deleting the saved indicator never alters a strategy that already uses it.
--
--   `definition` holds {nodes, edges, inputs, outputs}. The backend validates it
--   (backend_app/backend/strategy_dag/custom_indicators.py) before every write; the
--   constraints below are the backstop for a write that bypasses the API.
--
-- ACCESS
--   Owner-only through RLS for the `authenticated` role (the API uses the caller's
--   JWT), full access for service_role. A per-user hard cap of 500 rows protects the
--   table even if the plan quota check is raced; plan quotas are far below it.
--
-- Additive only: one new table, its policies, one trigger function.
-- ═══════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.custom_indicators (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    definition   JSONB NOT NULL,
    node_count   INTEGER NOT NULL,
    version      INTEGER NOT NULL DEFAULT 1,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_custom_indicator_name CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
    CONSTRAINT chk_custom_indicator_description CHECK (char_length(description) <= 500),
    CONSTRAINT chk_custom_indicator_definition_shape CHECK (
        jsonb_typeof(definition) = 'object'
        AND jsonb_typeof(definition -> 'nodes') = 'array'
        AND jsonb_typeof(definition -> 'edges') = 'array'
    ),
    CONSTRAINT chk_custom_indicator_definition_size CHECK (octet_length(definition::text) <= 200000),
    CONSTRAINT chk_custom_indicator_node_count CHECK (node_count BETWEEN 1 AND 40),
    CONSTRAINT chk_custom_indicator_version CHECK (version >= 1)
);

-- One name per owner, compared case-insensitively, so the palette never shows two
-- entries a user cannot tell apart.
CREATE UNIQUE INDEX IF NOT EXISTS uq_custom_indicators_user_name
    ON public.custom_indicators (user_id, lower(btrim(name)));
CREATE INDEX IF NOT EXISTS idx_custom_indicators_user_updated
    ON public.custom_indicators (user_id, updated_at DESC);

ALTER TABLE public.custom_indicators ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.custom_indicators FROM anon;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'custom_indicators' AND policyname = 'custom_indicators_owner_select') THEN
        CREATE POLICY custom_indicators_owner_select ON public.custom_indicators
            FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'custom_indicators' AND policyname = 'custom_indicators_owner_insert') THEN
        CREATE POLICY custom_indicators_owner_insert ON public.custom_indicators
            FOR INSERT TO authenticated WITH CHECK (user_id = (select auth.uid()));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'custom_indicators' AND policyname = 'custom_indicators_owner_update') THEN
        CREATE POLICY custom_indicators_owner_update ON public.custom_indicators
            FOR UPDATE TO authenticated
            USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'custom_indicators' AND policyname = 'custom_indicators_owner_delete') THEN
        CREATE POLICY custom_indicators_owner_delete ON public.custom_indicators
            FOR DELETE TO authenticated USING (user_id = (select auth.uid()));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'custom_indicators' AND policyname = 'custom_indicators_service_all') THEN
        CREATE POLICY custom_indicators_service_all ON public.custom_indicators
            FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.custom_indicators TO authenticated, service_role;

-- Owner and timestamps are not the client's to change, and a runaway client cannot
-- grow one account past the hard cap. SECURITY INVOKER: it reads only the caller's
-- own rows, which RLS already lets it see.
CREATE OR REPLACE FUNCTION public.custom_indicators_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('custom_indicators:' || NEW.user_id::text, 0));
        IF (SELECT count(*) FROM public.custom_indicators WHERE user_id = NEW.user_id) >= 500 THEN
            RAISE EXCEPTION 'custom indicator hard cap reached' USING ERRCODE = 'CI001';
        END IF;
        NEW.version := 1;
        NEW.created_at := now();
    ELSE
        IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
            RAISE EXCEPTION 'custom indicator owner cannot change' USING ERRCODE = 'CI002';
        END IF;
        NEW.created_at := OLD.created_at;
        NEW.version := OLD.version + 1;
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.custom_indicators_guard() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS trg_custom_indicators_guard ON public.custom_indicators;
CREATE TRIGGER trg_custom_indicators_guard
    BEFORE INSERT OR UPDATE ON public.custom_indicators
    FOR EACH ROW EXECUTE FUNCTION public.custom_indicators_guard();

COMMIT;
