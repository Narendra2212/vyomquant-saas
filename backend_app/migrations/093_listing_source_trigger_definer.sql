-- ═══════════════════════════════════════════════════════════════════════════════
-- 093: run the listing_source trigger as its owner.
--
-- 092's trg_ls_listing_source looks up public.platform_accounts, which only
-- service_role can read. The trigger function ran with the privileges of the
-- caller, so an insert or an author_id update on library_strategies by the
-- authenticated role failed with "permission denied for table
-- platform_accounts" before row-level security could decide it. That turned
-- the creator re-assignment refusal (bug 057) into a privilege error and would
-- refuse any browser-side write that touches author_id.
--
-- The function becomes SECURITY DEFINER with a pinned search_path, so it reads
-- platform_accounts as its owner and the row-level policies decide the write
-- exactly as before 092. Nothing else changes: platform_accounts stays
-- service-role only, and the function is only reachable through the trigger.
-- ═══════════════════════════════════════════════════════════════════════════════
BEGIN;

CREATE OR REPLACE FUNCTION public.library_strategies_check_listing_source()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
    v_platform boolean;
BEGIN
    SELECT EXISTS (SELECT 1 FROM public.platform_accounts WHERE user_id = NEW.author_id)
      INTO v_platform;
    IF NEW.listing_source = 'platform' AND NOT v_platform THEN
        RAISE EXCEPTION 'a platform listing must be authored by a platform account'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.listing_source <> 'platform' AND v_platform THEN
        RAISE EXCEPTION 'a platform account can only author platform listings'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$fn$;

REVOKE ALL ON FUNCTION public.library_strategies_check_listing_source() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.library_strategies_check_listing_source() FROM anon, authenticated;

COMMIT;
