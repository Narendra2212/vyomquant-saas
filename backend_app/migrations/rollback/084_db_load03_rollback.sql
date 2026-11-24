-- ROLLBACK for 084 DB-LOAD-03. Restores the previous shape; touches no data.
--
-- Note the RLS step is not a perfect inverse if a policy was ALREADY written with
-- `(select auth.uid())` before 084 ran: it is unwrapped too. That is harmless -- the two
-- forms are the same predicate -- and is why 084 is the preferred state.

BEGIN;

CREATE INDEX IF NOT EXISTS ix_execution_records_order_id ON public.execution_records (order_id);
CREATE INDEX IF NOT EXISTS ix_execution_records_task_id ON public.execution_records (task_id);
CREATE INDEX IF NOT EXISTS ix_reconciliation_mismatches_execution_id
    ON public.reconciliation_mismatches (execution_id);

DO $rb$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT i.relname AS idx
        FROM pg_class i JOIN pg_namespace n ON n.oid = i.relnamespace
        WHERE i.relkind = 'i' AND n.nspname = 'public' AND i.relname LIKE 'idx\_fk\_%'
    LOOP
        EXECUTE format('DROP INDEX IF EXISTS public.%I', r.idx);
    END LOOP;
END
$rb$;

DO $rb_rls$
DECLARE
    r record;
    u text;
    c text;
    stmt text;
    wrapped constant text := '\(\s*select\s+auth\.(uid|role|jwt)\(\)(\s+as\s+\w+)?\s*\)';
BEGIN
    FOR r IN
        SELECT p.polname, cl.relname,
               pg_get_expr(p.polqual, p.polrelid) AS using_expr,
               pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
        FROM pg_policy p
        JOIN pg_class cl ON cl.oid = p.polrelid
        JOIN pg_namespace n ON n.oid = cl.relnamespace
        WHERE n.nspname = 'public'
    LOOP
        u := CASE WHEN r.using_expr IS NULL THEN NULL
                  ELSE regexp_replace(r.using_expr, wrapped, 'auth.\1()', 'gi') END;
        c := CASE WHEN r.check_expr IS NULL THEN NULL
                  ELSE regexp_replace(r.check_expr, wrapped, 'auth.\1()', 'gi') END;
        IF u IS NOT DISTINCT FROM r.using_expr AND c IS NOT DISTINCT FROM r.check_expr THEN
            CONTINUE;
        END IF;
        stmt := format('ALTER POLICY %I ON public.%I', r.polname, r.relname);
        IF u IS NOT NULL THEN stmt := stmt || format(' USING (%s)', u); END IF;
        IF c IS NOT NULL THEN stmt := stmt || format(' WITH CHECK (%s)', c); END IF;
        EXECUTE stmt;
    END LOOP;
END
$rb_rls$;

COMMIT;
