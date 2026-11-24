-- ============================================================================
-- rollback/083_bill_trial01_rollback.sql
--
-- Reverses 083_bill_trial01_trial_autopay_subscriptions.sql.
--
-- READ THIS BEFORE RUNNING IT. THIS ROLLBACK CAN LEAVE MONEY BEING COLLECTED
-- WITH NO RECORD OF WHO IT BELONGS TO.
-- ---------------------------------------------------------------------------
-- `public.billing_subscriptions` is not a cache and not an audit trail. It is
-- the AUTHORISATION RECORD for every recurring webhook: the handler resolves
-- `gateway_subscription_id -> (user_id, plan_key)` through it, and refuses any
-- subscription id it cannot find. Razorpay knows nothing about this table and
-- will keep debiting every mandate that has been authenticated, on schedule,
-- whether or not the table exists.
--
-- So dropping it produces this, immediately:
--
--   * every live mandate keeps charging customers;
--   * every `subscription.charged` webhook is REFUSED, because the handler
--     cannot identify the subscriber;
--   * no `billing_invoices` row is filed for those charges, so the billing
--     page shows the customer nothing for money that left their account;
--   * no entitlement is extended, so a paying subscriber's plan lapses at the
--     end of the period they last had recorded, while still being billed;
--   * `uq_billing_subscriptions_one_trial_per_user` goes with the table, so
--     every account can take the ₹1 trial again.
--
-- That is a charge-without-delivery across the whole subscriber base, which is
-- the single most expensive failure this billing system has. It is the same
-- class of defect the 070 header describes, at a larger scale.
--
-- CANCEL THE MANDATES AT THE GATEWAY FIRST, OR DO NOT RUN THIS.
-- There is no way to do that from SQL. Either cancel them from the Razorpay
-- Dashboard (Subscriptions -> filter active -> cancel), or run the application
-- path that does it, and only then roll the schema back. To enumerate what has
-- to be cancelled, take this copy BEFORE dropping anything -- it is also the
-- only way to reconstruct the table afterwards:
--
--     \copy (SELECT id, user_id, gateway, gateway_subscription_id,
--                   gateway_plan_id, plan_key, billing_interval, currency,
--                   renewal_amount_minor, is_trial, trial_amount_minor,
--                   trial_end, state, gateway_state, created_at,
--                   authenticated_at, activated_at, cancelled_at, ended_at,
--                   last_payment_id, last_charged_at, notes
--              FROM public.billing_subscriptions ORDER BY created_at)
--       TO 'billing_subscriptions_backup.csv' WITH CSV HEADER
--
--     \copy (SELECT * FROM public.billing_gateway_plans ORDER BY created_at)
--       TO 'billing_gateway_plans_backup.csv' WITH CSV HEADER
--
-- `billing_gateway_plans` is less dangerous but not free: the Razorpay Plan
-- objects it maps continue to exist at the gateway, unreferenced. Re-running
-- 083 and letting the registry refill will CREATE DUPLICATES of all of them.
-- Restore from the copy above rather than letting it refill.
--
-- THE `profiles` AND `billing_invoices` COLUMNS ARE DROPPED LAST AND COST THE
-- LEAST, but `trial_consumed` is the flag that stops a second trial, and
-- `billing_invoices.kind` is what distinguishes a ₹1 trial authentication from
-- a full cycle charge in the customer's own billing history. Dropping `kind`
-- does not corrupt the amounts; it makes a ₹1 line item unexplainable.
--
-- Only roll this back if 083 itself is implicated in an incident. If the
-- concern is one index or one constraint, drop that object rather than running
-- this file.
-- ============================================================================

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 0 — REFUSE IF MANDATES ARE STILL LIVE
--
-- A guard rather than a courtesy. The failure this file causes is silent and
-- expensive, and the operator running it has no other signal that money is
-- still moving. Set `bill_trial01.force_rollback = 'on'` to proceed anyway --
-- which is the explicit acknowledgement that the mandates have been cancelled
-- at Razorpay, or that losing them is accepted.
--
--     SET LOCAL bill_trial01.force_rollback = 'on';
-- ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
    live_cnt integer := 0;
    forced   text;
BEGIN
    IF to_regclass('public.billing_subscriptions') IS NULL THEN
        RAISE NOTICE '083 rollback: billing_subscriptions is already absent.';
        RETURN;
    END IF;

    EXECUTE $q$
        SELECT count(*) FROM public.billing_subscriptions
         WHERE state IN ('created', 'trialing', 'active', 'past_due',
                         'halted', 'paused')
    $q$ INTO live_cnt;

    forced := coalesce(current_setting('bill_trial01.force_rollback', true), 'off');

    IF live_cnt > 0 AND forced <> 'on' THEN
        RAISE EXCEPTION
            '083 rollback REFUSED: % subscription(s) can still debit a '
            'customer. Razorpay does not know this table exists and will keep '
            'charging them; dropping it means those charges arrive with no '
            'way to identify the subscriber, so no invoice is filed and no '
            'entitlement is extended. Cancel the mandates at the gateway '
            'first. To proceed regardless: '
            'SET LOCAL bill_trial01.force_rollback = ''on'';', live_cnt;
    END IF;

    IF live_cnt > 0 THEN
        RAISE WARNING
            '083 rollback: proceeding with % live mandate(s) on explicit '
            'override. Those customers will continue to be charged with '
            'nothing recorded.', live_cnt;
    END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 1 — `billing_invoices` additions
