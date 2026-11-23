-- ============================================================================
-- 083_bill_trial01_trial_autopay_subscriptions.sql
--
-- BILL-TRIAL-01. The platform begins selling a TEN-DAY TRIAL of every
-- self-serve paid plan for one unit of the charge currency (₹1.00 / $1.00 /
-- €1.00 — Razorpay's `amount` floor of 100 subunits; see
-- `core/subscription_engine.trial_price_minor`), with a standing autopay
-- mandate that debits the plan's full published price on day 10 and every
-- period thereafter. Cancelling inside the ten days stops the mandate before
-- it ever debits.
--
-- THIS IS THE FIRST RECURRING PRODUCT THIS DATABASE HAS HELD, AND THAT IS WHY
-- NEW TABLES ARE NEEDED RATHER THAN MORE COLUMNS ON `profiles`
-- ---------------------------------------------------------------------------
-- Every plan purchase until now was a one-time Razorpay ORDER.
-- `core/billing_lifecycle.py` stated it outright -- "there is no trial in this
-- product", "Razorpay orders do not recur, so nothing renews" -- and the whole
-- period model was two columns on `profiles` (`next_billing_date`,
-- `cancel_at_period_end`, migration 037) swept hourly by `core/plan_expiry.py`.
--
-- A Razorpay SUBSCRIPTION is a different kind of object: it lives at the
-- gateway, it owns its own billing schedule, it has a state machine
-- (created → authenticated → active → halted/cancelled/completed), and it
-- emits webhooks that identify themselves by SUBSCRIPTION ID and nothing else.
-- Two facts follow, and each one needs a table:
--
--   1. A webhook arrives saying "subscription sub_XXXX charged". The handler
--      must answer "whose, and for what plan?" -- with an answer it can trust.
--      `public.billing_subscriptions` is that answer: the row this server
--      wrote when it created the subscription. A subscription id with no row
--      is one this platform did not create, and the handler refuses it. This
--      is the same control SEC-02 already applies to one-time payments
--      (authorise from the SERVER-CREATED order, never from payload notes),
--      carried over to the recurring path -- except it no longer costs a
--      round trip to the gateway to do it.
--
--   2. A Razorpay Plan is a persistent gateway object, one per
--      (plan, interval, currency). There are 3 trial-eligible plans × 2
--      intervals × 12 chargeable currencies = up to 72 of them. Creating one
--      per checkout would litter the account with duplicates and make the
--      amount a customer is charged depend on which duplicate was picked.
--      `public.billing_gateway_plans` is the registry that makes creation
--      idempotent: look up, and only create on a miss.
--
-- ONE TRIAL PER ACCOUNT, ENFORCED IN THE DATABASE
-- ---------------------------------------------------------------------------
-- `profiles.trial_consumed` is the cheap gate the checkout handler reads. It is
-- NOT the guarantee: two concurrent checkout requests both read `false` and
-- both proceed, which is how a user ends up with two ₹1 trials and two
-- mandates. `uq_billing_subscriptions_one_trial_per_user` is the guarantee --
-- a partial unique index on `(user_id) WHERE is_trial`, so the second insert
-- collides inside the database and the second checkout fails before it reaches
-- the gateway. The flag is an optimisation; the index is the rule.
--
-- WHY `is_trial` IS STORED RATHER THAN DERIVED FROM `trial_end IS NOT NULL`
-- ---------------------------------------------------------------------------
-- They answer different questions. `trial_end` is a date that PASSES: ten days
-- after conversion it is in the past, and a derived predicate would then report
-- the subscription as never having been a trial -- which would let the same
-- account take a second trial. `is_trial` records that this subscription WAS
-- SOLD as a trial, permanently, and that is what the uniqueness rule is about.
--
-- WHAT THIS FILE DOES NOT DO, stated so a reader is not misled:
--   * It does not pre-create any Razorpay Plan. `billing_gateway_plans` starts
--     empty and fills lazily on first checkout per
--     (plan, interval, currency). Nothing here talks to the gateway.
--   * It does not migrate existing one-time subscribers onto subscriptions.
--     Their `next_billing_date` period is still honoured by
--     `subscription_dependencies._one_time_period_has_lapsed` and still swept
--     by `core/plan_expiry.py`. Both now skip rows that have a gateway
--     subscription, because for those the gateway owns the period.
--   * It adds no CHECK constraining `profiles.subscription_status`. That
--     column is plain `text` (037) and the new `trialing` / `halted` values
--     need no declaration. A CHECK would be a good idea and is a separate
--     change: adding one here would have to enumerate every value written by
--     every historic code path, and getting that list wrong fails writes on a
--     money path.
--
-- IDEMPOTENT throughout: ADD COLUMN / CREATE TABLE / CREATE INDEX IF NOT
-- EXISTS, constraints and policies under existence guards.
--
-- ROLLBACK. backend_app/migrations/rollback/083_bill_trial01_rollback.sql
-- ============================================================================

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 0 — PREFLIGHT
-- ─────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF to_regclass('public.profiles') IS NULL THEN
        RAISE EXCEPTION
            '083 precondition failed: public.profiles does not exist. It is '
            'the single source of truth for billing state. Apply the numbered '
            'SQL set first; see backend_app/migrations/PROVISIONING_ORDER.md.';
    END IF;

    IF to_regclass('public.billing_invoices') IS NULL THEN
        RAISE EXCEPTION
            '083 precondition failed: public.billing_invoices does not exist. '
            'It is declared by migrations/006_reconcile_production_database.sql '
            '(PART 11) and extended by 070.';
    END IF;

    -- 037 declared the five billing-lifecycle columns, `trial_end_date` among
    -- them. This file writes that column for the first time, so its absence is
    -- a hard stop rather than something to re-declare and hope about.
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'profiles'
           AND column_name = 'trial_end_date'
    ) THEN
        RAISE EXCEPTION
            '083 precondition failed: profiles.trial_end_date is absent. '
            'Apply 037_profiles_billing_period_columns.sql first -- it '
            'declared the column (unused until now); this file is what '
            'finally writes it.';
    END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 1 — THE RAZORPAY PLAN REGISTRY
