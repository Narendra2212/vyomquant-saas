-- ═══════════════════════════════════════════════════════════════════════════════
-- 087 — F2: portfolio-level risk limits across all of a user's running bots
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- WHY
--   Every bot judged an order against its OWN position and P&L only, so several bots
--   each inside their limits could together hold far more than the trader meant to
--   risk. backend/portfolio_risk.py adds one check over the whole book (all running
--   deployments in one environment), run by the bot BEFORE the per-strategy checks.
--   This table holds the three limits it enforces. Every column is optional; a user
--   with no row, or a row of NULLs, has no portfolio limit and costs no extra reads.
--
--     max_total_exposure_usd       cost basis of every open bot position + the order
--     max_daily_loss_usd           open loss marked to market + today's realised loss
--     max_asset_concentration_pct  share of the exposure limit one base asset may take
--
-- ACCESS (the RISK-09 pattern, migration 076)
--   The owner may READ their row through RLS. Only service_role writes: the one
--   writer is PUT /api/risk/portfolio-limits, so a client holding the anon key cannot
--   store a limit the API would have refused.
--
-- Additive only: one new table and its policies. Nothing existing changes.
-- ═══════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.portfolio_risk_limits (
    user_id                      UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    max_total_exposure_usd       NUMERIC(20, 2),
    max_daily_loss_usd           NUMERIC(20, 2),
    max_asset_concentration_pct  NUMERIC(5, 2),
    updated_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_prl_exposure CHECK (max_total_exposure_usd IS NULL OR max_total_exposure_usd > 0),
    CONSTRAINT chk_prl_daily_loss CHECK (max_daily_loss_usd IS NULL OR max_daily_loss_usd > 0),
    CONSTRAINT chk_prl_concentration CHECK (
        max_asset_concentration_pct IS NULL
        OR (max_asset_concentration_pct > 0 AND max_asset_concentration_pct <= 100)
    ),
    -- A concentration limit is a share OF the exposure limit, so it needs one.
    CONSTRAINT chk_prl_concentration_needs_exposure CHECK (
        max_asset_concentration_pct IS NULL OR max_total_exposure_usd IS NOT NULL
    )
);

ALTER TABLE public.portfolio_risk_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portfolio_risk_limits FROM anon, authenticated;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'portfolio_risk_limits' AND policyname = 'portfolio_risk_limits_owner_select') THEN
        CREATE POLICY portfolio_risk_limits_owner_select ON public.portfolio_risk_limits
            FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'portfolio_risk_limits' AND policyname = 'portfolio_risk_limits_service_all') THEN
        CREATE POLICY portfolio_risk_limits_service_all ON public.portfolio_risk_limits
            FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
END $$;

GRANT SELECT ON public.portfolio_risk_limits TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.portfolio_risk_limits TO service_role;

-- The portfolio check reads a user's fills for a set of deployments in one
-- environment on every opening order; this keeps that read an index scan.
CREATE INDEX IF NOT EXISTS idx_signals_portfolio_book
    ON public.signals (user_id, deployment_id)
    WHERE filled > 0;

COMMIT;
