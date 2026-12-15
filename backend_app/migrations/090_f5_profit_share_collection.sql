-- ═══════════════════════════════════════════════════════════════════════════════
-- 090: profit-share collection for copy trading.
--
-- 089 kept every copy_profit_statements row in test mode (chk_cps_test_mode). This lifts
-- that and adds what a real charge needs: a status, the INR amount in paise, the USDT/INR
-- rate used, and the Razorpay order and payment it was settled with.
--
-- The API still writes test-mode rows until COPY_PROFIT_SHARE_BILLING_ENABLED is switched
-- on with a COPY_PROFIT_SHARE_USDT_INR rate. Existing rows stay test_mode/status 'test'.
--
-- Coherence (enforced here, not only in code):
--   test_mode            <=> status = 'test'
--   due/pending/paid      => amount_minor >= 100 and charge_currency = 'INR'
--   paid                  => provider_payment_id and paid_at set
--
-- Additive: one dropped CHECK, seven nullable/defaulted columns, new CHECKs, one index.
-- ═══════════════════════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE public.copy_profit_statements
    DROP CONSTRAINT IF EXISTS chk_cps_test_mode;

ALTER TABLE public.copy_profit_statements
    ADD COLUMN IF NOT EXISTS status              TEXT NOT NULL DEFAULT 'test',
    ADD COLUMN IF NOT EXISTS amount_minor        BIGINT,
    ADD COLUMN IF NOT EXISTS charge_currency     TEXT,
    ADD COLUMN IF NOT EXISTS fx_rate             NUMERIC(20,8),
    ADD COLUMN IF NOT EXISTS provider_order_id   TEXT,
    ADD COLUMN IF NOT EXISTS provider_payment_id TEXT,
    ADD COLUMN IF NOT EXISTS paid_at             TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cps_status') THEN
        ALTER TABLE public.copy_profit_statements ADD CONSTRAINT chk_cps_status
            CHECK (status IN ('test', 'due', 'pending_payment', 'paid', 'waived'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cps_test_status') THEN
        ALTER TABLE public.copy_profit_statements ADD CONSTRAINT chk_cps_test_status
            CHECK (test_mode = (status = 'test'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cps_charge') THEN
        ALTER TABLE public.copy_profit_statements ADD CONSTRAINT chk_cps_charge
            CHECK (status NOT IN ('due', 'pending_payment', 'paid')
                   OR (amount_minor >= 100 AND charge_currency = 'INR'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cps_paid') THEN
        ALTER TABLE public.copy_profit_statements ADD CONSTRAINT chk_cps_paid
            CHECK (status <> 'paid' OR (provider_payment_id IS NOT NULL AND paid_at IS NOT NULL));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_cps_provider_order') THEN
        ALTER TABLE public.copy_profit_statements ADD CONSTRAINT uq_cps_provider_order
            UNIQUE (provider_order_id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_cps_unpaid
    ON public.copy_profit_statements (follow_id, created_at)
    WHERE status IN ('due', 'pending_payment');

COMMIT;