--
-- One row per (gateway, plan_key, interval, currency). `gateway_plan_id` is
-- Razorpay's own `plan_XXXX`. `amount_minor` is recorded alongside it because
-- a Razorpay Plan's amount is IMMUTABLE once created: when the catalogue price
-- changes, the old gateway plan keeps charging the old amount, so the registry
-- must be able to notice the divergence and provision a new plan rather than
-- silently keep billing last year's price. `core/razorpay_subscriptions.py`
-- compares the two on every lookup.
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.billing_gateway_plans (
    id               uuid        NOT NULL DEFAULT gen_random_uuid(),
    gateway          text        NOT NULL,
    plan_key         text        NOT NULL,
    billing_interval text        NOT NULL,
    currency         text        NOT NULL,
    gateway_plan_id  text        NOT NULL,
    amount_minor     bigint      NOT NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    retired_at       timestamptz,
    CONSTRAINT pk_billing_gateway_plans PRIMARY KEY (id)
);

COMMENT ON TABLE public.billing_gateway_plans IS
    'Registry of Razorpay Plan objects, one per (plan_key, interval, '
    'currency). Makes gateway plan creation idempotent and records the amount '
    'each gateway plan was created with, since that amount is immutable at '
    'the gateway.';
COMMENT ON COLUMN public.billing_gateway_plans.amount_minor IS
    'The amount the gateway plan was CREATED with, in minor units. A Razorpay '
    'Plan amount cannot be edited, so a catalogue price change must retire '
    'this row and provision a new plan rather than reuse it.';
