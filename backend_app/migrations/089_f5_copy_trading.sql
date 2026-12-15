-- ═══════════════════════════════════════════════════════════════════════════════
-- 089 — F5: copy trading from marketplace strategies
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- WHY
--   A follower's own bot copies a seller's real (testnet/live) fills, sized and risk-checked
--   as the follower's own orders (backend/copy_trading.py). Behind COPY_TRADING_ENABLED.
--
--   copy_listing_settings   the seller's opt-in per listing and their profit-share rate.
--   copy_follows            one follower copying one listing on one symbol, with their own
--                           multiplier and pricing model (subscription | profit_share).
--   copy_signal_log         every copy signal and what became of it, for the follower.
--   copy_profit_statements  profit-share accruals above a high-water mark.
--
-- BILLING TEST MODE
--   chk_cps_test_mode refuses any statement that is not test_mode. Nothing can be billed
--   until a later migration lifts it (after legal and tax sign-off).
--
-- ACCESS
--   service_role writes everything. A follower may read their own follows, signal log and
--   statements; a seller may read statements of their own listings. Settings are read
--   through the API only.
--
-- Additive only: four new tables, their indexes and policies.
-- ═══════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.copy_listing_settings (
    library_id        UUID PRIMARY KEY,
    seller_id         UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    copy_enabled      BOOLEAN NOT NULL DEFAULT false,
    allow_subscription BOOLEAN NOT NULL DEFAULT true,
    profit_share_pct  NUMERIC(5,2),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_cls_profit_share CHECK (profit_share_pct IS NULL OR (profit_share_pct > 0 AND profit_share_pct <= 50))
);

CREATE TABLE IF NOT EXISTS public.copy_follows (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    follower_id          UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    leader_user_id       UUID NOT NULL,
    library_id           UUID NOT NULL,
    leader_strategy_id   UUID NOT NULL,
    follower_strategy_id UUID NOT NULL,
    symbol               TEXT NOT NULL,
    pricing_model        TEXT NOT NULL,
    profit_share_pct     NUMERIC(5,2),
    multiplier           NUMERIC(6,3) NOT NULL DEFAULT 1,
    status               TEXT NOT NULL DEFAULT 'active',
    high_water_mark      NUMERIC(20,8) NOT NULL DEFAULT 0,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    stopped_at           TIMESTAMPTZ,

    CONSTRAINT chk_cf_pricing CHECK (pricing_model IN ('subscription', 'profit_share')),
    CONSTRAINT chk_cf_share CHECK (
        (pricing_model = 'profit_share' AND profit_share_pct > 0 AND profit_share_pct <= 50)
        OR (pricing_model = 'subscription' AND profit_share_pct IS NULL)
    ),
    CONSTRAINT chk_cf_multiplier CHECK (multiplier > 0 AND multiplier <= 5),
    CONSTRAINT chk_cf_status CHECK (status IN ('active', 'paused', 'stopped')),
    CONSTRAINT chk_cf_not_self CHECK (follower_id <> leader_user_id)
);

-- One live follow per copy strategy, and per follower/listing/symbol.
CREATE UNIQUE INDEX IF NOT EXISTS uq_cf_follower_strategy
    ON public.copy_follows (follower_strategy_id) WHERE status <> 'stopped';
CREATE UNIQUE INDEX IF NOT EXISTS uq_cf_follower_listing_symbol
    ON public.copy_follows (follower_id, library_id, symbol) WHERE status <> 'stopped';
CREATE INDEX IF NOT EXISTS idx_cf_leader_strategy_active
    ON public.copy_follows (leader_strategy_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_cf_library ON public.copy_follows (library_id);

CREATE TABLE IF NOT EXISTS public.copy_signal_log (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    follow_id   UUID NOT NULL REFERENCES public.copy_follows(id) ON DELETE CASCADE,
    follower_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    signal_id   TEXT,
    decision    TEXT NOT NULL,
    fraction    NUMERIC(12,8),
    outcome     TEXT NOT NULL,
    reason      TEXT,
    queued_for  INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_csl_decision CHECK (decision IN ('BUY', 'SELL')),
    CONSTRAINT chk_csl_outcome CHECK (outcome IN ('queued', 'skipped'))
);

CREATE INDEX IF NOT EXISTS idx_csl_follow_created
    ON public.copy_signal_log (follow_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_csl_follower ON public.copy_signal_log (follower_id);

CREATE TABLE IF NOT EXISTS public.copy_profit_statements (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    follow_id         UUID NOT NULL REFERENCES public.copy_follows(id) ON DELETE CASCADE,
    follower_id       UUID NOT NULL,
    seller_id         UUID NOT NULL,
    period_start      DATE NOT NULL,
    period_end        DATE NOT NULL,
    realised_pnl      NUMERIC(20,8) NOT NULL,
    hwm_before        NUMERIC(20,8) NOT NULL,
    hwm_after         NUMERIC(20,8) NOT NULL,
    chargeable_profit NUMERIC(20,8) NOT NULL,
    share_pct         NUMERIC(5,2) NOT NULL,
    fee_amount        NUMERIC(20,2) NOT NULL,
    currency          TEXT NOT NULL DEFAULT 'USDT',
    test_mode         BOOLEAN NOT NULL DEFAULT true,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT uq_cps_follow_period UNIQUE (follow_id, period_start),
    CONSTRAINT chk_cps_period CHECK (period_end >= period_start),
    CONSTRAINT chk_cps_fee CHECK (fee_amount >= 0 AND chargeable_profit >= 0),
    CONSTRAINT chk_cps_test_mode CHECK (test_mode)
);

CREATE INDEX IF NOT EXISTS idx_cps_follower ON public.copy_profit_statements (follower_id);
CREATE INDEX IF NOT EXISTS idx_cps_seller ON public.copy_profit_statements (seller_id);

ALTER TABLE public.copy_listing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.copy_follows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.copy_signal_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.copy_profit_statements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.copy_listing_settings FROM anon, authenticated;
REVOKE ALL ON public.copy_follows FROM anon, authenticated;
REVOKE ALL ON public.copy_signal_log FROM anon, authenticated;
REVOKE ALL ON public.copy_profit_statements FROM anon, authenticated;

DO $$
DECLARE
    t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['copy_listing_settings', 'copy_follows', 'copy_signal_log', 'copy_profit_statements'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                       AND tablename = t AND policyname = t || '_service_all') THEN
            EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)',
                           t || '_service_all', t);
        END IF;
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'copy_follows' AND policyname = 'copy_follows_follower_select') THEN
        CREATE POLICY copy_follows_follower_select ON public.copy_follows
            FOR SELECT TO authenticated USING (follower_id = (select auth.uid()));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'copy_signal_log' AND policyname = 'copy_signal_log_follower_select') THEN
        CREATE POLICY copy_signal_log_follower_select ON public.copy_signal_log
            FOR SELECT TO authenticated USING (follower_id = (select auth.uid()));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'copy_profit_statements' AND policyname = 'copy_profit_statements_party_select') THEN
        CREATE POLICY copy_profit_statements_party_select ON public.copy_profit_statements
            FOR SELECT TO authenticated
            USING (follower_id = (select auth.uid()) OR seller_id = (select auth.uid()));
    END IF;
END $$;

GRANT SELECT ON public.copy_follows TO authenticated;
GRANT SELECT ON public.copy_signal_log TO authenticated;
GRANT SELECT ON public.copy_profit_statements TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.copy_listing_settings TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.copy_follows TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.copy_signal_log TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.copy_profit_statements TO service_role;

COMMIT;
