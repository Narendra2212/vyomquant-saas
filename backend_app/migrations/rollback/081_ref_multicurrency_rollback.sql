-- backend_app/migrations/rollback/081_ref_multicurrency_rollback.sql
--
-- Reverses 081_ref_multicurrency_ledger.sql. REFUSES if any non-USD money exists or any
-- user holds more than one wallet: going back to a USD-only, one-wallet-per-user ledger
-- would have to discard or relabel those amounts, and this file does neither.
--
-- The functions are restored to the bodies production carried on 2026-11-21 before 081
-- (read from pg_proc), so this is a return to that exact behaviour -- including its
-- known gaps (non-USD obligations unresolved, nothing crediting approved balances).

BEGIN;

DO $guard$
DECLARE
    n int;
BEGIN
    SELECT (SELECT count(*) FROM public.referral_commissions WHERE currency <> 'USD')
         + (SELECT count(*) FROM public.referral_wallets
             WHERE currency <> 'USD' AND (approved_balance <> 0 OR paid_balance <> 0
                   OR lifetime_earnings <> 0 OR pending_balance <> 0))
         + (SELECT count(*) FROM public.referral_payouts WHERE currency <> 'USD')
      INTO n;
    IF n > 0 THEN
        RAISE EXCEPTION '081 rollback refused: % non-USD ledger row(s) hold money. Settle '
                        'them first; this file will not discard or relabel them.', n;
    END IF;
    DELETE FROM public.referral_wallets WHERE currency <> 'USD';
    SELECT count(*) INTO n FROM (
        SELECT user_id FROM public.referral_wallets GROUP BY user_id HAVING count(*) > 1) d;
    IF n > 0 THEN
        RAISE EXCEPTION '081 rollback refused: % user(s) hold more than one wallet.', n;
    END IF;
END
$guard$;

-- Triggers and helper functions 081 added.
DROP TRIGGER IF EXISTS trg_referral_commissions_currency_immutable ON public.referral_commissions;
DROP TRIGGER IF EXISTS trg_referral_wallets_currency_immutable ON public.referral_wallets;
DROP TRIGGER IF EXISTS trg_referral_payouts_currency_immutable ON public.referral_payouts;
DROP TRIGGER IF EXISTS trg_referral_commissions_fill_amounts ON public.referral_commissions;
DROP TRIGGER IF EXISTS trg_referral_payouts_fill_amounts ON public.referral_payouts;
DROP TRIGGER IF EXISTS trg_referral_wallets_mirror_usd ON public.referral_wallets;
DROP FUNCTION IF EXISTS public.referral_ledger_currency_is_immutable();
DROP FUNCTION IF EXISTS public.referral_ledger_fill_neutral_amounts();
DROP FUNCTION IF EXISTS public.referral_wallets_mirror_usd();
DROP FUNCTION IF EXISTS public.create_referral_payout_request_ccy(uuid, numeric, text, text, jsonb);

-- Carry the neutral figures back into the USD columns before dropping them.
UPDATE public.referral_wallets
   SET pending_balance_usd = pending_balance, approved_balance_usd = approved_balance,
       paid_balance_usd = paid_balance, lifetime_earnings_usd = lifetime_earnings;
UPDATE public.referral_commissions
   SET payment_amount_usd = coalesce(payment_amount_usd, payment_amount),
       commission_amount_usd = coalesce(commission_amount_usd, commission_amount);
UPDATE public.referral_payouts SET amount_usd = coalesce(amount_usd, amount);

-- Wallet key back to one per user (the guard proved that is safe).
ALTER TABLE public.referral_wallets DROP CONSTRAINT IF EXISTS uq_referral_wallets_user_currency;
ALTER TABLE public.referral_wallets ADD CONSTRAINT uq_referral_wallets_user UNIQUE (user_id);

-- Every function's wallet upsert back to the old conflict target.
DO $rekey$
DECLARE
    f record; def text; new text;
