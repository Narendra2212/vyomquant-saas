-- Rollback for 082_adv01_pin_function_search_path.sql: un-pin exactly the setting 082 wrote.
BEGIN;
DO $adv01_rb$
DECLARE r record;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND 'search_path=public, extensions, pg_temp' = ANY (coalesce(p.proconfig, '{}'))
    LOOP
        EXECUTE format('ALTER FUNCTION %s RESET search_path', r.sig);
    END LOOP;
END
$adv01_rb$;
COMMIT;