COMMENT ON COLUMN public.billing_gateway_plans.retired_at IS
    'Set when the catalogue price diverged from amount_minor. A retired row '
    'is kept, not deleted: live subscriptions still reference the gateway '
    'plan and the billing history has to remain explicable.';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_gateway_plans')
           AND conname = 'chk_billing_gateway_plans_interval'
    ) THEN
        ALTER TABLE public.billing_gateway_plans
            ADD CONSTRAINT chk_billing_gateway_plans_interval
            CHECK (billing_interval IN ('month', 'year'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_gateway_plans')
           AND conname = 'chk_billing_gateway_plans_amount_positive'
    ) THEN
        -- A zero-amount recurring plan would be a mandate that debits nothing,
        -- which is a free subscription wearing an autopay badge.
        ALTER TABLE public.billing_gateway_plans
            ADD CONSTRAINT chk_billing_gateway_plans_amount_positive
            CHECK (amount_minor > 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_gateway_plans')
           AND conname = 'chk_billing_gateway_plans_currency'
    ) THEN
        -- ISO-4217 shape only. The chargeable SET is application policy
        -- (`fx_service.RAZORPAY_SUPPORTED_CHECKOUT_CURRENCIES`, operator
        -- configurable), so enumerating it here would make an env var change
        -- require a migration.
        ALTER TABLE public.billing_gateway_plans
            ADD CONSTRAINT chk_billing_gateway_plans_currency
            CHECK (currency ~ '^[A-Z]{3}$');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_gateway_plans')
           AND conname = 'chk_billing_gateway_plans_ids_not_blank'
    ) THEN
        ALTER TABLE public.billing_gateway_plans
            ADD CONSTRAINT chk_billing_gateway_plans_ids_not_blank
            CHECK (btrim(gateway) <> '' AND btrim(plan_key) <> ''
               AND btrim(gateway_plan_id) <> '');
    END IF;
END $$;

-- The lookup `razorpay_subscriptions.ensure_gateway_plan` issues, and the
-- uniqueness that makes "look up, create on miss" safe under concurrency.
-- PARTIAL on retired_at IS NULL so a retired row does not block provisioning
-- its replacement for the same tuple.
CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_gateway_plans_live
    ON public.billing_gateway_plans
       (gateway, plan_key, billing_interval, currency)
    WHERE retired_at IS NULL;

-- A gateway plan id is unique at the gateway, so it is unique here.
CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_gateway_plans_gateway_plan_id
    ON public.billing_gateway_plans (gateway, gateway_plan_id);

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 2 — THE SUBSCRIPTION LEDGER
--
-- The authorisation record for every recurring webhook. See the header for why
-- a webhook cannot be trusted to say whose subscription it is.
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.billing_subscriptions (
    id                       uuid        NOT NULL DEFAULT gen_random_uuid(),
    user_id                  uuid        NOT NULL,
    gateway                  text        NOT NULL DEFAULT 'razorpay',
    gateway_subscription_id  text        NOT NULL,
    gateway_plan_id          text        NOT NULL,
    plan_key                 text        NOT NULL,
    billing_interval         text        NOT NULL,
    currency                 text        NOT NULL,

    -- What the mandate debits each cycle, in minor units. Recorded at creation
    -- so the "you will be charged X on Y" sentence shown to the customer and
    -- the amount actually collected come from the same row.
    renewal_amount_minor     bigint      NOT NULL,

    -- The trial facts. `is_trial` is permanent (see header); `trial_amount_minor`
    -- is the floor charge actually collected up front, which is NOT a discount
    -- on renewal_amount_minor and is deliberately a separate figure.
    is_trial                 boolean     NOT NULL DEFAULT false,
    trial_amount_minor       bigint,
    trial_end                timestamptz,

    -- Our state, and the gateway's own word for it, kept apart on purpose.
    -- `state` is what this platform acts on; `gateway_state` is Razorpay's
    -- verbatim string, so an unrecognised gateway state is visible as itself
    -- rather than being flattened into whichever of ours looked closest.
    state                    text        NOT NULL DEFAULT 'created',
    gateway_state            text,

    created_at               timestamptz NOT NULL DEFAULT now(),
    authenticated_at         timestamptz,
    activated_at             timestamptz,
    cancelled_at             timestamptz,
    ended_at                 timestamptz,
    updated_at               timestamptz NOT NULL DEFAULT now(),

    -- Last gateway payment applied to this subscription, for idempotent
    -- reconciliation and for the support question "what did we last collect?".
    last_payment_id          text,
    last_charged_at          timestamptz,

    notes                    jsonb       NOT NULL DEFAULT '{}'::jsonb,

    CONSTRAINT pk_billing_subscriptions PRIMARY KEY (id)
);

COMMENT ON TABLE public.billing_subscriptions IS
    'One row per Razorpay Subscription this server created. It is the '
    'authorisation record for recurring webhooks: a subscription id with no '
    'row here was not created by this platform and is refused. Also enforces '
    'one trial per account.';
