-- backend_app/migrations/081_ref_multicurrency_ledger.sql
--
-- REF-CCY-01: the referral ledger earns, holds and pays out in the currency the customer
-- actually paid. No FX, anywhere.
--
-- WHAT WAS MEASURED (production, 2026-11-21)
-- -----------------------------------------
-- * The owner's live ₹499 checkout (pay_U2oyl1u2s7UP1B) wrote a referral_obligations row
--   with commission NULL and reason LEDGER_IS_USD_ONLY. Every payment on this platform is
--   captured by Razorpay, so EVERY referral commission would have been "unresolved"
--   forever: 0 rows in referral_commissions, every wallet at 0.
-- * Nothing in the application calls process_referral_commission any more; both webhooks
--   go through record_referral_obligation. And nothing turned a payable obligation into
--   a wallet balance -- so even a USD commission never reached a wallet.
-- * Payout requests debit approved_balance_usd, which nothing ever credited. Production's
--   own process_referral_commission (an older body than this repository's) credited the
--   retired balance_usd column instead.
-- * No referral_relationships row ever leaves 'pending'.
--
-- THE DECISION (owner, 2026-11-21): commissions are supported in every currency the
-- platform accepts payment in. Because a commission is a fixed share of what was actually
-- paid, it is denominated in that same currency and needs no exchange rate at all:
-- 20% of ₹499 is ₹99.80, 20% of $12 is $2.40. A referrer can therefore hold balances in
-- several currencies; each is withdrawn in its own currency. Nothing is ever summed
-- across currencies.
--
-- WHAT THIS FILE DOES
-- ------------------
-- 1. Neutral, currency-agnostic amount columns on commissions, wallets and payouts
--    (the *_usd columns are kept, no longer written, so a deploy that lags this migration
--    still reads them -- they are all zero in production). Wider precision, numeric(18,2):
--    an INR or JPY amount is ~80-150x the USD figure for the same value.
-- 2. One wallet ROW PER (user, currency) instead of one per user.
-- 3. The three USD-only CHECKs become an ISO-4217-shape CHECK, and a trigger keeps the
--    protection those CHECKs gave: a stored row's currency can never be changed.
-- 4. record_referral_obligation accrues the commission in the payment's currency, writes
--    referral_commissions, credits the (referrer, currency) wallet and activates the
--    relationship -- in one function body, so one transaction.
-- 5. Reversal, payout request and payout settlement all work per currency.
--
-- Commissions are credited as APPROVED (withdrawable) at once: the platform is
-- non-refundable, and every payout is still settled by an operator through
-- settle_referral_payout, which is the human review step.
--
-- Idempotent: every statement can be re-run. Rollback:
-- backend_app/migrations/rollback/081_ref_multicurrency_rollback.sql

BEGIN;

-- ── 0. Preflight ─────────────────────────────────────────────────────────────────────
DO $preflight$
BEGIN
    IF to_regclass('public.referral_commissions') IS NULL
       OR to_regclass('public.referral_wallets') IS NULL
       OR to_regclass('public.referral_payouts') IS NULL
       OR to_regclass('public.referral_obligations') IS NULL THEN
        RAISE EXCEPTION '081 refused: the referral ledger (commissions, wallets, payouts, '
                        'obligations) is not provisioned on this database.';
    END IF;
END
$preflight$;

-- ── 1. Neutral amount columns ────────────────────────────────────────────────────────
ALTER TABLE public.referral_commissions
    ADD COLUMN IF NOT EXISTS payment_amount    numeric(18,2),
    ADD COLUMN IF NOT EXISTS commission_amount numeric(18,2),
    ADD COLUMN IF NOT EXISTS obligation_id     uuid;
UPDATE public.referral_commissions
   SET payment_amount    = coalesce(payment_amount, payment_amount_usd),
       commission_amount = coalesce(commission_amount, commission_amount_usd)
 WHERE payment_amount IS NULL OR commission_amount IS NULL;
ALTER TABLE public.referral_commissions
    ALTER COLUMN payment_amount    SET NOT NULL,
    ALTER COLUMN commission_amount SET NOT NULL,
    ALTER COLUMN payment_amount_usd    DROP NOT NULL,
    ALTER COLUMN commission_amount_usd DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_referral_commissions_obligation
    ON public.referral_commissions (obligation_id) WHERE obligation_id IS NOT NULL;

ALTER TABLE public.referral_wallets
    ADD COLUMN IF NOT EXISTS pending_balance   numeric(18,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS approved_balance  numeric(18,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS paid_balance      numeric(18,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS lifetime_earnings numeric(18,2) NOT NULL DEFAULT 0;
-- Carry any figure the four-state *_usd columns hold (all zero in production). Only rows
-- whose neutral columns are still untouched, so a re-run never double-counts.
UPDATE public.referral_wallets
   SET pending_balance   = coalesce(pending_balance_usd, 0),
       approved_balance  = coalesce(approved_balance_usd, 0),
       paid_balance      = coalesce(paid_balance_usd, 0),
       lifetime_earnings = coalesce(lifetime_earnings_usd, 0)
 WHERE pending_balance = 0 AND approved_balance = 0
   AND paid_balance = 0 AND lifetime_earnings = 0;

ALTER TABLE public.referral_payouts
    ADD COLUMN IF NOT EXISTS amount numeric(18,2);
UPDATE public.referral_payouts SET amount = amount_usd WHERE amount IS NULL;
ALTER TABLE public.referral_payouts
    ALTER COLUMN amount SET NOT NULL,
    ALTER COLUMN amount_usd DROP NOT NULL;

-- ── 2. One wallet per (user, currency) ───────────────────────────────────────────────
ALTER TABLE public.referral_wallets DROP CONSTRAINT IF EXISTS uq_referral_wallets_user;
DO $uq$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'uq_referral_wallets_user_currency') THEN
        ALTER TABLE public.referral_wallets
            ADD CONSTRAINT uq_referral_wallets_user_currency UNIQUE (user_id, currency);
    END IF;
END
$uq$;

-- Every existing function that upserts a wallet keyed on the OLD unique (user_id) --
-- above all the signup trigger's create_referral_code_for_user__impl -- would now fail
-- with "no unique constraint matching the ON CONFLICT specification", and with it EVERY
-- NEW SIGNUP. The bodies differ between environments, so the conflict target is
-- rewritten in place rather than the functions being redefined from a copy.
DO $rekey$
DECLARE
    f   record;
    def text;
    new text;
BEGIN
    FOR f IN
        SELECT p.oid
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.prokind = 'f'
           AND pg_get_functiondef(p.oid) ~* 'referral_wallets'
    LOOP
        def := pg_get_functiondef(f.oid);
        new := regexp_replace(
            def,
            '(INSERT\s+INTO\s+(public\.)?referral_wallets[^;]*?ON\s+CONFLICT\s*\(\s*user_id)\s*\)',
            '\1, currency)', 'gi');
        IF new IS DISTINCT FROM def THEN
            EXECUTE new;
            RAISE NOTICE '081: wallet upsert re-keyed to (user_id, currency) in %',
                f.oid::regprocedure;
        END IF;
    END LOOP;
END
$rekey$;

-- ── 3. Currency shape, non-negative balances, and currency immutability ─────────────
ALTER TABLE public.referral_commissions DROP CONSTRAINT IF EXISTS chk_referral_commissions_currency_usd;
ALTER TABLE public.referral_wallets     DROP CONSTRAINT IF EXISTS chk_referral_wallets_currency_usd;
ALTER TABLE public.referral_payouts     DROP CONSTRAINT IF EXISTS chk_referral_payouts_currency_usd;
DO $chk$
DECLARE
    tbl text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['referral_commissions', 'referral_wallets', 'referral_payouts']
    LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_constraint
                        WHERE conname = 'chk_' || tbl || '_currency_iso') THEN
            EXECUTE format(
                'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (currency ~ ''^[A-Z]{3}$'')',
                tbl, 'chk_' || tbl || '_currency_iso');
        END IF;
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'chk_referral_wallets_balances_non_negative') THEN
        ALTER TABLE public.referral_wallets
            ADD CONSTRAINT chk_referral_wallets_balances_non_negative CHECK (
                pending_balance >= 0 AND approved_balance >= 0
                AND paid_balance >= 0 AND lifetime_earnings >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'chk_referral_payouts_amount_positive') THEN
        ALTER TABLE public.referral_payouts
            ADD CONSTRAINT chk_referral_payouts_amount_positive CHECK (amount > 0);
    END IF;
END
$chk$;

-- The USD-only CHECKs also stopped a stored amount being RELABELLED (an UPDATE that sets
-- currency = 'INR' on a USD row). The shape CHECK no longer does, so this trigger does.
CREATE OR REPLACE FUNCTION public.referral_ledger_currency_is_immutable()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
    IF NEW.currency IS DISTINCT FROM OLD.currency THEN
        RAISE EXCEPTION
            '%: a stored amount''s currency cannot be changed (% -> %). Record a new row '
            'in the other currency instead.', TG_TABLE_NAME, OLD.currency, NEW.currency
            USING ERRCODE = 'RF005';
    END IF;
    RETURN NEW;
END
$fn$;
DO $trg$
DECLARE
    tbl text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['referral_commissions', 'referral_wallets', 'referral_payouts']
    LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_currency_immutable ON public.%I', tbl, tbl);
        EXECUTE format(
            'CREATE TRIGGER trg_%s_currency_immutable BEFORE UPDATE OF currency ON public.%I '
            'FOR EACH ROW EXECUTE FUNCTION public.referral_ledger_currency_is_immutable()',
            tbl, tbl);
    END LOOP;
END
$trg$;

-- Writers that predate 081 (a backend deploy that lags this migration, or any direct
-- INSERT naming only the *_usd columns) still produce a complete row: the neutral amount
-- is filled from the USD figure when the caller leaves it out.
CREATE OR REPLACE FUNCTION public.referral_ledger_fill_neutral_amounts()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
    IF TG_TABLE_NAME = 'referral_commissions' THEN
        NEW.payment_amount    := coalesce(NEW.payment_amount, NEW.payment_amount_usd);
        NEW.commission_amount := coalesce(NEW.commission_amount, NEW.commission_amount_usd);
    ELSIF TG_TABLE_NAME = 'referral_payouts' THEN
        NEW.amount := coalesce(NEW.amount, NEW.amount_usd);
    END IF;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS trg_referral_commissions_fill_amounts ON public.referral_commissions;
CREATE TRIGGER trg_referral_commissions_fill_amounts BEFORE INSERT ON public.referral_commissions
    FOR EACH ROW EXECUTE FUNCTION public.referral_ledger_fill_neutral_amounts();
DROP TRIGGER IF EXISTS trg_referral_payouts_fill_amounts ON public.referral_payouts;
CREATE TRIGGER trg_referral_payouts_fill_amounts BEFORE INSERT ON public.referral_payouts
    FOR EACH ROW EXECUTE FUNCTION public.referral_ledger_fill_neutral_amounts();
REVOKE ALL ON FUNCTION public.referral_ledger_fill_neutral_amounts() FROM PUBLIC, anon, authenticated;

-- USD wallets keep their *_usd columns equal to the neutral ones, so any reader that has
-- not moved to the neutral columns (a lagging deploy, a report) still sees the right
-- dollar figures. Non-USD wallets leave them at zero: they are not dollars.
CREATE OR REPLACE FUNCTION public.referral_wallets_mirror_usd()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
    IF NEW.currency <> 'USD' THEN
        RETURN NEW;
    END IF;
    -- Whichever side the writer changed wins; the other is brought into line.
    IF TG_OP = 'INSERT' THEN
        IF NEW.pending_balance   = 0 THEN NEW.pending_balance   := coalesce(NEW.pending_balance_usd, 0);   END IF;
        IF NEW.approved_balance  = 0 THEN NEW.approved_balance  := coalesce(NEW.approved_balance_usd, 0);  END IF;
        IF NEW.paid_balance      = 0 THEN NEW.paid_balance      := coalesce(NEW.paid_balance_usd, 0);      END IF;
        IF NEW.lifetime_earnings = 0 THEN NEW.lifetime_earnings := coalesce(NEW.lifetime_earnings_usd, 0); END IF;
    ELSE
        IF NEW.pending_balance IS NOT DISTINCT FROM OLD.pending_balance
           AND NEW.pending_balance_usd IS DISTINCT FROM OLD.pending_balance_usd THEN
            NEW.pending_balance := coalesce(NEW.pending_balance_usd, 0);
        END IF;
        IF NEW.approved_balance IS NOT DISTINCT FROM OLD.approved_balance
           AND NEW.approved_balance_usd IS DISTINCT FROM OLD.approved_balance_usd THEN
            NEW.approved_balance := coalesce(NEW.approved_balance_usd, 0);
        END IF;
        IF NEW.paid_balance IS NOT DISTINCT FROM OLD.paid_balance
           AND NEW.paid_balance_usd IS DISTINCT FROM OLD.paid_balance_usd THEN
            NEW.paid_balance := coalesce(NEW.paid_balance_usd, 0);
        END IF;
        IF NEW.lifetime_earnings IS NOT DISTINCT FROM OLD.lifetime_earnings
           AND NEW.lifetime_earnings_usd IS DISTINCT FROM OLD.lifetime_earnings_usd THEN
            NEW.lifetime_earnings := coalesce(NEW.lifetime_earnings_usd, 0);
        END IF;
    END IF;
    NEW.pending_balance_usd   := NEW.pending_balance;
    NEW.approved_balance_usd  := NEW.approved_balance;
    NEW.paid_balance_usd      := NEW.paid_balance;
    NEW.lifetime_earnings_usd := NEW.lifetime_earnings;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS trg_referral_wallets_mirror_usd ON public.referral_wallets;
CREATE TRIGGER trg_referral_wallets_mirror_usd BEFORE INSERT OR UPDATE ON public.referral_wallets
    FOR EACH ROW EXECUTE FUNCTION public.referral_wallets_mirror_usd();
REVOKE ALL ON FUNCTION public.referral_wallets_mirror_usd() FROM PUBLIC, anon, authenticated;

-- ── 4. Accrual: obligation -> commission -> wallet, in the payment's currency ────────
CREATE OR REPLACE FUNCTION public.referral_credit_wallet(
    p_user_id uuid, p_currency text, p_amount numeric
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
    INSERT INTO public.referral_wallets (user_id, currency, approved_balance, lifetime_earnings)
    VALUES (p_user_id, p_currency, p_amount, p_amount)
    ON CONFLICT (user_id, currency) DO UPDATE
       SET approved_balance  = public.referral_wallets.approved_balance + EXCLUDED.approved_balance,
           lifetime_earnings = public.referral_wallets.lifetime_earnings + EXCLUDED.lifetime_earnings,
           updated_at        = now();
END
$fn$;

CREATE OR REPLACE FUNCTION public.record_referral_obligation(
    p_provider text, p_provider_payment_id text, p_referred_id uuid,
    p_payment_amount numeric, p_currency text, p_subscription_tier text,
    p_reason_code text, p_detail jsonb DEFAULT '{}'::jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    v_relationship  RECORD;
    v_obligation_id UUID;
    v_currency      TEXT;
    v_rate          NUMERIC;
    v_commission    NUMERIC;
    v_status        TEXT;
    v_commission_id UUID;
    c_rate          NUMERIC := 0.20;
BEGIN
    IF p_provider IS NULL OR btrim(p_provider) = ''
       OR p_provider_payment_id IS NULL OR btrim(p_provider_payment_id) = '' THEN
        RETURN NULL;
    END IF;
    IF p_payment_amount IS NULL OR p_payment_amount <= 0 THEN
        RETURN NULL;
    END IF;
    v_currency := upper(btrim(coalesce(p_currency, '')));
    IF v_currency !~ '^[A-Z]{3}$' THEN
        RETURN NULL;
    END IF;
    IF p_reason_code IS NULL OR btrim(p_reason_code) = '' THEN
        RETURN NULL;
    END IF;

    SELECT * INTO v_relationship
      FROM public.referral_relationships
     WHERE referred_id = p_referred_id
     LIMIT 1;

    IF NOT FOUND
       OR v_relationship.referrer_id = p_referred_id
       OR v_relationship.status = 'cancelled' THEN
        v_status := 'refused';
        v_rate := NULL;
        v_commission := NULL;
    ELSE
        -- REF-CCY-01: the commission is a share of what was paid, IN WHAT WAS PAID.
        v_rate := c_rate;
        v_commission := round(p_payment_amount * c_rate, 2);
        v_status := 'payable';
    END IF;

    INSERT INTO public.referral_obligations (
        provider, provider_payment_id, referred_id, referrer_id,
        payment_amount, currency, commission_rate, commission_amount,
        subscription_tier, status, reason_code, detail
    ) VALUES (
        btrim(p_provider), btrim(p_provider_payment_id), p_referred_id,
        CASE WHEN v_status = 'refused' THEN NULL ELSE v_relationship.referrer_id END,
        p_payment_amount, v_currency, v_rate, v_commission,
        p_subscription_tier, v_status, btrim(p_reason_code),
        coalesce(p_detail, '{}'::jsonb)
    )
    ON CONFLICT (provider, provider_payment_id) DO NOTHING
    RETURNING obligation_id INTO v_obligation_id;

    -- A redelivered event: the first delivery already accrued (or refused). Nothing to do.
    IF v_obligation_id IS NULL THEN
        RETURN NULL;
    END IF;

    IF v_status = 'payable' AND v_commission > 0 THEN
        INSERT INTO public.referral_commissions (
            referrer_id, referred_id, referral_relationship_id, payment_id,
            subscription_tier, currency, payment_amount, commission_rate,
            commission_amount, payment_amount_usd, commission_amount_usd,
            status, obligation_id
        ) VALUES (
            v_relationship.referrer_id, p_referred_id, v_relationship.id,
            btrim(p_provider_payment_id), coalesce(p_subscription_tier, 'unknown'),
            v_currency, p_payment_amount, v_rate, v_commission,
            CASE WHEN v_currency = 'USD' THEN p_payment_amount END,
            CASE WHEN v_currency = 'USD' THEN v_commission END,
            'approved', v_obligation_id
        )
        ON CONFLICT (payment_id) WHERE payment_id IS NOT NULL DO NOTHING
        RETURNING id INTO v_commission_id;

        IF v_commission_id IS NOT NULL THEN
            PERFORM public.referral_credit_wallet(
                v_relationship.referrer_id, v_currency, v_commission);
            -- A referral is ACTIVE once the referred user has paid.
            UPDATE public.referral_relationships
               SET status = 'active'
             WHERE id = v_relationship.id AND status = 'pending';
        END IF;
    END IF;

    RETURN v_obligation_id;
END
$fn$;

-- Kept for callers and tests that still use the USD-only entry point. Delegates, so there
-- is ONE accrual path.
DROP FUNCTION IF EXISTS public.process_referral_commission(character varying, uuid, character varying, numeric);
CREATE OR REPLACE FUNCTION public.process_referral_commission(
    p_referred_id uuid, p_payment_id character varying,
    p_subscription_tier character varying, p_payment_amount_usd numeric
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    v_obligation_id uuid;
    v_commission_id uuid;
BEGIN
    v_obligation_id := public.record_referral_obligation(
        'legacy', p_payment_id, p_referred_id, p_payment_amount_usd, 'USD',
        p_subscription_tier, 'LEGACY_USD_RPC', '{}'::jsonb);
    -- NULL on a replay, as before: only a commission created by THIS call is returned.
    IF v_obligation_id IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT id INTO v_commission_id
      FROM public.referral_commissions WHERE obligation_id = v_obligation_id;
    RETURN v_commission_id;
END
$fn$;

-- ── 5. Reversal (refund / chargeback), per currency ──────────────────────────────────
-- One idempotent reversal shared by both refund entry points. A commission already paid
-- out cannot be clawed back from the wallet; the shortfall is recorded on the commission
-- so an operator can settle it.
CREATE OR REPLACE FUNCTION public.referral_reverse_commission_for_payment(
    p_payment_id text, p_reason text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    v_c         public.referral_commissions;
    v_available numeric;
    v_debit     numeric;
BEGIN
    SELECT * INTO v_c FROM public.referral_commissions
     WHERE payment_id = p_payment_id AND status IN ('pending', 'approved')
     FOR UPDATE;
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    SELECT approved_balance INTO v_available FROM public.referral_wallets
     WHERE user_id = v_c.referrer_id AND currency = v_c.currency
     FOR UPDATE;
    v_debit := least(coalesce(v_available, 0), v_c.commission_amount);

    UPDATE public.referral_wallets
       SET approved_balance  = approved_balance - v_debit,
           lifetime_earnings = greatest(0, lifetime_earnings - v_c.commission_amount),
           updated_at        = now()
     WHERE user_id = v_c.referrer_id AND currency = v_c.currency;

    UPDATE public.referral_commissions
       SET status = 'reversed', reversed_at = now(), updated_at = now(),
           reversal_reason = coalesce(p_reason, 'reversed')
               || CASE WHEN v_debit < v_c.commission_amount
                       THEN format(' [shortfall %s %s already withdrawn]',
                                   v_c.commission_amount - v_debit, v_c.currency)
                       ELSE '' END
     WHERE id = v_c.id;
    RETURN TRUE;
END
$fn$;

-- Its return type differs between environments (void in this repository's provisioning,
-- boolean in production), and CREATE OR REPLACE cannot change a return type.
DROP FUNCTION IF EXISTS public.reverse_referral_commission(character varying, text);
CREATE FUNCTION public.reverse_referral_commission(
    p_payment_id character varying, p_reversal_reason text DEFAULT 'Refund processed'::text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
    RETURN public.referral_reverse_commission_for_payment(p_payment_id, p_reversal_reason);
END
$fn$;

CREATE OR REPLACE FUNCTION public.reverse_referral_obligation(
    p_provider text, p_provider_payment_id text, p_reason text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    v_updated INT;
BEGIN
    IF p_provider IS NULL OR p_provider_payment_id IS NULL THEN
        RETURN FALSE;
    END IF;
    UPDATE public.referral_obligations
       SET status = 'reversed', reversed_at = now(), updated_at = now(),
           detail = detail || jsonb_build_object(
               'reversal_reason', coalesce(p_reason, 'unspecified'),
               'reversed_from_status', status)
     WHERE provider = btrim(p_provider)
       AND provider_payment_id = btrim(p_provider_payment_id)
       AND status IN ('unresolved', 'payable');
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    -- Debit the wallet too (no-op if reverse_referral_commission already did).
    PERFORM public.referral_reverse_commission_for_payment(
        btrim(p_provider_payment_id), coalesce(p_reason, 'refund'));
    RETURN v_updated > 0;
END
$fn$;

-- ── 6. Payouts, per currency ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.create_referral_payout_request_ccy__impl(
    p_user_id uuid, p_amount numeric, p_currency text,
    p_payout_method text, p_payout_details jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    v_wallet   public.referral_wallets;
    v_payout   public.referral_payouts;
    v_currency text := upper(btrim(coalesce(p_currency, '')));
BEGIN
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'create_referral_payout_request: user_id is required' USING ERRCODE = 'RF003';
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'create_referral_payout_request: amount must be positive, got %', p_amount
            USING ERRCODE = 'RF003';
    END IF;
    IF v_currency !~ '^[A-Z]{3}$' THEN
        RAISE EXCEPTION 'create_referral_payout_request: currency must be an ISO 4217 code, got %',
            p_currency USING ERRCODE = 'RF003';
    END IF;
    IF p_payout_method IS NULL OR btrim(p_payout_method) = '' THEN
        RAISE EXCEPTION 'create_referral_payout_request: payout_method is required' USING ERRCODE = 'RF003';
    END IF;

    SELECT * INTO v_wallet FROM public.referral_wallets
     WHERE user_id = p_user_id AND currency = v_currency
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'create_referral_payout_request: no % referral wallet for user %',
            v_currency, p_user_id USING ERRCODE = 'RF002';
    END IF;
    IF v_wallet.approved_balance < p_amount THEN
        RAISE EXCEPTION
            'create_referral_payout_request: insufficient approved % balance (available %, requested %)',
            v_currency, v_wallet.approved_balance, p_amount USING ERRCODE = 'RF001';
    END IF;

    UPDATE public.referral_wallets
       SET approved_balance = approved_balance - p_amount, updated_at = now()
     WHERE id = v_wallet.id;

    INSERT INTO public.referral_payouts (
        user_id, amount, amount_usd, currency, status, payout_method, payout_details
    ) VALUES (
        p_user_id, p_amount, CASE WHEN v_currency = 'USD' THEN p_amount END, v_currency,
        'pending', p_payout_method, coalesce(p_payout_details, '{}'::jsonb)
    )
    RETURNING * INTO v_payout;
    RETURN to_jsonb(v_payout);
END
$fn$;

CREATE OR REPLACE FUNCTION public.create_referral_payout_request_ccy(
    p_user_id uuid, p_amount numeric, p_currency text,
    p_payout_method text, p_payout_details jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
    PERFORM public.sec_def01_assert_caller_is(p_user_id);
    RETURN public.create_referral_payout_request_ccy__impl(
        p_user_id, p_amount, p_currency, p_payout_method, p_payout_details);
END
$fn$;

-- The USD entry point, kept and delegated (same signature, so its grants and its
-- SEC-DEF-01 caller guard in create_referral_payout_request are unchanged).
CREATE OR REPLACE FUNCTION public.create_referral_payout_request__impl(
    p_user_id uuid, p_amount_usd numeric, p_payout_method text,
    p_payout_details jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
    RETURN public.create_referral_payout_request_ccy__impl(
        p_user_id, p_amount_usd, 'USD', p_payout_method, p_payout_details);
END
$fn$;

CREATE OR REPLACE FUNCTION public.settle_referral_payout(
    p_payout_id uuid, p_status text, p_reference text DEFAULT NULL::text,
    p_reason text DEFAULT NULL::text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    v_payout  public.referral_payouts;
    v_details jsonb;
    v_updated int;
BEGIN
    IF p_status NOT IN ('completed', 'rejected') THEN
        RAISE EXCEPTION 'settle_referral_payout: status must be completed or rejected, got %',
            p_status USING ERRCODE = 'RF003';
    END IF;
    SELECT * INTO v_payout FROM public.referral_payouts WHERE id = p_payout_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'settle_referral_payout: no payout %', p_payout_id USING ERRCODE = 'RF002';
    END IF;
    IF v_payout.status NOT IN ('pending', 'processing') THEN
        RAISE EXCEPTION 'settle_referral_payout: payout % is already % and cannot be settled again',
            p_payout_id, v_payout.status USING ERRCODE = 'RF004';
    END IF;

    IF p_status = 'completed' THEN
        IF p_reference IS NULL OR btrim(p_reference) = '' THEN
            RAISE EXCEPTION 'settle_referral_payout: a reference is required to mark a payout completed'
                USING ERRCODE = 'RF003';
        END IF;
        v_details := coalesce(v_payout.payout_details, '{}'::jsonb)
                     || jsonb_build_object('settlement_reference', p_reference);
        UPDATE public.referral_payouts
           SET status = 'completed', processed_at = now(),
               payout_details = v_details, updated_at = now()
         WHERE id = p_payout_id RETURNING * INTO v_payout;
        UPDATE public.referral_wallets
           SET paid_balance = paid_balance + v_payout.amount, updated_at = now()
         WHERE user_id = v_payout.user_id AND currency = v_payout.currency;
    ELSE
        v_details := coalesce(v_payout.payout_details, '{}'::jsonb)
                     || jsonb_build_object('rejection_reason', coalesce(p_reason, 'Not specified'));
        UPDATE public.referral_payouts
           SET status = 'rejected', processed_at = now(),
               payout_details = v_details, updated_at = now()
         WHERE id = p_payout_id RETURNING * INTO v_payout;
        UPDATE public.referral_wallets
           SET approved_balance = approved_balance + v_payout.amount, updated_at = now()
         WHERE user_id = v_payout.user_id AND currency = v_payout.currency;
    END IF;

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    IF v_updated = 0 THEN
        RAISE EXCEPTION 'settle_referral_payout: no % referral wallet for user % (payout %)',
            v_payout.currency, v_payout.user_id, p_payout_id USING ERRCODE = 'RF002';
    END IF;
    RETURN to_jsonb(v_payout);
END
$fn$;

-- ── 7. Re-accrue obligations that were left unresolved by the USD-only rule ──────────
DO $backfill$
DECLARE
    o RECORD;
    v_rel RECORD;
    v_commission numeric;
    v_cid uuid;
BEGIN
    FOR o IN SELECT * FROM public.referral_obligations
              WHERE status = 'unresolved' AND referrer_id IS NOT NULL
              FOR UPDATE
    LOOP
        SELECT * INTO v_rel FROM public.referral_relationships WHERE referred_id = o.referred_id;
        IF NOT FOUND OR v_rel.status = 'cancelled' THEN
            CONTINUE;
        END IF;
        v_commission := round(o.payment_amount * 0.20, 2);
        UPDATE public.referral_obligations
           SET status = 'payable', commission_rate = 0.20, commission_amount = v_commission,
               updated_at = now(),
               detail = detail || jsonb_build_object('accrued_by', '081_ref_multicurrency_ledger')
         WHERE obligation_id = o.obligation_id;
        INSERT INTO public.referral_commissions (
            referrer_id, referred_id, referral_relationship_id, payment_id, subscription_tier,
            currency, payment_amount, commission_rate, commission_amount, status, obligation_id
        ) VALUES (
            o.referrer_id, o.referred_id, v_rel.id, o.provider_payment_id,
            coalesce(o.subscription_tier, 'unknown'), o.currency, o.payment_amount, 0.20,
            v_commission, 'approved', o.obligation_id
        )
        ON CONFLICT (payment_id) WHERE payment_id IS NOT NULL DO NOTHING
        RETURNING id INTO v_cid;
        IF v_cid IS NOT NULL THEN
            PERFORM public.referral_credit_wallet(o.referrer_id, o.currency, v_commission);
            UPDATE public.referral_relationships SET status = 'active'
             WHERE id = v_rel.id AND status = 'pending';
        END IF;
    END LOOP;
END
$backfill$;

-- ── 8. Privileges ────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.referral_credit_wallet(uuid, text, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.referral_reverse_commission_for_payment(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_referral_payout_request_ccy__impl(uuid, numeric, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_referral_payout_request_ccy(uuid, numeric, text, text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.process_referral_commission(uuid, character varying, character varying, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.referral_ledger_currency_is_immutable() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_referral_payout_request_ccy(uuid, numeric, text, text, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_referral_payout_request_ccy__impl(uuid, numeric, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.referral_credit_wallet(uuid, text, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.referral_reverse_commission_for_payment(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.process_referral_commission(uuid, character varying, character varying, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.reverse_referral_commission(character varying, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_referral_commission(character varying, text) TO service_role;

COMMIT;
