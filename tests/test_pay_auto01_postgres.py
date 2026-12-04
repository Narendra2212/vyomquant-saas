"""PAY-AUTO-01 -- automated payout SQL (migration 085), proven against a real PostgreSQL.

Properties under test:
  * a payout can be claimed for sending once, never twice;
  * a successful send marks the payout completed with the bank reference and, for
    referrals, moves the money to paid_balance;
  * a failed send rejects the payout and returns the money (referral wallet re-credit,
    creator claims freed);
  * finishing is idempotent;
  * nobody can settle a payout by hand while a dispatch for it is in flight;
  * the weekly referral sweep pays approved balance minus commissions still inside the
    hold period, only for users with payout details, and respects the minimum;
  * browser roles cannot call any of the new functions or read the new tables.

Gated on AERORA_TEST_DATABASE_URL naming PostgreSQL. A SKIP here is NOT a pass.
"""

from __future__ import annotations

import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest

_PG_URL = os.environ.get("AERORA_TEST_DATABASE_URL", "")
pg_only = pytest.mark.skipif(
    not _PG_URL.startswith("postgres"),
    reason="requires PostgreSQL: set AERORA_TEST_DATABASE_URL. A SKIP here is NOT a pass.",
)


def _conn(autocommit: bool = True):
    import psycopg2

    c = psycopg2.connect(_PG_URL)
    c.autocommit = autocommit
    return c


import contextlib


@contextlib.contextmanager
def _cursor():
    c = _conn()
    try:
        with c.cursor() as cur:
            yield cur
    finally:
        c.close()