COMMENT ON COLUMN public.billing_subscriptions.is_trial IS
    'This subscription was SOLD as a trial. Permanent -- never derived from '
    'trial_end, which passes into the past and would then let the same '
    'account take a second trial.';
COMMENT ON COLUMN public.billing_subscriptions.gateway_state IS
    'Razorpay''s own state string, verbatim. Kept beside our `state` so an '
    'unrecognised gateway state is visible rather than flattened into ours.';
COMMENT ON COLUMN public.billing_subscriptions.renewal_amount_minor IS
    'What the mandate debits per cycle, in minor units, recorded at creation. '
    'The figure quoted to the customer and the figure collected come from '
    'this one column.';

-- The FK mirrors `fk_bug049_payment_methods_user_id`: RESTRICT, not CASCADE.
-- A live mandate at the gateway must not be silently orphaned by a profile
-- delete -- the subscription has to be cancelled at Razorpay first, which is
-- an action, not a cascade.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_subscriptions')
           AND conname = 'fk_billing_subscriptions_user_id'
    ) THEN
        ALTER TABLE public.billing_subscriptions
            ADD CONSTRAINT fk_billing_subscriptions_user_id
            FOREIGN KEY (user_id) REFERENCES public.profiles (id)
            ON DELETE RESTRICT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_subscriptions')
           AND conname = 'chk_billing_subscriptions_interval'
    ) THEN
        ALTER TABLE public.billing_subscriptions
            ADD CONSTRAINT chk_billing_subscriptions_interval
            CHECK (billing_interval IN ('month', 'year'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_subscriptions')
           AND conname = 'chk_billing_subscriptions_state'
    ) THEN
        -- OUR state vocabulary, which is closed and small. The gateway's is
        -- NOT constrained (`gateway_state`), precisely so a Razorpay state
        -- this build has never seen can still be recorded instead of failing
        -- the write on a money path.
        ALTER TABLE public.billing_subscriptions
            ADD CONSTRAINT chk_billing_subscriptions_state
            CHECK (state IN ('created', 'trialing', 'active', 'past_due',
                             'halted', 'cancelled', 'expired', 'completed',
                             'paused'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_subscriptions')
           AND conname = 'chk_billing_subscriptions_amounts'
    ) THEN
        ALTER TABLE public.billing_subscriptions
            ADD CONSTRAINT chk_billing_subscriptions_amounts
            CHECK (renewal_amount_minor > 0
               AND (trial_amount_minor IS NULL OR trial_amount_minor > 0));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_subscriptions')
           AND conname = 'chk_billing_subscriptions_trial_coherent'
    ) THEN
        -- A trial must know when it ends and what was collected for it. A
        -- non-trial must claim neither. This is the constraint that stops a
        -- "trial" existing with no end date -- which would be a mandate with
        -- no disclosed debit date, the exact thing the UI contract forbids.
        ALTER TABLE public.billing_subscriptions
            ADD CONSTRAINT chk_billing_subscriptions_trial_coherent
            CHECK (
                (is_trial IS TRUE
                 AND trial_end IS NOT NULL
                 AND trial_amount_minor IS NOT NULL)
                OR
                (is_trial IS FALSE
                 AND trial_end IS NULL
                 AND trial_amount_minor IS NULL)
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_subscriptions')
           AND conname = 'chk_billing_subscriptions_ids_not_blank'
    ) THEN
        ALTER TABLE public.billing_subscriptions
            ADD CONSTRAINT chk_billing_subscriptions_ids_not_blank
            CHECK (btrim(gateway) <> ''
               AND btrim(gateway_subscription_id) <> ''
               AND btrim(gateway_plan_id) <> ''
               AND btrim(plan_key) <> ''
               AND (last_payment_id IS NULL OR btrim(last_payment_id) <> ''));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_subscriptions')
           AND conname = 'chk_billing_subscriptions_currency'
    ) THEN
        ALTER TABLE public.billing_subscriptions
            ADD CONSTRAINT chk_billing_subscriptions_currency
            CHECK (currency ~ '^[A-Z]{3}$');
    END IF;
END $$;

-- THE AUTHORISATION LOOKUP. Every recurring webhook resolves
-- gateway_subscription_id -> (user_id, plan_key). Unique because the gateway's
-- id is unique, and because a duplicate would make that lookup ambiguous on a
-- path that grants entitlement.
CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_subscriptions_gateway_id
    ON public.billing_subscriptions (gateway, gateway_subscription_id);

