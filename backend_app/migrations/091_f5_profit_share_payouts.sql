-- ═══════════════════════════════════════════════════════════════════════════════
-- 091: pay collected copy-trading profit share out to sellers.
--
-- 090 lets a follower pay a profit-share statement. This puts the SELLER'S share of
-- every paid statement into the same weekly creator payout that marketplace sales
-- use (059's create_creator_payout), so it is sent by the same RazorpayX dispatcher
-- (085), with the same hold period, minimum, approval threshold, beneficiary checks
-- and rejection semantics. No second payout rail.
--
--   1. copy_profit_statements gains seller_share_minor / platform_fee_minor, set when
--      a statement is marked paid: the marketplace's 90/10 split (seller share =
--      floor(amount * 90 / 100), the rounding remainder to the platform). A paid
--      statement must carry both, and they must add up to amount_minor.
--   2. copy_profit_payout_claims: which payout a paid statement was paid out in.
--      UNIQUE (statement_id): at most one payout at a time. The same boundary 059's
--      marketplace_creator_payout_claims draws for marketplace settlements.
--   3. create_creator_payout (059) now also sums the seller's paid, unclaimed
--      statements into that currency's payout and claims them in the same
--      transaction. Marketplace behaviour is unchanged.
--   4. settle_creator_payout (059) now also frees the statement claims on
--      rejection, so a failed payout is paid again by the next sweep.
--
-- Whether money actually moves is still decided by 085: payout_settings.auto_enabled
-- AND the RAZORPAYX_* environment. Until then payouts are created weekly and settled
-- by an operator, exactly like marketplace earnings.
-- ═══════════════════════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE public.copy_profit_statements
    ADD COLUMN IF NOT EXISTS seller_share_minor BIGINT,
    ADD COLUMN IF NOT EXISTS platform_fee_minor BIGINT;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cps_split') THEN
        ALTER TABLE public.copy_profit_statements ADD CONSTRAINT chk_cps_split
            CHECK (
                (seller_share_minor IS NULL AND platform_fee_minor IS NULL)
                OR (seller_share_minor >= 0 AND platform_fee_minor >= 0
                    AND seller_share_minor + platform_fee_minor = amount_minor)
            );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cps_paid_split') THEN
        ALTER TABLE public.copy_profit_statements ADD CONSTRAINT chk_cps_paid_split
            CHECK (status <> 'paid' OR seller_share_minor IS NOT NULL);
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.copy_profit_payout_claims (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payout_id     UUID NOT NULL REFERENCES public.marketplace_creator_payouts(id) ON DELETE CASCADE,
    statement_id  UUID NOT NULL REFERENCES public.copy_profit_statements(id) ON DELETE RESTRICT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT uq_copy_profit_payout_claim_statement UNIQUE (statement_id)
);

CREATE INDEX IF NOT EXISTS idx_copy_profit_payout_claims_payout
    ON public.copy_profit_payout_claims (payout_id);

ALTER TABLE public.copy_profit_payout_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.copy_profit_payout_claims FROM anon, authenticated;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'copy_profit_payout_claims'
                   AND policyname = 'copy_profit_payout_claims_service_all') THEN
        CREATE POLICY copy_profit_payout_claims_service_all ON public.copy_profit_payout_claims
            FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.copy_profit_payout_claims TO service_role;

-- 059's function, with copy-trading statements added as a second source. The sum and
-- the exact ids it is made of are still read in ONE query, under the same per-owner
-- advisory lock.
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

-- 059's function, unchanged except that a rejection also frees the statement claims.
CREATE OR REPLACE FUNCTION public.settle_creator_payout(
    p_payout_id uuid,
    p_status text,
    p_reference text DEFAULT NULL,
    p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
    v_payout public.marketplace_creator_payouts;
BEGIN
    IF p_status NOT IN ('completed', 'rejected') THEN
        RAISE EXCEPTION
            'settle_creator_payout: status must be completed or rejected, got %',
            p_status
            USING ERRCODE = 'PY003';
    END IF;

    SELECT * INTO v_payout
      FROM public.marketplace_creator_payouts
     WHERE id = p_payout_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'settle_creator_payout: no payout %', p_payout_id
            USING ERRCODE = 'PY002';
    END IF;

    IF v_payout.status <> 'pending' THEN
        RAISE EXCEPTION
            'settle_creator_payout: payout % is already % and cannot be settled '
            'again', p_payout_id, v_payout.status
            USING ERRCODE = 'PY004';
    END IF;

    IF p_status = 'completed' THEN
        IF p_reference IS NULL OR btrim(p_reference) = '' THEN
            RAISE EXCEPTION
                'settle_creator_payout: a reference is required to mark a payout '
                'completed'
                USING ERRCODE = 'PY003';
        END IF;

        UPDATE public.marketplace_creator_payouts
           SET status = 'completed', reference = p_reference,
               settled_at = now(), updated_at = now()
         WHERE id = p_payout_id
        RETURNING * INTO v_payout;
    ELSE
        UPDATE public.marketplace_creator_payouts
           SET status = 'rejected',
               reason = coalesce(p_reason, 'Not specified'),
               settled_at = now(), updated_at = now()
         WHERE id = p_payout_id
        RETURNING * INTO v_payout;

        DELETE FROM public.marketplace_creator_payout_claims
         WHERE payout_id = p_payout_id;
        DELETE FROM public.copy_profit_payout_claims
         WHERE payout_id = p_payout_id;
    END IF;

    RETURN to_jsonb(v_payout);
END
$fn$;

COMMIT;
