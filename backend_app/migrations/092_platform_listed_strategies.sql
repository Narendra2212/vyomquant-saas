-- ═══════════════════════════════════════════════════════════════════════════════
-- 092: platform-listed marketplace strategies.
--
-- The Marketplace had no published listings. VyomQuant now publishes its own
-- strategies (backend_app/backend/platform_catalog.py, seeded by
-- scripts/seed_platform_catalog.py), each one backtested on historical exchange
-- data through the production backtest endpoint and labelled "Platform listed".
--
--   1. platform_accounts: the system accounts that publish on the platform's
--      behalf. Service-role only: no browser role can read or write it.
--   2. library_strategies.listing_source: 'creator' (every existing row, and the
--      default) or 'platform'. A 'platform' listing must be authored by a
--      platform account, and a platform account can only author 'platform'
--      listings, enforced by trg_ls_listing_source on insert and update.
--   3. create_creator_payout (091) returns no payout for a platform account. A
--      platform listing's subscription revenue is settled to its platform account
--      like any other sale (the ledger and the 90/10 split are unchanged), and is
--      never paid out: all of it stays with the platform.
--
-- Nothing here admits a listing to the Marketplace. Platform listings go through
-- the same marketplace_submissions state machine, evidence copy and admin
-- transitions as creator listings; the seeder evaluates them with the
-- eligibility gate's every criterion except the live-trading-history one, which
-- a newly built strategy cannot meet, and every listing states that its figures
-- are backtest results.
-- ═══════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.platform_accounts (
    user_id     UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE RESTRICT,
    label       TEXT NOT NULL CHECK (btrim(label) <> ''),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_accounts FROM anon, authenticated;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'platform_accounts'
                   AND policyname = 'platform_accounts_service_all') THEN
        CREATE POLICY platform_accounts_service_all ON public.platform_accounts
            FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.platform_accounts TO service_role;

ALTER TABLE public.library_strategies
    ADD COLUMN IF NOT EXISTS listing_source TEXT NOT NULL DEFAULT 'creator';
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ls_listing_source') THEN
        ALTER TABLE public.library_strategies ADD CONSTRAINT chk_ls_listing_source
            CHECK (listing_source IN ('creator', 'platform'));
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.library_strategies_check_listing_source()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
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

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ls_listing_source'
                   AND tgrelid = 'public.library_strategies'::regclass) THEN
        CREATE TRIGGER trg_ls_listing_source
            BEFORE INSERT OR UPDATE OF listing_source, author_id ON public.library_strategies
            FOR EACH ROW EXECUTE FUNCTION public.library_strategies_check_listing_source();
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.create_creator_payout(
    p_owner_id uuid,
    p_period_start timestamptz,
    p_period_end timestamptz
)
RETURNS SETOF public.marketplace_creator_payouts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
    v_currency text;
    v_total    bigint;
    v_ids      uuid[];
    v_stmt_ids uuid[];
    v_payout   public.marketplace_creator_payouts;
BEGIN
    IF p_owner_id IS NULL THEN
        RAISE EXCEPTION 'create_creator_payout: owner_id is required'
            USING ERRCODE = 'PY001';
    END IF;
    IF p_period_start IS NULL OR p_period_end IS NULL
       OR p_period_end < p_period_start THEN
        RAISE EXCEPTION
            'create_creator_payout: period_start/period_end must be set and '
            'period_end >= period_start'
            USING ERRCODE = 'PY001';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_owner_id::text, 0));
    -- 092: a platform account's earnings are the platform's own revenue. It has no
    -- payout to create, so nothing is claimed and no payout row is written.
    IF EXISTS (SELECT 1 FROM public.platform_accounts pa WHERE pa.user_id = p_owner_id) THEN
        RETURN;
    END IF;

    FOR v_currency, v_total, v_ids, v_stmt_ids IN
        SELECT x.currency,
               sum(x.amount),
               array_agg(x.id) FILTER (WHERE x.kind = 'settlement'),
               array_agg(x.id) FILTER (WHERE x.kind = 'copy_profit')
          FROM (
              SELECT 'settlement'::text AS kind, s.id, s.currency,
                     CASE WHEN s.is_reversal THEN -s.owner_share_minor
                          ELSE s.owner_share_minor END AS amount
                FROM public.marketplace_settlements s
               WHERE s.owner_id = p_owner_id
                 AND NOT EXISTS (
                     SELECT 1 FROM public.marketplace_creator_payout_claims c
                      WHERE c.settlement_id = s.id
                 )
              UNION ALL
              SELECT 'copy_profit'::text, st.id, st.charge_currency, st.seller_share_minor
                FROM public.copy_profit_statements st
               WHERE st.seller_id = p_owner_id
                 AND st.status = 'paid'
                 AND st.seller_share_minor > 0
                 AND NOT EXISTS (
                     SELECT 1 FROM public.copy_profit_payout_claims pc
                      WHERE pc.statement_id = st.id
                 )
          ) x
         GROUP BY x.currency
    LOOP
        CONTINUE WHEN v_total IS NULL OR v_total <= 0;

        INSERT INTO public.marketplace_creator_payouts (
            owner_id, amount_minor, currency, status, period_start, period_end
        ) VALUES (
            p_owner_id, v_total, v_currency, 'pending', p_period_start, p_period_end
        )
        RETURNING * INTO v_payout;

        IF v_ids IS NOT NULL THEN
            INSERT INTO public.marketplace_creator_payout_claims (payout_id, settlement_id)
            SELECT v_payout.id, unnest(v_ids);
        END IF;
        IF v_stmt_ids IS NOT NULL THEN
            INSERT INTO public.copy_profit_payout_claims (payout_id, statement_id)
            SELECT v_payout.id, unnest(v_stmt_ids);
        END IF;

        RETURN NEXT v_payout;
    END LOOP;

    RETURN;
END
$fn$;


COMMIT;
