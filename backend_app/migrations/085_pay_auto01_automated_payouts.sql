-- ═══════════════════════════════════════════════════════════════════════════════
-- 085 — PAY-AUTO-01: automated creator and referral payouts (RazorpayX rail)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- WHAT EXISTED BEFORE
--   * marketplace_creator_payouts: created weekly by creator_payout_scheduler.py,
--     settled by hand through settle_creator_payout (059).
--   * referral_payouts: created by a referrer's own request, settled by hand
--     through settle_referral_payout (081).
--   Nothing ever sent money. An operator transferred it manually and typed a
--   reference into the settle endpoint.
--
-- WHAT THIS ADDS
--   1. payout_beneficiaries   -- where to send a user's money (bank or UPI) and
--                                their PAN. Account number and PAN are stored
--                                ENCRYPTED by the backend (MASTER_ENCRYPTION_KEYS,
--                                the same MultiFernet the exchange-key vault uses);
--                                this table only ever sees ciphertext and a last-4.
--   2. payout_settings        -- one row: the global on/off switch (OFF by default),
--                                the hold period, per-currency minimums and the
--                                amount above which an admin must approve first.
--   3. payout_dispatches      -- one row per attempt to send a payout through the
--                                rail. UNIQUE on the payout while active, so the
--                                same payout can never be sent twice concurrently.
--   4. payout_approvals       -- admin approve / hold decisions per payout.
--   5. Functions (service_role only) the dispatcher uses to claim a payout, record
--      what the rail answered, and finish it by calling the EXISTING settle
--      functions -- so completion and rejection keep 059/081's tested
--      semantics (rejection returns the money to the balance / frees the claims).
--   6. A guard trigger: while a dispatch is in flight, nobody can settle that
--      payout by hand. Both the claim and the manual settle lock the payout row
--      FOR UPDATE, so they serialise and a payout cannot be paid twice (once by
--      the rail, once by an operator).
--   7. create_referral_auto_payouts: the weekly referral sweep. Pays each
--      referrer's approved balance minus commissions still inside the hold
--      period, only for referrers with payout details on file.
--
-- CURRENCIES. RazorpayX pays out only in INR, to Indian bank accounts and UPI IDs.
-- A payout owed in any other currency (USD creator earnings, a EUR referral wallet,
-- ...) is converted to INR when it is claimed for sending: the dispatcher passes a
-- live INR rate, the claim locks it on the dispatch row with its source and time,
-- and the INR amount is rounded DOWN to the paisa. The payout itself, and the
-- balance it settles, stay in their own currency.
--
-- NOTHING HERE MOVES MONEY. Sending is done by backend_app/core/payout_dispatcher.py,
-- which does nothing unless BOTH payout_settings.auto_enabled is true AND the
-- RAZORPAYX_* environment is configured.
--
-- Additive only: no existing table, column, constraint or function is changed.
-- ═══════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 0. referral currency columns, stated where a static reader can see them ─────
-- 027 adds this column inside a format()'d EXECUTE loop. The dispatcher filters on
-- it, and the schema guard only reads literal DDL, so restate 027's exact
-- definition. After 027 this is a no-op (IF NOT EXISTS); it changes nothing.
ALTER TABLE public.referral_payouts ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE public.referral_wallets ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USD';

-- ── 1. payout_beneficiaries ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payout_beneficiaries (
    user_id                    UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    method                     TEXT NOT NULL,
    account_holder_name        TEXT NOT NULL,
    bank_account_number_enc    TEXT,
    bank_account_last4         TEXT,
    bank_ifsc                  TEXT,
    vpa                        TEXT,
    pan_enc                    TEXT,
    pan_last4                  TEXT,
    -- RazorpayX ids, created lazily on the first payout and cleared whenever the
    -- details change so a stale fund account is never paid.
    razorpayx_contact_id       TEXT,
    razorpayx_fund_account_id  TEXT,
    -- Anti-takeover cool-down: the dispatcher will not pay a beneficiary whose
    -- details changed within the last PAYOUT_DETAILS_COOLDOWN (48 h, see the
    -- dispatcher), so a hijacked account cannot redirect a payout immediately.
    details_changed_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_payout_beneficiary_method CHECK (method IN ('bank_account', 'vpa')),
    CONSTRAINT chk_payout_beneficiary_shape CHECK (
        (method = 'bank_account'
            AND bank_account_number_enc IS NOT NULL
            AND bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'
            AND vpa IS NULL)
        OR
        (method = 'vpa'
            AND vpa ~ '^[A-Za-z0-9._-]{2,255}@[A-Za-z]{2,64}$'
            AND bank_account_number_enc IS NULL)
    ),
    CONSTRAINT chk_payout_beneficiary_name CHECK (length(btrim(account_holder_name)) BETWEEN 3 AND 120)
);

