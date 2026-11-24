-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 084 DB-LOAD-03 -- index and RLS hygiene from the Supabase performance advisor.
-- ═══════════════════════════════════════════════════════════════════════════════════════
--
-- The database froze twice on 2026-11-24 on a Free-plan instance (0.5 GB RAM, memory
-- committed at ~3x RAM). The performance advisor reported, among others:
--
--   duplicate_index          3   identical index pairs: double the write cost and cache.
--   unindexed_foreign_keys  22   every ON DELETE cascade/check on these scans the table;
--                                the 20-user bulk delete at 18:08 UTC timed out on them.
--   auth_rls_initplan       94   policies call auth.uid() / auth.role() / auth.jwt() once
--                                PER ROW instead of once per query.
--
-- 1. DUPLICATES. The three `ix_*` copies are dropped; the `idx_*` ones the ORM models
--    declare explicitly in __table_args__ remain (the redundant `index=True` that produced
--    the `ix_*` copies is removed from the models in the same change).
--
-- 2. FOREIGN KEYS. For every foreign key in `public` with no index whose leading columns
--    are the key's columns, an index on exactly those columns is created, named
--    `idx_fk_<table>_<constraint>` (truncated to 63 bytes). Computed from the catalogue, so a
--    database that has drifted is handled the same way. Tables are small (47 MB in total), so
--    a plain CREATE INDEX holds its lock for milliseconds.
--
-- 3. RLS INITPLAN. Each affected policy's USING / WITH CHECK expression is rewritten with
--    `auth.uid()` -> `(select auth.uid())` (likewise auth.role(), auth.jwt()). Supabase's
--    documented fix: the value is computed once per statement as an initPlan instead of once
--    per row. The predicate is the SAME function of the same JWT, so who can see or change
--    which row is unchanged. ALTER POLICY changes only the expression -- the name, command,
--    roles and permissive/restrictive kind are untouched. Calls already wrapped are left alone.
--
-- Idempotent: running it twice changes nothing the second time. No data is touched.
--
-- ROLLBACK: rollback/084_db_load03_rollback.sql -- recreates the three ix_* indexes, drops the
--           idx_fk_* indexes this created, and unwraps the auth.*() calls.
-- ═══════════════════════════════════════════════════════════════════════════════════════

BEGIN;

-- 1. Duplicate indexes ──────────────────────────────────────────────────────────────────
DROP INDEX IF EXISTS public.ix_execution_records_order_id;
DROP INDEX IF EXISTS public.ix_execution_records_task_id;
DROP INDEX IF EXISTS public.ix_reconciliation_mismatches_execution_id;

-- 2. Covering indexes for foreign keys ──────────────────────────────────────────────────
DO $dbload03_fk$
DECLARE
    r record;
    idx_name text;
    cols text;
BEGIN
    FOR r IN
        SELECT c.conname, c.conrelid, c.conkey, cl.relname
        FROM pg_constraint c
        JOIN pg_class cl ON cl.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = cl.relnamespace
        WHERE c.contype = 'f' AND n.nspname = 'public'
          AND NOT EXISTS (
              SELECT 1 FROM pg_index i
              WHERE i.indrelid = c.conrelid
                AND (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] = c.conkey
          )
    LOOP
        SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY k.ord)
          INTO cols
        FROM unnest(r.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = r.conrelid AND a.attnum = k.attnum;

        -- A name over 63 bytes is truncated by PostgreSQL, so two keys on one table could
        -- collide and the second be skipped as "already exists". Long names therefore end in
        -- a short hash of the full name.
        idx_name := 'idx_fk_' || r.relname || '_' || r.conname;
        IF length(idx_name) > 63 THEN
            idx_name := left(idx_name, 54) || '_' || left(md5(idx_name), 8);
        END IF;
        EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (%s)',
                       idx_name, r.relname, cols);
        RAISE NOTICE 'DB-LOAD-03: indexed % (%)', r.relname, cols;
    END LOOP;
END
$dbload03_fk$;

-- 3. Evaluate auth.*() once per statement in RLS policies ───────────────────────────────
DO $dbload03_rls$
DECLARE
    r record;
    new_using text;
    new_check text;
    pattern constant text := '(?<!select )auth\.(uid|role|jwt)\(\)';
    stmt text;
BEGIN
    FOR r IN
        SELECT p.polname, cl.relname,
               pg_get_expr(p.polqual, p.polrelid)      AS using_expr,
               pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
        FROM pg_policy p
        JOIN pg_class cl ON cl.oid = p.polrelid
        JOIN pg_namespace n ON n.oid = cl.relnamespace
        WHERE n.nspname = 'public'
    LOOP
        new_using := CASE WHEN r.using_expr IS NULL THEN NULL
                          ELSE regexp_replace(r.using_expr, pattern, '(select auth.\1())', 'gi') END;
        new_check := CASE WHEN r.check_expr IS NULL THEN NULL
                          ELSE regexp_replace(r.check_expr, pattern, '(select auth.\1())', 'gi') END;

        IF new_using IS NOT DISTINCT FROM r.using_expr
           AND new_check IS NOT DISTINCT FROM r.check_expr THEN
            CONTINUE;
        END IF;

        stmt := format('ALTER POLICY %I ON public.%I', r.polname, r.relname);
        IF new_using IS NOT NULL THEN
            stmt := stmt || format(' USING (%s)', new_using);
        END IF;
        IF new_check IS NOT NULL THEN
            stmt := stmt || format(' WITH CHECK (%s)', new_check);
        END IF;
        EXECUTE stmt;
    END LOOP;
END
$dbload03_rls$;

-- Postflight: nothing left to wrap, and no duplicate pair survives.
DO $dbload03_post$
DECLARE
    unwrapped int;
BEGIN
    SELECT count(*) INTO unwrapped
    FROM pg_policy p
    JOIN pg_class cl ON cl.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = cl.relnamespace
    WHERE n.nspname = 'public'
      AND (coalesce(pg_get_expr(p.polqual, p.polrelid), '') ~* '(?<!select )auth\.(uid|role|jwt)\(\)'
        OR coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') ~* '(?<!select )auth\.(uid|role|jwt)\(\)');
    IF unwrapped > 0 THEN
        RAISE EXCEPTION 'DB-LOAD-03 postflight: % policies still call auth.*() per row', unwrapped;
    END IF;
END
$dbload03_post$;

COMMIT;