-- ONE TRIAL PER ACCOUNT, FOREVER. The real guarantee behind
-- profiles.trial_consumed -- see the header for why the flag alone is not it.
CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_subscriptions_one_trial_per_user
    ON public.billing_subscriptions (user_id)
    WHERE is_trial;

-- At most ONE subscription collecting money per account at a time. Without
-- this, a second checkout while a subscription is live registers a second
-- mandate and the customer is debited twice a cycle for one plan. The
-- predicate lists the states in which a mandate can still debit.
CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_subscriptions_one_live_per_user
    ON public.billing_subscriptions (user_id)
    WHERE state IN ('created', 'trialing', 'active', 'past_due', 'halted', 'paused');

-- "This account's subscriptions, newest first" -- the billing page read.
CREATE INDEX IF NOT EXISTS idx_billing_subscriptions_user_created
    ON public.billing_subscriptions (user_id, created_at DESC);

-- The trial-expiry sweep: trials whose window has closed and which have not
-- converted. Partial, so the scan touches only candidate rows.
CREATE INDEX IF NOT EXISTS idx_billing_subscriptions_trial_end
    ON public.billing_subscriptions (trial_end)
    WHERE is_trial AND state = 'trialing';

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 3 — RLS AND PRIVILEGE ON THE TWO NEW TABLES
--
-- The pattern migration 069 established, and the reasoning in its header
-- applies verbatim: the REVOKE before each GRANT is what retracts the
-- substrate's ALTER DEFAULT PRIVILEGES grant, without which a bare GRANT is a
-- no-op against an inherited ALL.
--
-- `billing_subscriptions` is customer-readable (own rows only) because the
-- billing page shows the trial countdown and the next debit from it.
-- `billing_gateway_plans` is NOT: it is gateway wiring, no customer has a
-- question it answers, and it would leak the full price matrix of every
-- currency to anyone with the browser key.
--
-- NEITHER grants UPDATE or DELETE to `authenticated`. A customer who could
-- edit `trial_end` would extend their own trial; one who could delete the row
-- would clear `uq_billing_subscriptions_one_trial_per_user` and take the trial
-- again. service_role keeps UPDATE because the webhook advances the state
-- machine, but not DELETE -- a subscription is cancelled, never erased.
-- ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.billing_gateway_plans  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_subscriptions  ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE schemaname = 'public' AND tablename = 'billing_gateway_plans'
           AND policyname = 'billing_gateway_plans_service_all'
    ) THEN
        CREATE POLICY billing_gateway_plans_service_all
            ON public.billing_gateway_plans
            FOR ALL TO service_role
            USING (true) WITH CHECK (true);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE schemaname = 'public' AND tablename = 'billing_subscriptions'
           AND policyname = 'billing_subscriptions_owner_select'
    ) THEN
        CREATE POLICY billing_subscriptions_owner_select
            ON public.billing_subscriptions
            FOR SELECT TO authenticated
            USING (user_id = auth.uid());
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE schemaname = 'public' AND tablename = 'billing_subscriptions'
           AND policyname = 'billing_subscriptions_service_all'
    ) THEN
        CREATE POLICY billing_subscriptions_service_all
            ON public.billing_subscriptions
            FOR ALL TO service_role
            USING (true) WITH CHECK (true);
    END IF;
END $$;

REVOKE ALL ON public.billing_gateway_plans FROM anon;
REVOKE ALL ON public.billing_gateway_plans FROM authenticated;
REVOKE ALL ON public.billing_gateway_plans FROM service_role;
GRANT SELECT, INSERT, UPDATE ON public.billing_gateway_plans TO service_role;