ALTER TABLE public.payout_beneficiaries ENABLE ROW LEVEL SECURITY;
-- No browser policy at all: every read and write goes through the backend, which
-- returns only masked values. service_role bypasses RLS.
REVOKE ALL ON public.payout_beneficiaries FROM anon, authenticated;

-- ── 2. payout_settings (singleton) ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payout_settings (
    id                          SMALLINT PRIMARY KEY DEFAULT 1,
    auto_enabled                BOOLEAN NOT NULL DEFAULT false,
    hold_days                   INTEGER NOT NULL DEFAULT 14,
    -- Minimum amount worth sending, per currency, in MINOR units (paise/cents).
    min_payout_minor            JSONB NOT NULL DEFAULT '{"INR": 10000}'::jsonb,
    -- Payouts above this (INR minor units) wait for an admin's approval.
    manual_approval_above_minor BIGINT NOT NULL DEFAULT 1000000,
    last_referral_sweep_at      TIMESTAMPTZ,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by                  UUID,
    CONSTRAINT chk_payout_settings_singleton CHECK (id = 1),
    CONSTRAINT chk_payout_settings_hold CHECK (hold_days BETWEEN 0 AND 180),
    CONSTRAINT chk_payout_settings_threshold CHECK (manual_approval_above_minor >= 0)
);
INSERT INTO public.payout_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.payout_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payout_settings FROM anon, authenticated;

