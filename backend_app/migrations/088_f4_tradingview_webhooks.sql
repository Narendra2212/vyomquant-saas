-- ═══════════════════════════════════════════════════════════════════════════════
-- 088 — F4: TradingView alerts as a strategy's signal source
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- WHY
--   A TradingView alert is delivered to a secret URL, one per strategy. The alert never
--   places an order itself: it is queued for the user's running deployment of that
--   strategy, and the bot turns it into an order through the same checks as any other
--   bot order (backend/tradingview.py).
--
--   tradingview_webhooks  one live URL per strategy. ONLY the SHA-256 of the URL's token
--                         is stored; the token is shown once. Rotating revokes the row
--                         and creates a new one, so the old URL stops working.
--   tradingview_alerts    what arrived and what became of it (queued / duplicate /
--                         rejected, with the reason), so a trader can see why an alert
--                         did or did not trade.
--
-- ACCESS
--   Only service_role reads or writes webhooks: the token hash never reaches a client.
--   The owner may READ their own alert log through RLS.
--
-- Additive only: two new tables, their indexes and policies.
-- ═══════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.tradingview_webhooks (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    strategy_id   UUID NOT NULL,
    token_hash    TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_alert_at TIMESTAMPTZ,
    revoked_at    TIMESTAMPTZ,

    CONSTRAINT uq_tvw_token_hash UNIQUE (token_hash),
    CONSTRAINT chk_tvw_token_hash CHECK (token_hash ~ '^[0-9a-f]{64}$')
);

-- One working URL per strategy.
CREATE UNIQUE INDEX IF NOT EXISTS uq_tvw_active_strategy
    ON public.tradingview_webhooks (strategy_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tvw_user ON public.tradingview_webhooks (user_id);

CREATE TABLE IF NOT EXISTS public.tradingview_alerts (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    webhook_id    UUID NOT NULL REFERENCES public.tradingview_webhooks(id) ON DELETE CASCADE,
    user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    strategy_id   UUID NOT NULL,
    deployment_id UUID,
    action        TEXT,
    alert_id      TEXT,
    outcome       TEXT NOT NULL,
    reason        TEXT,
    received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_tva_outcome CHECK (outcome IN ('queued', 'duplicate', 'rejected'))
);

CREATE INDEX IF NOT EXISTS idx_tva_user_received
    ON public.tradingview_alerts (user_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_tva_webhook ON public.tradingview_alerts (webhook_id);

ALTER TABLE public.tradingview_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tradingview_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tradingview_webhooks FROM anon, authenticated;
REVOKE ALL ON public.tradingview_alerts FROM anon, authenticated;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'tradingview_webhooks' AND policyname = 'tradingview_webhooks_service_all') THEN
        CREATE POLICY tradingview_webhooks_service_all ON public.tradingview_webhooks
            FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'tradingview_alerts' AND policyname = 'tradingview_alerts_owner_select') THEN
        CREATE POLICY tradingview_alerts_owner_select ON public.tradingview_alerts
            FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'tradingview_alerts' AND policyname = 'tradingview_alerts_service_all') THEN
        CREATE POLICY tradingview_alerts_service_all ON public.tradingview_alerts
            FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
END $$;

GRANT SELECT ON public.tradingview_alerts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tradingview_webhooks TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tradingview_alerts TO service_role;

COMMIT;
