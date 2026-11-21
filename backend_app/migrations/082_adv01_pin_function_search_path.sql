-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 082 ADV-01 -- pin search_path on every public plpgsql / sql function that lacks one.
-- ═══════════════════════════════════════════════════════════════════════════════════════
--
-- The Supabase security advisor flags 36 functions in `public` with a role-mutable
-- search_path (lint 0011). Several are SECURITY DEFINER (`handle_new_user`,
-- `increment_ml_addon`, `create_referral_code_for_user__impl`); a definer function that
-- resolves unqualified names through the CALLER's search_path can be steered by a schema the
-- caller controls. The rest are trigger guards (append-only, immutability, browser-role
-- guards) whose correctness should not depend on the session either.
--
-- THE CHANGE. `ALTER FUNCTION ... SET search_path = public, extensions, pg_temp` for each
-- such function. `extensions` is where Supabase installs pgcrypto (`digest`, used by the
-- signal audit chain) and uuid helpers, so a function that called them unqualified keeps
-- resolving them; `pg_temp` last so a temporary object can never shadow a real one. No
-- function body changes; no privilege changes; no data is touched.
--
-- Computed from the catalogue rather than listed, so a database that has drifted from the
-- repository is handled the same way and nothing is missed or double-altered. Functions that
-- already pin a search_path are left exactly as they are. Idempotent.
--
-- ROLLBACK: rollback/082_adv01_rollback.sql -- RESET search_path on the functions this
--           migration pinned (those whose setting is exactly the value set here).
-- ═══════════════════════════════════════════════════════════════════════════════════════

BEGIN;

DO $adv01$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        JOIN pg_language l ON l.oid = p.prolang
        WHERE n.nspname = 'public'
          AND p.prokind = 'f'
          AND l.lanname IN ('plpgsql', 'sql')
          AND NOT EXISTS (
              SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%'
          )
          -- functions owned by an extension are the extension's to manage
          AND NOT EXISTS (
              SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e'
          )
    LOOP
        EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions, pg_temp', r.sig);
    END LOOP;
END
$adv01$;

COMMIT;
