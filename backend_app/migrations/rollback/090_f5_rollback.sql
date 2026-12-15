-- Rollback for 090_f5_profit_share_collection.sql.
-- Refuses (the re-added CHECK fails) while any statement is not test mode: settle or
-- archive real statements before rolling back. Drops the collection columns otherwise.
BEGIN;
DROP INDEX IF EXISTS public.idx_cps_unpaid;
ALTER TABLE public.copy_profit_statements
    DROP CONSTRAINT IF EXISTS uq_cps_provider_order,
    DROP CONSTRAINT IF EXISTS chk_cps_paid,
    DROP CONSTRAINT IF EXISTS chk_cps_charge,
    DROP CONSTRAINT IF EXISTS chk_cps_test_status,
    DROP CONSTRAINT IF EXISTS chk_cps_status;
ALTER TABLE public.copy_profit_statements
    DROP COLUMN IF EXISTS paid_at,
    DROP COLUMN IF EXISTS provider_payment_id,
    DROP COLUMN IF EXISTS provider_order_id,
    DROP COLUMN IF EXISTS fx_rate,
    DROP COLUMN IF EXISTS charge_currency,
    DROP COLUMN IF EXISTS amount_minor,
    DROP COLUMN IF EXISTS status;
ALTER TABLE public.copy_profit_statements ADD CONSTRAINT chk_cps_test_mode CHECK (test_mode);
COMMIT;
