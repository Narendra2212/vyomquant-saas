-- Rollback for 092_platform_listed_strategies.sql.
-- Re-apply 091_f5_profit_share_payouts.sql AFTER this file to restore its
-- create_creator_payout (idempotent). Refuses while a platform listing exists:
-- unpublish and delete platform listings first.
BEGIN;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.library_strategies WHERE listing_source = 'platform') THEN
        RAISE EXCEPTION 'refusing: platform listings exist';
    END IF;
END $$;
DROP TRIGGER IF EXISTS trg_ls_listing_source ON public.library_strategies;
DROP FUNCTION IF EXISTS public.library_strategies_check_listing_source();
ALTER TABLE public.library_strategies
    DROP CONSTRAINT IF EXISTS chk_ls_listing_source,
    DROP COLUMN IF EXISTS listing_source;
DROP TABLE IF EXISTS public.platform_accounts;
COMMIT;
-- Then: psql -f backend_app/migrations/091_f5_profit_share_payouts.sql