BEGIN
    FOR f IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.prokind = 'f'
                AND pg_get_functiondef(p.oid) ~* 'referral_wallets'
    LOOP
        def := pg_get_functiondef(f.oid);
        new := regexp_replace(def,
            '(INSERT\s+INTO\s+(public\.)?referral_wallets[^;]*?ON\s+CONFLICT\s*\(\s*user_id)\s*,\s*currency\s*\)',
            '\1)', 'gi');
        IF new IS DISTINCT FROM def THEN EXECUTE new; END IF;
    END LOOP;
END
$rekey$;

-- Functions back to the pre-081 production bodies.
CREATE OR REPLACE FUNCTION public.record_referral_obligation(
    p_provider text, p_provider_payment_id text, p_referred_id uuid, p_payment_amount numeric,
    p_currency text, p_subscription_tier text, p_reason_code text, p_detail jsonb DEFAULT '{}'::jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    v_relationship RECORD; v_obligation_id UUID; v_currency TEXT; v_rate NUMERIC;
    v_commission NUMERIC; v_status TEXT; c_ledger_ccy TEXT := 'USD'; c_rate NUMERIC := 0.20;
BEGIN
    IF p_provider IS NULL OR btrim(p_provider) = ''
       OR p_provider_payment_id IS NULL OR btrim(p_provider_payment_id) = '' THEN RETURN NULL; END IF;
    IF p_payment_amount IS NULL OR p_payment_amount <= 0 THEN RETURN NULL; END IF;
    v_currency := upper(btrim(coalesce(p_currency, '')));
    IF v_currency !~ '^[A-Z]{3}$' THEN RETURN NULL; END IF;
    IF p_reason_code IS NULL OR btrim(p_reason_code) = '' THEN RETURN NULL; END IF;
    SELECT * INTO v_relationship FROM public.referral_relationships WHERE referred_id = p_referred_id LIMIT 1;
    IF NOT FOUND THEN v_status := 'refused'; v_rate := NULL; v_commission := NULL;
    ELSIF v_relationship.referrer_id = p_referred_id THEN v_status := 'refused'; v_rate := NULL; v_commission := NULL;
    ELSIF v_currency = c_ledger_ccy THEN v_rate := c_rate; v_commission := round(p_payment_amount * c_rate, 2); v_status := 'payable';
    ELSE v_rate := NULL; v_commission := NULL; v_status := 'unresolved';
    END IF;
    INSERT INTO public.referral_obligations (provider, provider_payment_id, referred_id, referrer_id,
        payment_amount, currency, commission_rate, commission_amount, subscription_tier, status, reason_code, detail)
    VALUES (btrim(p_provider), btrim(p_provider_payment_id), p_referred_id,
        CASE WHEN v_status = 'refused' THEN NULL ELSE v_relationship.referrer_id END,
        p_payment_amount, v_currency, v_rate, v_commission, p_subscription_tier, v_status,
        btrim(p_reason_code), coalesce(p_detail, '{}'::jsonb))
    ON CONFLICT (provider, provider_payment_id) DO NOTHING
    RETURNING obligation_id INTO v_obligation_id;
    RETURN v_obligation_id;
END
$fn$;

CREATE OR REPLACE FUNCTION public.reverse_referral_obligation(p_provider text, p_provider_payment_id text, p_reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE v_updated INT;
BEGIN
    IF p_provider IS NULL OR p_provider_payment_id IS NULL THEN RETURN FALSE; END IF;
    UPDATE public.referral_obligations SET status = 'reversed', reversed_at = now(), updated_at = now(),
           detail = detail || jsonb_build_object('reversal_reason', coalesce(p_reason, 'unspecified'),
                                                 'reversed_from_status', status)
     WHERE provider = btrim(p_provider) AND provider_payment_id = btrim(p_provider_payment_id)
       AND status IN ('unresolved', 'payable');
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated > 0;
END
$fn$;

DROP FUNCTION IF EXISTS public.reverse_referral_commission(character varying, text);
CREATE FUNCTION public.reverse_referral_commission(p_payment_id character varying, p_reversal_reason text DEFAULT 'Refund processed'::text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $fn$
DECLARE v_commission RECORD;
BEGIN
    SELECT * INTO v_commission FROM public.referral_commissions
     WHERE payment_id = p_payment_id AND status IN ('pending', 'approved');
    IF v_commission.id IS NULL THEN RETURN FALSE; END IF;
    UPDATE public.referral_commissions SET status = 'reversed', reversal_reason = p_reversal_reason,
           reversed_at = NOW(), updated_at = NOW() WHERE id = v_commission.id;
    UPDATE public.referral_wallets
       SET balance_usd = GREATEST(0, balance_usd - v_commission.commission_amount_usd),
           total_earned_usd = GREATEST(0, total_earned_usd - v_commission.commission_amount_usd),
           updated_at = NOW()
     WHERE user_id = v_commission.referrer_id;
    RETURN TRUE;
END
$fn$;
REVOKE ALL ON FUNCTION public.reverse_referral_commission(character varying, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_referral_commission(character varying, text) TO service_role;

CREATE OR REPLACE FUNCTION public.create_referral_payout_request__impl(
    p_user_id uuid, p_amount_usd numeric, p_payout_method text, p_payout_details jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE v_wallet public.referral_wallets; v_payout public.referral_payouts;
BEGIN
    IF p_user_id IS NULL THEN RAISE EXCEPTION 'create_referral_payout_request: user_id is required' USING ERRCODE = 'RF003'; END IF;
    IF p_amount_usd IS NULL OR p_amount_usd <= 0 THEN
        RAISE EXCEPTION 'create_referral_payout_request: amount_usd must be positive, got %', p_amount_usd USING ERRCODE = 'RF003';
    END IF;
    IF p_payout_method IS NULL OR btrim(p_payout_method) = '' THEN
        RAISE EXCEPTION 'create_referral_payout_request: payout_method is required' USING ERRCODE = 'RF003';
    END IF;
    SELECT * INTO v_wallet FROM public.referral_wallets WHERE user_id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'create_referral_payout_request: no referral wallet for user %', p_user_id USING ERRCODE = 'RF002';
    END IF;
    IF v_wallet.approved_balance_usd < p_amount_usd THEN
        RAISE EXCEPTION 'create_referral_payout_request: insufficient approved balance (available %, requested %)',
            v_wallet.approved_balance_usd, p_amount_usd USING ERRCODE = 'RF001';
    END IF;
    UPDATE public.referral_wallets SET approved_balance_usd = approved_balance_usd - p_amount_usd, updated_at = now()
     WHERE user_id = p_user_id;
    INSERT INTO public.referral_payouts (user_id, amount_usd, status, payout_method, payout_details)
    VALUES (p_user_id, p_amount_usd, 'pending', p_payout_method, coalesce(p_payout_details, '{}'::jsonb))
    RETURNING * INTO v_payout;
    RETURN to_jsonb(v_payout);
END
$fn$;

CREATE OR REPLACE FUNCTION public.settle_referral_payout(
    p_payout_id uuid, p_status text, p_reference text DEFAULT NULL::text, p_reason text DEFAULT NULL::text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE v_payout public.referral_payouts; v_details jsonb; v_updated int;
BEGIN
    IF p_status NOT IN ('completed', 'rejected') THEN
        RAISE EXCEPTION 'settle_referral_payout: status must be completed or rejected, got %', p_status USING ERRCODE = 'RF003';
    END IF;
    SELECT * INTO v_payout FROM public.referral_payouts WHERE id = p_payout_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'settle_referral_payout: no payout %', p_payout_id USING ERRCODE = 'RF002'; END IF;
    IF v_payout.status NOT IN ('pending', 'processing') THEN
        RAISE EXCEPTION 'settle_referral_payout: payout % is already % and cannot be settled again',
            p_payout_id, v_payout.status USING ERRCODE = 'RF004';
    END IF;
    IF p_status = 'completed' THEN
        IF p_reference IS NULL OR btrim(p_reference) = '' THEN
            RAISE EXCEPTION 'settle_referral_payout: a reference is required to mark a payout completed' USING ERRCODE = 'RF003';
        END IF;
        v_details := coalesce(v_payout.payout_details, '{}'::jsonb) || jsonb_build_object('settlement_reference', p_reference);
        UPDATE public.referral_payouts SET status = 'completed', processed_at = now(), payout_details = v_details,
               updated_at = now() WHERE id = p_payout_id RETURNING * INTO v_payout;
    ELSE
        v_details := coalesce(v_payout.payout_details, '{}'::jsonb)
                     || jsonb_build_object('rejection_reason', coalesce(p_reason, 'Not specified'));
        UPDATE public.referral_payouts SET status = 'rejected', processed_at = now(), payout_details = v_details,
               updated_at = now() WHERE id = p_payout_id RETURNING * INTO v_payout;
        UPDATE public.referral_wallets SET approved_balance_usd = approved_balance_usd + v_payout.amount_usd,
               updated_at = now() WHERE user_id = v_payout.user_id;
        GET DIAGNOSTICS v_updated = ROW_COUNT;
        IF v_updated = 0 THEN
            RAISE EXCEPTION 'settle_referral_payout: no referral_wallets row for user % to re-credit % for rejected payout %',
                v_payout.user_id, v_payout.amount_usd, p_payout_id USING ERRCODE = 'RF002';
        END IF;
    END IF;
    RETURN to_jsonb(v_payout);
END
$fn$;

DROP FUNCTION IF EXISTS public.create_referral_payout_request_ccy__impl(uuid, numeric, text, text, jsonb);
DROP FUNCTION IF EXISTS public.referral_reverse_commission_for_payment(text, text);
DROP FUNCTION IF EXISTS public.referral_credit_wallet(uuid, text, numeric);

-- Constraints and columns.
ALTER TABLE public.referral_commissions DROP CONSTRAINT IF EXISTS chk_referral_commissions_currency_iso;
ALTER TABLE public.referral_wallets     DROP CONSTRAINT IF EXISTS chk_referral_wallets_currency_iso;
ALTER TABLE public.referral_payouts     DROP CONSTRAINT IF EXISTS chk_referral_payouts_currency_iso;
ALTER TABLE public.referral_wallets     DROP CONSTRAINT IF EXISTS chk_referral_wallets_balances_non_negative;
ALTER TABLE public.referral_payouts     DROP CONSTRAINT IF EXISTS chk_referral_payouts_amount_positive;
ALTER TABLE public.referral_commissions ADD CONSTRAINT chk_referral_commissions_currency_usd CHECK (currency = 'USD');
ALTER TABLE public.referral_wallets     ADD CONSTRAINT chk_referral_wallets_currency_usd CHECK (currency = 'USD');
ALTER TABLE public.referral_payouts     ADD CONSTRAINT chk_referral_payouts_currency_usd CHECK (currency = 'USD');
DROP INDEX IF EXISTS public.uq_referral_commissions_obligation;
ALTER TABLE public.referral_commissions
    ALTER COLUMN payment_amount_usd SET NOT NULL, ALTER COLUMN commission_amount_usd SET NOT NULL,
    DROP COLUMN IF EXISTS payment_amount, DROP COLUMN IF EXISTS commission_amount,
    DROP COLUMN IF EXISTS obligation_id;
ALTER TABLE public.referral_wallets
    DROP COLUMN IF EXISTS pending_balance, DROP COLUMN IF EXISTS approved_balance,
    DROP COLUMN IF EXISTS paid_balance, DROP COLUMN IF EXISTS lifetime_earnings;
ALTER TABLE public.referral_payouts
    ALTER COLUMN amount_usd SET NOT NULL, DROP COLUMN IF EXISTS amount;

-- process_referral_commission is left as 081 defined it would now reference dropped
-- columns; remove it. Nothing in the application calls it.
DROP FUNCTION IF EXISTS public.process_referral_commission(uuid, character varying, character varying, numeric);

COMMIT;