-- ── 3. payout_dispatches ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payout_dispatches (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payout_kind         TEXT NOT NULL,
    payout_id           UUID NOT NULL,
    user_id             UUID NOT NULL,
    -- What is SENT: always INR paise, because RazorpayX pays out only in INR to
    -- Indian bank accounts and UPI IDs.
    amount_minor        BIGINT NOT NULL,
    currency            TEXT NOT NULL,
    -- What was OWED: the payout's own amount (major units) and currency. For a
    -- non-INR payout, fx_rate is the INR per 1 unit of source_currency locked at
    -- claim time, with where it came from and when.
    source_amount       NUMERIC(20, 4) NOT NULL,
    source_currency     TEXT NOT NULL,
    fx_rate             NUMERIC(24, 10),
    fx_rate_source      TEXT,
    fx_rate_at          TIMESTAMPTZ,
    rail                TEXT NOT NULL DEFAULT 'razorpayx',
    -- queued:  claimed, not yet sent (or send outcome unknown -> retried with the
    --          SAME idempotency key, which is this row's id)
    -- sent:    the rail accepted it; waiting for its final status
    -- processed / failed: terminal
    status              TEXT NOT NULL DEFAULT 'queued',
    provider_payout_id  TEXT,
    provider_status     TEXT,
    utr                 TEXT,
    failure_reason      TEXT,
    attempts            INTEGER NOT NULL DEFAULT 0,
    last_attempt_at     TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at         TIMESTAMPTZ,
    CONSTRAINT chk_payout_dispatch_kind CHECK (payout_kind IN ('creator', 'referral')),
    CONSTRAINT chk_payout_dispatch_status CHECK (status IN ('queued', 'sent', 'processed', 'failed')),
    CONSTRAINT chk_payout_dispatch_amount CHECK (amount_minor > 0 AND source_amount > 0),
    CONSTRAINT chk_payout_dispatch_inr CHECK (currency = 'INR'),
    CONSTRAINT chk_payout_dispatch_fx CHECK (
        (source_currency = 'INR' AND fx_rate IS NULL)
        OR (source_currency <> 'INR' AND fx_rate > 0 AND fx_rate_source IS NOT NULL
            AND fx_rate_at IS NOT NULL)),
    CONSTRAINT chk_payout_dispatch_terminal CHECK (
        (status IN ('processed', 'failed')) = (finished_at IS NOT NULL))
);
-- At most ONE non-failed dispatch per payout. A failed one may be followed by a new
-- attempt only after the payout itself was re-created (rejection frees the money and
-- the next sweep makes a NEW payout row), so in practice one payout has one dispatch.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payout_dispatches_active
    ON public.payout_dispatches (payout_kind, payout_id)
    WHERE status <> 'failed';
CREATE UNIQUE INDEX IF NOT EXISTS uq_payout_dispatches_provider
    ON public.payout_dispatches (provider_payout_id)
    WHERE provider_payout_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payout_dispatches_open
    ON public.payout_dispatches (status) WHERE status IN ('queued', 'sent');
ALTER TABLE public.payout_dispatches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payout_dispatches FROM anon, authenticated;

-- ── 4. payout_approvals ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payout_approvals (
    payout_kind  TEXT NOT NULL,
    payout_id    UUID NOT NULL,
    decision     TEXT NOT NULL,
    decided_by   UUID NOT NULL,
    note         TEXT,
    decided_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (payout_kind, payout_id),
    CONSTRAINT chk_payout_approval_kind CHECK (payout_kind IN ('creator', 'referral')),
    CONSTRAINT chk_payout_approval_decision CHECK (decision IN ('approved', 'held'))
);
ALTER TABLE public.payout_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payout_approvals FROM anon, authenticated;

-- ── 5. Guard: no manual settle while a dispatch is in flight ─────────────────────
CREATE OR REPLACE FUNCTION public.payout_guard_inflight_dispatch()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $fn$
DECLARE
    v_kind text := TG_ARGV[0];
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NEW.status IN ('completed', 'rejected')
       AND coalesce(current_setting('vq.payout_dispatch_finish', true), '') <> 'on'
       AND EXISTS (
           SELECT 1 FROM public.payout_dispatches d
            WHERE d.payout_kind = v_kind AND d.payout_id = NEW.id
              AND d.status IN ('queued', 'sent'))
    THEN
        RAISE EXCEPTION
            'payout % is being sent automatically and cannot be settled by hand '
            'until that attempt finishes', NEW.id
            USING ERRCODE = 'PY005';
    END IF;
    RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS trg_creator_payout_inflight_guard ON public.marketplace_creator_payouts;
CREATE TRIGGER trg_creator_payout_inflight_guard
    BEFORE UPDATE OF status ON public.marketplace_creator_payouts
    FOR EACH ROW EXECUTE FUNCTION public.payout_guard_inflight_dispatch('creator');

DROP TRIGGER IF EXISTS trg_referral_payout_inflight_guard ON public.referral_payouts;
CREATE TRIGGER trg_referral_payout_inflight_guard
    BEFORE UPDATE OF status ON public.referral_payouts
    FOR EACH ROW EXECUTE FUNCTION public.payout_guard_inflight_dispatch('referral');

-- ── 6. Dispatcher functions ──────────────────────────────────────────────────────
-- Claim: lock the payout row, confirm it is still payable, create the dispatch.
-- Returns NULL (not an error) when the payout is no longer claimable, so the
-- dispatcher can simply move on.
CREATE OR REPLACE FUNCTION public.payout_dispatch_claim(
    p_kind text, p_payout_id uuid,
    p_fx_rate numeric DEFAULT NULL, p_fx_source text DEFAULT NULL, p_fx_at timestamptz DEFAULT NULL
) RETURNS public.payout_dispatches
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    v_user     uuid;
    v_major    numeric;
    v_currency text;
    v_status   text;
    v_paise    bigint;
    v_row      public.payout_dispatches;
BEGIN
    IF p_kind = 'creator' THEN
        -- 059 allows USD and INR only; both have two decimal places.
        SELECT owner_id, amount_minor / 100.0, currency, status
          INTO v_user, v_major, v_currency, v_status
          FROM public.marketplace_creator_payouts WHERE id = p_payout_id FOR UPDATE;
    ELSIF p_kind = 'referral' THEN
        SELECT user_id, amount, currency, status
          INTO v_user, v_major, v_currency, v_status
          FROM public.referral_payouts WHERE id = p_payout_id FOR UPDATE;
    ELSE
        RAISE EXCEPTION 'payout_dispatch_claim: unknown kind %', p_kind USING ERRCODE = 'PY003';
    END IF;

    IF NOT FOUND OR v_status <> 'pending' THEN
        RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM public.payout_dispatches
                WHERE payout_kind = p_kind AND payout_id = p_payout_id
                  AND status <> 'failed') THEN
        RETURN NULL;
    END IF;

    IF upper(v_currency) = 'INR' THEN
        v_paise := round(v_major * 100)::bigint;
        p_fx_rate := NULL; p_fx_source := NULL; p_fx_at := NULL;
    ELSE
        IF p_fx_rate IS NULL OR p_fx_rate <= 0 OR p_fx_source IS NULL OR p_fx_at IS NULL THEN
            RAISE EXCEPTION 'payout_dispatch_claim: a % payout needs an INR rate, its source and time',
                v_currency USING ERRCODE = 'PY006';
        END IF;
        -- Rounded DOWN to the paisa: never send more than the balance is worth.
        v_paise := floor(v_major * p_fx_rate * 100)::bigint;
    END IF;
    IF v_paise <= 0 THEN
        RETURN NULL;
    END IF;

    INSERT INTO public.payout_dispatches (
        payout_kind, payout_id, user_id, amount_minor, currency,
        source_amount, source_currency, fx_rate, fx_rate_source, fx_rate_at)
    VALUES (p_kind, p_payout_id, v_user, v_paise, 'INR',
            v_major, upper(v_currency), p_fx_rate, p_fx_source, p_fx_at)
    RETURNING * INTO v_row;

    IF p_kind = 'referral' THEN
        UPDATE public.referral_payouts SET status = 'processing', updated_at = now()
         WHERE id = p_payout_id;
    END IF;
    RETURN v_row;