-- ─────────────────────────────────────────────────────────────────────────
DROP INDEX IF EXISTS public.idx_billing_invoices_subscription;

ALTER TABLE public.billing_invoices
    DROP CONSTRAINT IF EXISTS chk_billing_invoices_kind;

ALTER TABLE public.billing_invoices
    DROP COLUMN IF EXISTS kind,
    DROP COLUMN IF EXISTS gateway_subscription_id;

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 2 — `profiles` additions
--
-- `trial_end_date` is NOT dropped: migration 037 declared it, not this file.
-- Dropping it here would reverse a change 083 never made and would break
-- 037's own postflight.
-- ─────────────────────────────────────────────────────────────────────────
DROP INDEX IF EXISTS public.idx_profiles_trial_end;
DROP INDEX IF EXISTS public.idx_profiles_one_time_period_end;

ALTER TABLE public.profiles
    DROP CONSTRAINT IF EXISTS chk_profiles_gateway_subscription_id_not_blank;

ALTER TABLE public.profiles
    DROP COLUMN IF EXISTS trial_consumed,
    DROP COLUMN IF EXISTS trial_started_at,
    DROP COLUMN IF EXISTS gateway_subscription_id,
    DROP COLUMN IF EXISTS autopay_state;

-- The comment 083 added to a column it did not create is reverted to 037's
-- state, which recorded no comment at all.
COMMENT ON COLUMN public.profiles.trial_end_date IS NULL;

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 3 — THE TWO TABLES
--
-- Policies and indexes go with the table; named here so the reversal is
-- auditable rather than implicit, as 070's rollback does.
-- ─────────────────────────────────────────────────────────────────────────
DROP INDEX IF EXISTS public.idx_billing_subscriptions_trial_end;
DROP INDEX IF EXISTS public.idx_billing_subscriptions_user_created;
DROP INDEX IF EXISTS public.uq_billing_subscriptions_one_live_per_user;
DROP INDEX IF EXISTS public.uq_billing_subscriptions_one_trial_per_user;
DROP INDEX IF EXISTS public.uq_billing_subscriptions_gateway_id;

DROP POLICY IF EXISTS billing_subscriptions_owner_select ON public.billing_subscriptions;
DROP POLICY IF EXISTS billing_subscriptions_service_all  ON public.billing_subscriptions;
DROP POLICY IF EXISTS billing_gateway_plans_service_all  ON public.billing_gateway_plans;

-- billing_subscriptions first: nothing references it, and dropping it before
-- the plan registry keeps the order readable.
DROP TABLE IF EXISTS public.billing_subscriptions;

DROP INDEX IF EXISTS public.uq_billing_gateway_plans_gateway_plan_id;
DROP INDEX IF EXISTS public.uq_billing_gateway_plans_live;

DROP TABLE IF EXISTS public.billing_gateway_plans;

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 4 — POSTFLIGHT
-- ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
    remaining text;
BEGIN
    SELECT string_agg(t, ', ' ORDER BY t) INTO remaining
      FROM unnest(ARRAY['billing_subscriptions', 'billing_gateway_plans']) AS t
     WHERE to_regclass('public.' || t) IS NOT NULL;
    IF remaining IS NOT NULL THEN
        RAISE EXCEPTION '083 rollback: table(s) still present: %.', remaining;
    END IF;

    SELECT string_agg(column_name, ', ' ORDER BY column_name) INTO remaining
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'profiles'
       AND column_name IN ('trial_consumed', 'trial_started_at',
                           'gateway_subscription_id', 'autopay_state');
    IF remaining IS NOT NULL THEN
        RAISE EXCEPTION
            '083 rollback: profiles column(s) still present: %.', remaining;
    END IF;

    SELECT string_agg(column_name, ', ' ORDER BY column_name) INTO remaining
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'billing_invoices'
       AND column_name IN ('kind', 'gateway_subscription_id');
    IF remaining IS NOT NULL THEN
        RAISE EXCEPTION
            '083 rollback: billing_invoices column(s) still present: %.',
            remaining;
    END IF;

    RAISE NOTICE
        '083 rollback complete. The trial and autopay schema is gone. Any '
        'mandate still authenticated at Razorpay now charges customers with '
        'no record of who they are -- this is the pre-083 state, not a '
        'neutral undo. Restore billing_subscriptions and '
        'billing_gateway_plans from the CSV copies before re-running 083, or '
        'the registry will create duplicate Razorpay Plan objects.';
END $$;