def _user(cur) -> str:
    uid = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s)",
                (uid, f"payauto-{uid[:8]}@example.invalid"))
    cur.execute("INSERT INTO public.profiles (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
    return uid


def _beneficiary(cur, uid: str, changed_days_ago: int = 5) -> None:
    cur.execute(
        "INSERT INTO public.payout_beneficiaries (user_id, method, account_holder_name, vpa, "
        "details_changed_at) VALUES (%s, 'vpa', 'Test Holder', 'test@upi', now() - %s * interval '1 day')",
        (uid, changed_days_ago))


def _creator_payout(cur, owner: str, amount_minor: int = 175770, currency: str = "INR") -> str:
    cur.execute(
        "INSERT INTO public.marketplace_creator_payouts (owner_id, amount_minor, currency, "
        "period_start, period_end) VALUES (%s, %s, %s, now() - interval '7 days', now()) RETURNING id",
        (owner, amount_minor, currency))
    return str(cur.fetchone()[0])


def _referral_wallet(cur, uid: str, approved: float, currency: str = "INR") -> None:
    cur.execute(
        "INSERT INTO public.referral_wallets (user_id, currency, approved_balance, lifetime_earnings) "
        "VALUES (%s, %s, %s, %s)", (uid, currency, approved, approved))


def _referral_payout(cur, uid: str, amount: float) -> str:
    cur.execute(
        "SELECT public.create_referral_payout_request_ccy__impl(%s, %s, 'INR', 'razorpayx_vpa', "
        "'{\"automatic\": true}'::jsonb)", (uid, amount))
    return cur.fetchone()[0]["id"]


def _claim(cur, kind: str, payout_id: str):
    # FROM-clause call: `(fn()).*` would evaluate the function once per column.
    cur.execute("SELECT * FROM public.payout_dispatch_claim(%s, %s)", (kind, payout_id))
    row = cur.fetchone()
    cols = [d[0] for d in cur.description]
    rec = dict(zip(cols, row))
    return rec if rec.get("id") else None


@pg_only
def test_creator_payout_claimed_once_then_processed_with_utr():
    with _cursor() as cur:
        owner = _user(cur)
        pid = _creator_payout(cur, owner)
        d = _claim(cur, "creator", pid)
        assert d and d["status"] == "queued" and d["amount_minor"] == 175770
        assert _claim(cur, "creator", pid) is None, "second claim must not create another dispatch"

        cur.execute("SELECT (public.payout_dispatch_mark_sent(%s, 'pout_A1', 'processing')).status", (d["id"],))
        assert cur.fetchone()[0] == "sent"
        cur.execute("SELECT (public.payout_dispatch_finish(%s, 'processed', 'UTR123', NULL, 'processed')).status",
                    (d["id"],))
        assert cur.fetchone()[0] == "processed"
        cur.execute("SELECT status, reference FROM public.marketplace_creator_payouts WHERE id = %s", (pid,))
        assert cur.fetchone() == ("completed", "UTR123")
        # idempotent
        cur.execute("SELECT (public.payout_dispatch_finish(%s, 'failed', NULL, 'late duplicate')).status",
                    (d["id"],))
        assert cur.fetchone()[0] == "processed"
        cur.execute("SELECT status FROM public.marketplace_creator_payouts WHERE id = %s", (pid,))
        assert cur.fetchone()[0] == "completed"


@pg_only
def test_referral_failure_returns_money_to_wallet():
    with _cursor() as cur:
        uid = _user(cur)
        _referral_wallet(cur, uid, 500)
        pid = _referral_payout(cur, uid, 300)
        cur.execute("SELECT approved_balance FROM public.referral_wallets WHERE user_id=%s AND currency='INR'", (uid,))
        assert float(cur.fetchone()[0]) == 200

        d = _claim(cur, "referral", pid)
        assert d and d["amount_minor"] == 30000
        cur.execute("SELECT status FROM public.referral_payouts WHERE id=%s", (pid,))
        assert cur.fetchone()[0] == "processing"

        cur.execute("SELECT (public.payout_dispatch_finish(%s, 'failed', NULL, 'Invalid VPA')).status", (d["id"],))
        assert cur.fetchone()[0] == "failed"
        cur.execute("SELECT status FROM public.referral_payouts WHERE id=%s", (pid,))
        assert cur.fetchone()[0] == "rejected"
        cur.execute("SELECT approved_balance, paid_balance FROM public.referral_wallets "
                    "WHERE user_id=%s AND currency='INR'", (uid,))
        approved, paid = cur.fetchone()
        assert float(approved) == 500 and float(paid) == 0


@pg_only
def test_referral_success_moves_money_to_paid():
    with _cursor() as cur:
        uid = _user(cur)
        _referral_wallet(cur, uid, 300)
        pid = _referral_payout(cur, uid, 300)
        d = _claim(cur, "referral", pid)
        cur.execute("SELECT public.payout_dispatch_finish(%s, 'processed', 'UTR9')", (d["id"],))
        cur.execute("SELECT approved_balance, paid_balance FROM public.referral_wallets "
                    "WHERE user_id=%s AND currency='INR'", (uid,))
        approved, paid = cur.fetchone()
        assert float(approved) == 0 and float(paid) == 300
        cur.execute("SELECT status, payout_details->>'settlement_reference' FROM public.referral_payouts WHERE id=%s",
                    (pid,))
        assert cur.fetchone() == ("completed", "UTR9")


@pg_only
def test_manual_settle_refused_while_dispatch_in_flight():
    import psycopg2

    with _cursor() as cur:
        owner = _user(cur)
        pid = _creator_payout(cur, owner)
        d = _claim(cur, "creator", pid)
        with pytest.raises(psycopg2.Error) as exc:
            cur.execute("SELECT public.settle_creator_payout(%s, 'completed', 'MANUAL-1')", (pid,))
        assert exc.value.pgcode == "PY005"

        uid = _user(cur)
        _referral_wallet(cur, uid, 100)
        rpid = _referral_payout(cur, uid, 100)
        _claim(cur, "referral", rpid)
        with pytest.raises(psycopg2.Error) as exc:
            cur.execute("SELECT public.settle_referral_payout(%s, 'rejected', NULL, 'manual')", (rpid,))
        assert exc.value.pgcode == "PY005"

        # once the dispatch finishes, the payout is terminal and the normal 409 applies
        cur.execute("SELECT public.payout_dispatch_finish(%s, 'failed', NULL, 'x')", (d["id"],))
        with pytest.raises(psycopg2.Error) as exc:
            cur.execute("SELECT public.settle_creator_payout(%s, 'completed', 'MANUAL-2')", (pid,))
        assert exc.value.pgcode == "PY004"


@pg_only
def test_manual_settle_before_claim_blocks_claim():
    with _cursor() as cur:
        owner = _user(cur)
        pid = _creator_payout(cur, owner)
        cur.execute("SELECT public.settle_creator_payout(%s, 'completed', 'BANK-REF')", (pid,))
        assert _claim(cur, "creator", pid) is None


@pg_only
def test_referral_sweep_respects_hold_minimum_and_details():
    with _cursor() as cur:
        currency = "INR"
        with_details = _user(cur)
        no_details = _user(cur)
        tiny = _user(cur)
        referred = _user(cur)
        for u in (with_details, no_details, tiny):
            _referral_wallet(cur, u, 0, currency)
        _beneficiary(cur, with_details)
        _beneficiary(cur, tiny)

        def commission(referrer, amount, days_ago):
            cur.execute(
                "INSERT INTO public.referral_commissions (referrer_id, referred_id, payment_id, "
                "subscription_tier, currency, payment_amount, commission_rate, commission_amount, "
                "status, created_at) VALUES (%s, %s, %s, 'trader', %s, %s, 0.2, %s, 'approved', "
                "now() - %s * interval '1 day')",
                (referrer, referred, f"pay_{uuid.uuid4().hex[:12]}", currency, amount * 5, amount, days_ago))
            cur.execute("UPDATE public.referral_wallets SET approved_balance = approved_balance + %s "
                        "WHERE user_id=%s AND currency=%s", (amount, referrer, currency))

        commission(with_details, 400, 20)   # old enough
        commission(with_details, 99.8, 2)   # still in the 14-day hold
        commission(no_details, 400, 20)
        commission(tiny, 50, 20)

        cur.execute("SELECT public.create_referral_auto_payouts('INR', 14, 100)")
        created = [r[0] for r in cur.fetchall()]
        mine = [r for r in created if r["user_id"] in (with_details, no_details, tiny)]
        assert len(mine) == 1
        assert mine[0]["user_id"] == with_details and float(mine[0]["amount"]) == 400
        assert mine[0]["payout_method"] == "razorpayx_vpa"
        cur.execute("SELECT approved_balance FROM public.referral_wallets WHERE user_id=%s AND currency='INR'",
                    (with_details,))
        assert float(cur.fetchone()[0]) == pytest.approx(99.8)


@pg_only
def test_browser_roles_cannot_touch_payout_objects():
    import psycopg2

    with _cursor() as cur:
        for role in ("anon", "authenticated"):
            for stmt in (
                "SELECT * FROM public.payout_beneficiaries",
                "SELECT * FROM public.payout_dispatches",
                "SELECT * FROM public.payout_settings",
                "SELECT * FROM public.payout_approvals",
                f"SELECT public.payout_dispatch_claim('creator', '{uuid.uuid4()}')",
                f"SELECT public.payout_dispatch_finish('{uuid.uuid4()}', 'processed', 'x')",
                "SELECT public.create_referral_auto_payouts('INR', 0, 0)",
            ):
                cur.execute("BEGIN")
                cur.execute(f"SET LOCAL ROLE {role}")
                with pytest.raises(psycopg2.Error) as exc:
                    cur.execute(stmt)
                assert exc.value.pgcode == "42501", (role, stmt, exc.value.pgcode)
                cur.execute("ROLLBACK")


@pg_only
def test_settings_singleton_defaults_off():
    with _cursor() as cur:
        cur.execute("SELECT auto_enabled, hold_days FROM public.payout_settings WHERE id = 1")
        assert cur.fetchone() == (False, 14)


@pg_only
def test_non_inr_claim_needs_a_rate_and_locks_it():
    import psycopg2

    with _cursor() as cur:
        owner = _user(cur)
        pid = _creator_payout(cur, owner, amount_minor=1757, currency="USD")
        with pytest.raises(psycopg2.Error) as exc:
            cur.execute("SELECT * FROM public.payout_dispatch_claim('creator', %s)", (pid,))
        assert exc.value.pgcode == "PY006", "a USD payout is never claimed without an INR rate"
        cur.execute("SELECT * FROM public.payout_dispatch_claim('creator', %s, 84.1234567890, 'test_feed', "
                    "'2026-12-01T12:00:00Z')", (pid,))
        rec = dict(zip([d[0] for d in cur.description], cur.fetchone()))
        assert rec["amount_minor"] == 147804 and rec["currency"] == "INR"          # floored to the paisa
        assert float(rec["source_amount"]) == 17.57 and rec["source_currency"] == "USD"
        cur.execute("SELECT public.payout_dispatch_finish(%s, 'processed', 'UTR-FX')", (rec["id"],))
        cur.execute("SELECT status, currency, amount_minor FROM public.marketplace_creator_payouts WHERE id=%s",
                    (pid,))
        assert cur.fetchone() == ("completed", "USD", 1757)


@pg_only
def test_inr_claim_ignores_a_stray_rate():
    with _cursor() as cur:
        owner = _user(cur)
        pid = _creator_payout(cur, owner, amount_minor=50000)
        cur.execute("SELECT * FROM public.payout_dispatch_claim('creator', %s, 2, 'x', now())", (pid,))
        rec = dict(zip([d[0] for d in cur.description], cur.fetchone()))
        assert rec["amount_minor"] == 50000 and rec["fx_rate"] is None