END
$fn$;

-- Record what the rail answered to the create call (not terminal).
CREATE OR REPLACE FUNCTION public.payout_dispatch_mark_sent(
    p_dispatch_id uuid, p_provider_payout_id text, p_provider_status text
) RETURNS public.payout_dispatches
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    v_row public.payout_dispatches;
BEGIN
    UPDATE public.payout_dispatches
       SET status = CASE WHEN status = 'queued' THEN 'sent' ELSE status END,
           provider_payout_id = coalesce(provider_payout_id, p_provider_payout_id),
           provider_status = p_provider_status,
           attempts = attempts + 1, last_attempt_at = now(), updated_at = now()
     WHERE id = p_dispatch_id
    RETURNING * INTO v_row;
    RETURN v_row;
END
$fn$;

-- Record an attempt whose outcome is unknown (timeout / 5xx). Stays 'queued' and is
-- retried with the SAME idempotency key, so the rail returns the original payout
-- rather than creating a second one.
CREATE OR REPLACE FUNCTION public.payout_dispatch_mark_attempt(
    p_dispatch_id uuid, p_error text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
    UPDATE public.payout_dispatches
       SET attempts = attempts + 1, last_attempt_at = now(),
           failure_reason = left(p_error, 500), updated_at = now()
     WHERE id = p_dispatch_id AND status = 'queued';
END
$fn$;

-- Finish: processed -> payout completed with the UTR; failed -> payout rejected,
-- which (059/081) returns the money to the balance / frees the creator's claims,
-- so the next sweep pays it again. Idempotent: finishing an already-finished
-- dispatch is a no-op returning the row as it is.
CREATE OR REPLACE FUNCTION public.payout_dispatch_finish(
    p_dispatch_id uuid, p_outcome text, p_reference text DEFAULT NULL,
    p_reason text DEFAULT NULL, p_provider_status text DEFAULT NULL
) RETURNS public.payout_dispatches
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    v_row public.payout_dispatches;
    v_ref text;
BEGIN
    IF p_outcome NOT IN ('processed', 'failed') THEN
        RAISE EXCEPTION 'payout_dispatch_finish: outcome must be processed or failed, got %',
            p_outcome USING ERRCODE = 'PY003';
    END IF;

    SELECT * INTO v_row FROM public.payout_dispatches WHERE id = p_dispatch_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'payout_dispatch_finish: no dispatch %', p_dispatch_id USING ERRCODE = 'PY002';
    END IF;
    IF v_row.status IN ('processed', 'failed') THEN
        RETURN v_row;
    END IF;

    PERFORM set_config('vq.payout_dispatch_finish', 'on', true);

    IF p_outcome = 'processed' THEN
        v_ref := coalesce(nullif(btrim(p_reference), ''), v_row.provider_payout_id,
                          'razorpayx:' || v_row.id::text);
        IF v_row.payout_kind = 'creator' THEN
            PERFORM public.settle_creator_payout(v_row.payout_id, 'completed', v_ref, NULL);
        ELSE
            PERFORM public.settle_referral_payout(v_row.payout_id, 'completed', v_ref, NULL);
        END IF;
    ELSE
        IF v_row.payout_kind = 'creator' THEN
            PERFORM public.settle_creator_payout(v_row.payout_id, 'rejected', NULL,
                coalesce(p_reason, 'Automatic payout failed'));
        ELSE
            PERFORM public.settle_referral_payout(v_row.payout_id, 'rejected', NULL,
                coalesce(p_reason, 'Automatic payout failed'));
        END IF;
    END IF;

    PERFORM set_config('vq.payout_dispatch_finish', 'off', true);

    UPDATE public.payout_dispatches
       SET status = p_outcome, utr = CASE WHEN p_outcome = 'processed' THEN p_reference END,
           failure_reason = CASE WHEN p_outcome = 'failed' THEN left(coalesce(p_reason, failure_reason), 500)
                                 ELSE failure_reason END,
           provider_status = coalesce(p_provider_status, provider_status),
           finished_at = now(), updated_at = now()
     WHERE id = p_dispatch_id
    RETURNING * INTO v_row;
    RETURN v_row;
END
$fn$;

-- ── 7. Weekly referral sweep ─────────────────────────────────────────────────────
-- For every referral wallet in p_currency whose owner has payout details on file:
-- payable = approved_balance minus commissions credited within the hold period
-- (they may still be refunded), floored at zero. Creates a pending payout for it
-- when it reaches the minimum. Reuses create_referral_payout_request_ccy__impl,
-- so the wallet debit is the exact one a manual request performs.
CREATE OR REPLACE FUNCTION public.create_referral_auto_payouts(
    p_currency text, p_hold_days integer, p_min_amount numeric
) RETURNS SETOF jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
    w        RECORD;
    v_recent numeric;
    v_pay    numeric;
    v_ccy    text := upper(btrim(p_currency));
BEGIN
    IF p_hold_days IS NULL OR p_hold_days < 0 THEN
        RAISE EXCEPTION 'create_referral_auto_payouts: hold_days must be >= 0' USING ERRCODE = 'RF003';
    END IF;

    FOR w IN
        SELECT rw.user_id, rw.approved_balance, b.method
          FROM public.referral_wallets rw
          JOIN public.payout_beneficiaries b ON b.user_id = rw.user_id
         WHERE rw.currency = v_ccy AND rw.approved_balance > 0
         ORDER BY rw.user_id
    LOOP
        SELECT coalesce(sum(c.commission_amount), 0) INTO v_recent
          FROM public.referral_commissions c
         WHERE c.referrer_id = w.user_id AND c.currency = v_ccy
           AND c.status = 'approved'
           AND c.created_at > now() - make_interval(days => p_hold_days);

        v_pay := round(greatest(w.approved_balance - v_recent, 0), 2);
        CONTINUE WHEN v_pay < greatest(coalesce(p_min_amount, 0), 0.01);

        RETURN NEXT public.create_referral_payout_request_ccy__impl(
            w.user_id, v_pay, v_ccy, 'razorpayx_' || w.method,
            jsonb_build_object('automatic', true));
    END LOOP;
    RETURN;
END
$fn$;

-- ── 8. Grants: service_role only ─────────────────────────────────────────────────
DO $grants$
DECLARE
    f text;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'public.payout_dispatch_claim(text, uuid, numeric, text, timestamptz)',
        'public.payout_dispatch_mark_sent(uuid, text, text)',
        'public.payout_dispatch_mark_attempt(uuid, text)',
        'public.payout_dispatch_finish(uuid, text, text, text, text)',
        'public.create_referral_auto_payouts(text, integer, numeric)'
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END LOOP;
END
$grants$;
REVOKE ALL ON FUNCTION public.payout_guard_inflight_dispatch() FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.payout_beneficiaries, public.payout_settings,
    public.payout_dispatches, public.payout_approvals TO service_role;

COMMIT;
