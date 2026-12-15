-- Rollback for 091_f5_profit_share_payouts.sql.
-- Restores 059's create_creator_payout / settle_creator_payout by re-applying
-- 059_mkt06_creator_payout_atomic.sql (idempotent) AFTER this file, then drops the
-- statement claims. Refuses while a pending payout holds statement claims: settle or
-- reject those payouts first, or the seller's share would be paid twice.
BEGIN;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.copy_profit_payout_claims pc
                 JOIN public.marketplace_creator_payouts p ON p.id = pc.payout_id
                WHERE p.status = 'pending') THEN
        RAISE EXCEPTION 'refusing: a pending creator payout includes copy-trading profit share';
    END IF;
END $$;
DROP TABLE IF EXISTS public.copy_profit_payout_claims;
ALTER TABLE public.copy_profit_statements
    DROP CONSTRAINT IF EXISTS chk_cps_paid_split,
    DROP CONSTRAINT IF EXISTS chk_cps_split,
    DROP COLUMN IF EXISTS platform_fee_minor,
    DROP COLUMN IF EXISTS seller_share_minor;
COMMIT;
-- Then: psql -f backend_app/migrations/059_mkt06_creator_payout_atomic.sql