REVOKE ALL ON public.billing_subscriptions FROM anon;
REVOKE ALL ON public.billing_subscriptions FROM authenticated;
REVOKE ALL ON public.billing_subscriptions FROM service_role;
GRANT SELECT ON public.billing_subscriptions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.billing_subscriptions TO service_role;

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 4 — `profiles`: THE TRIAL AND MANDATE STATE
--
-- These are PLATFORM columns. Migration 033's trigger allow-lists the
-- user-editable columns rather than deny-listing platform ones, so these are
-- rejected from the browser roles automatically and need no new guard -- the
-- same reasoning 037 recorded for the five columns it added.
-- ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.profiles
    -- The cheap gate at checkout. The GUARANTEE is
    -- uq_billing_subscriptions_one_trial_per_user; see the header.
    ADD COLUMN IF NOT EXISTS trial_consumed          boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS trial_started_at        timestamptz,
    -- The live gateway subscription, denormalised from billing_subscriptions so
    -- the entitlement read (`get_plan_context`, one row, every gated request)
    -- does not need a second table.
    ADD COLUMN IF NOT EXISTS gateway_subscription_id text,
    -- Razorpay's mandate/authentication state, for the billing page to say
    -- whether autopay is actually armed. Distinct from subscription_status:
    -- a subscription can be `active` with a `halted` mandate after repeated
    -- debit failures, and a customer needs to be told which.
    ADD COLUMN IF NOT EXISTS autopay_state           text;

COMMENT ON COLUMN public.profiles.trial_consumed IS
    'This account has used its one trial. A cheap pre-check only -- the '
    'enforced rule is uq_billing_subscriptions_one_trial_per_user, because '
    'two concurrent checkouts both read this flag as false.';
COMMENT ON COLUMN public.profiles.gateway_subscription_id IS
    'The live Razorpay Subscription, denormalised from '
    'billing_subscriptions.gateway_subscription_id so the per-request '
    'entitlement read stays a single-row lookup. NULL for a one-time-order '
    'subscriber or a free account.';
COMMENT ON COLUMN public.profiles.autopay_state IS
    'Razorpay mandate state (authenticated / active / halted / cancelled / '
    'paused). Separate from subscription_status because a subscription can be '
    'active while its mandate is halted, and the customer must be told which.';
COMMENT ON COLUMN public.profiles.trial_end_date IS
    'When the trial window closes and the first full debit is attempted. '
    'Declared unused by 037; written from 083 onward.';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.profiles')
           AND conname = 'chk_profiles_gateway_subscription_id_not_blank'
    ) THEN
        ALTER TABLE public.profiles
            ADD CONSTRAINT chk_profiles_gateway_subscription_id_not_blank
            CHECK (gateway_subscription_id IS NULL
                   OR btrim(gateway_subscription_id) <> '');
    END IF;
END $$;

-- The trial-expiry sweep's filter: accounts in a trial whose window has
-- closed. Partial so it stays small -- most profiles are not trialing.
CREATE INDEX IF NOT EXISTS idx_profiles_trial_end
    ON public.profiles (trial_end_date)
    WHERE subscription_status = 'trialing';

-- `core/plan_expiry.py` must now SKIP rows the gateway owns the period for.
-- 037's index has no way to express that, so the predicate is restated with
-- the exclusion -- otherwise the hourly sweep would downgrade every autopay
-- subscriber whose `next_billing_date` has passed but whose mandate is about
-- to charge.
CREATE INDEX IF NOT EXISTS idx_profiles_one_time_period_end
    ON public.profiles (next_billing_date)
    WHERE payment_provider = 'razorpay'
      AND subscription_tier <> 'free'
      AND gateway_subscription_id IS NULL;

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 5 — `billing_invoices`: WHICH KIND OF CHARGE THIS WAS
--
-- The ledger now receives three materially different charges and could not
-- tell them apart. `kind` is what lets the billing page show "₹1 — 10-day
-- trial" instead of a ₹1 line item a customer cannot explain, and what lets
-- the refund path know whether revoking the plan is the right response (a
-- refunded ₹1 trial authentication is not a refunded month).
-- ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.billing_invoices
    ADD COLUMN IF NOT EXISTS kind                    text,
    ADD COLUMN IF NOT EXISTS gateway_subscription_id text;

COMMENT ON COLUMN public.billing_invoices.kind IS
    'one_time | trial_authentication | subscription_cycle. NULL on rows '
    'written before 083 -- honest, rather than back-dating a kind onto a '
    'charge whose nature is not recorded.';
COMMENT ON COLUMN public.billing_invoices.gateway_subscription_id IS
    'The Razorpay Subscription this charge belongs to, or NULL for a '
    'one-time order. Joins the ledger to billing_subscriptions.';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass('public.billing_invoices')
           AND conname = 'chk_billing_invoices_kind'
    ) THEN
        -- NULL admitted on purpose: pre-083 rows have no recorded kind, and
        -- asserting one for them would be a fabrication of exactly the sort
        -- 070 declined for amount_inr.
        ALTER TABLE public.billing_invoices
            ADD CONSTRAINT chk_billing_invoices_kind
            CHECK (kind IS NULL
                   OR kind IN ('one_time', 'trial_authentication',
                               'subscription_cycle'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_billing_invoices_subscription
    ON public.billing_invoices (gateway_subscription_id, created_at DESC)
    WHERE gateway_subscription_id IS NOT NULL;

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 6 — POSTFLIGHT, IN THIS TRANSACTION
--
-- CREATE TABLE / ADD COLUMN IF NOT EXISTS both silently accept a pre-existing
-- object of a DIFFERENT shape, so every property this file claims is read
-- back. The two uniqueness rules are asserted individually because each one is
-- the sole barrier against a specific money defect.
-- ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
    missing      text;
    uid_type     text;
    check_cnt    integer;
    anon_cnt     integer;
    deletable    integer;
BEGIN
    -- 6a. billing_gateway_plans shape
    SELECT string_agg(c, ', ' ORDER BY c) INTO missing
      FROM unnest(ARRAY['gateway', 'plan_key', 'billing_interval', 'currency',
                        'gateway_plan_id', 'amount_minor', 'retired_at']) AS c
     WHERE NOT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'billing_gateway_plans'
            AND column_name = c
     );
    IF missing IS NOT NULL THEN
        RAISE EXCEPTION
            '083 postflight FAILED: billing_gateway_plans is missing '
            'column(s): %. A pre-existing table of another shape was left in '
            'place by CREATE TABLE IF NOT EXISTS.', missing;
    END IF;

    -- 6b. billing_subscriptions shape
    SELECT string_agg(c, ', ' ORDER BY c) INTO missing
      FROM unnest(ARRAY['user_id', 'gateway', 'gateway_subscription_id',
                        'gateway_plan_id', 'plan_key', 'billing_interval',
                        'currency', 'renewal_amount_minor', 'is_trial',
                        'trial_amount_minor', 'trial_end', 'state',
                        'gateway_state', 'last_payment_id', 'notes']) AS c
     WHERE NOT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'billing_subscriptions'
            AND column_name = c
     );
    IF missing IS NOT NULL THEN
        RAISE EXCEPTION
            '083 postflight FAILED: billing_subscriptions is missing '
            'column(s): %.', missing;
    END IF;

    -- user_id must be uuid to join profiles(id). BUG-049's whole subject.
    SELECT data_type INTO uid_type
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'billing_subscriptions'
       AND column_name = 'user_id';
    IF uid_type <> 'uuid' THEN
        RAISE EXCEPTION
            '083 postflight FAILED: billing_subscriptions.user_id is %, not '
            'uuid. It references profiles(id); a text column would make the '
            'authorisation lookup compare incompatible types.', uid_type;
    END IF;

    -- 6c. profiles columns
    SELECT string_agg(c, ', ' ORDER BY c) INTO missing
      FROM unnest(ARRAY['trial_consumed', 'trial_started_at', 'trial_end_date',
                        'gateway_subscription_id', 'autopay_state']) AS c
     WHERE NOT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'profiles'
            AND column_name = c
     );
    IF missing IS NOT NULL THEN
        RAISE EXCEPTION
            '083 postflight FAILED: profiles is missing column(s): %.', missing;
    END IF;

    -- 6d. billing_invoices columns
    SELECT string_agg(c, ', ' ORDER BY c) INTO missing
      FROM unnest(ARRAY['kind', 'gateway_subscription_id']) AS c
     WHERE NOT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'billing_invoices'
            AND column_name = c
     );
    IF missing IS NOT NULL THEN
        RAISE EXCEPTION
            '083 postflight FAILED: billing_invoices is missing column(s): %.',
            missing;
    END IF;

    -- 6e. THE TRIAL UNIQUENESS RULE. Without this index, concurrent checkouts
    -- each register a mandate and the account is debited twice per cycle.
    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'billing_subscriptions'
           AND indexname = 'uq_billing_subscriptions_one_trial_per_user'
    ) THEN
        RAISE EXCEPTION
            '083 postflight FAILED: uq_billing_subscriptions_one_trial_per_user '
            'is absent. profiles.trial_consumed alone does not stop two '
            'concurrent checkouts both taking a trial.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'billing_subscriptions'
           AND indexname = 'uq_billing_subscriptions_one_live_per_user'
    ) THEN
        RAISE EXCEPTION
            '083 postflight FAILED: uq_billing_subscriptions_one_live_per_user '
            'is absent. Without it an account can hold two debiting mandates '
            'for one plan.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'billing_subscriptions'
           AND indexname = 'uq_billing_subscriptions_gateway_id'
    ) THEN
        RAISE EXCEPTION
            '083 postflight FAILED: uq_billing_subscriptions_gateway_id is '
            'absent. The recurring webhook resolves the subscription id to a '
            'user through it, and a duplicate would make that ambiguous on a '
            'path that grants entitlement.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'billing_gateway_plans'
           AND indexname = 'uq_billing_gateway_plans_live'
    ) THEN
        RAISE EXCEPTION
            '083 postflight FAILED: uq_billing_gateway_plans_live is absent. '
            '"Look up, create on miss" is only safe under concurrency with '
            'it.';
    END IF;

    -- 6f. The trial-coherence CHECK, which is what stops a trial existing with
    -- no disclosed debit date.
    SELECT count(*) INTO check_cnt
      FROM pg_constraint
     WHERE conrelid = to_regclass('public.billing_subscriptions')
       AND contype = 'c'
       AND conname IN ('chk_billing_subscriptions_interval',
                       'chk_billing_subscriptions_state',
                       'chk_billing_subscriptions_amounts',
                       'chk_billing_subscriptions_trial_coherent',
                       'chk_billing_subscriptions_ids_not_blank',
                       'chk_billing_subscriptions_currency');
    IF check_cnt <> 6 THEN
        RAISE EXCEPTION
            '083 postflight FAILED: expected 6 CHECK constraints on '
            'billing_subscriptions, found %. chk_..._trial_coherent is the '
            'one that stops a trial existing with no trial_end -- a mandate '
            'with no disclosed debit date.', check_cnt;
    END IF;

    -- 6g. Privilege. Same assertion 069 makes, for the same reason: the
    -- REVOKEs are what retract the substrate's default grant, and if they did
    -- not take effect the browser key reads every customer's mandate.
    SELECT count(*) INTO anon_cnt
      FROM information_schema.role_table_grants
     WHERE table_schema = 'public'
       AND table_name IN ('billing_subscriptions', 'billing_gateway_plans')
       AND grantee = 'anon';
    IF anon_cnt <> 0 THEN
        RAISE EXCEPTION
            '083 postflight FAILED: anon holds % privilege(s) on the billing '
            'subscription tables. Section 3''s REVOKEs are what retract the '
            'substrate default privileges; without them every customer''s '
            'mandate and the full price matrix are readable with the anon key '
            'that ships in the browser.', anon_cnt;
    END IF;

    SELECT count(*) INTO deletable
      FROM information_schema.role_table_grants
     WHERE table_schema = 'public' AND table_name = 'billing_subscriptions'
       AND ((grantee = 'authenticated' AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE'))
         OR (grantee = 'service_role'  AND privilege_type = 'DELETE'));
    IF deletable <> 0 THEN
        RAISE EXCEPTION
            '083 postflight FAILED: % disallowed privilege(s) remain on '
            'billing_subscriptions. A customer who can UPDATE extends their '
            'own trial; one who can DELETE clears the one-trial-per-user '
            'index and takes it again. A subscription is cancelled, never '
            'erased, so service_role gets no DELETE either.', deletable;
    END IF;

    RAISE NOTICE
        '083: trial/autopay schema in place. billing_gateway_plans (Razorpay '
        'Plan registry), billing_subscriptions (mandate ledger, one trial and '
        'one live mandate per account), profiles.{trial_consumed, '
        'trial_started_at, gateway_subscription_id, autopay_state}, '
        'billing_invoices.{kind, gateway_subscription_id}. No gateway plan is '
        'pre-created: the registry fills lazily on first checkout.';
END $$;
