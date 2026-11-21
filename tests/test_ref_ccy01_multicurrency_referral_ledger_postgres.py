"""REF-CCY-01 -- referral commissions accrue, are held and are paid out in the payment's
own currency (migration 081). Runs on the PostgreSQL lane only.

Production 2026-11-21: the owner's ₹499 Razorpay checkout produced a referral obligation
with commission NULL ("LEDGER_IS_USD_ONLY"), nothing ever credited a wallet, and payouts
read a wallet column nothing wrote. Every payment on the platform is Razorpay, so no
referrer could ever be paid. Owner decision: support every currency the platform accepts.
"""
from __future__ import annotations

import os
import uuid
from decimal import Decimal

import pytest

TEST_DATABASE_URL = os.environ.get("AERORA_TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(
    not TEST_DATABASE_URL.startswith("postgres"),
    reason="needs the PostgreSQL lane (AERORA_TEST_DATABASE_URL)",
)
psycopg2 = pytest.importorskip("psycopg2")


@pytest.fixture
def cur():
    conn = psycopg2.connect(TEST_DATABASE_URL, connect_timeout=10)
    conn.autocommit = False
    c = conn.cursor()
    try:
        yield c
    finally:
        conn.rollback()
        conn.close()


def _pair(cur):
    referrer, referred = str(uuid.uuid4()), str(uuid.uuid4())
    for ident in (referrer, referred):
        cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s)",
                    (ident, f"refccy-{ident[:8]}@example.invalid"))
        cur.execute("INSERT INTO public.profiles (id) VALUES (%s)", (ident,))
    cur.execute(
        "INSERT INTO public.referral_codes (user_id, code) VALUES (%s, %s) "
        "ON CONFLICT (user_id) DO UPDATE SET code = public.referral_codes.code RETURNING id",
        (referrer, f"CCY{referrer[:9].upper()}"))
    code_id = cur.fetchone()[0]
    cur.execute(
        "INSERT INTO public.referral_relationships (referrer_id, referred_id, referral_code_id, status) "
        "VALUES (%s, %s, %s, 'pending')", (referrer, referred, code_id))
    return referrer, referred


def _accrue(cur, referred, payment_id, amount, currency, provider="razorpay"):
    cur.execute(
        "SELECT public.record_referral_obligation(%s, %s, %s, %s, %s, 'starter', 'PAYMENT', '{}'::jsonb)",
        (provider, payment_id, referred, amount, currency))
    return cur.fetchone()[0]


def _wallet(cur, user, currency):
    cur.execute(
        "SELECT approved_balance, paid_balance, lifetime_earnings FROM public.referral_wallets "
        "WHERE user_id = %s AND currency = %s", (user, currency))
    return cur.fetchone()


def test_an_inr_payment_earns_an_inr_commission(cur):
    referrer, referred = _pair(cur)
    pid = f"pay_{uuid.uuid4().hex[:12]}"

    assert _accrue(cur, referred, pid, "499.00", "INR") is not None

    cur.execute("SELECT status, commission_amount, currency FROM public.referral_obligations "
                "WHERE provider_payment_id = %s", (pid,))
    assert cur.fetchone() == ("payable", Decimal("99.80"), "INR")
    cur.execute("SELECT currency, payment_amount, commission_amount, status, payment_amount_usd "
                "FROM public.referral_commissions WHERE payment_id = %s", (pid,))
    assert cur.fetchone() == ("INR", Decimal("499.00"), Decimal("99.80"), "approved", None)
    assert _wallet(cur, referrer, "INR") == (Decimal("99.80"), Decimal("0"), Decimal("99.80"))
    cur.execute("SELECT status FROM public.referral_relationships WHERE referred_id = %s", (referred,))
    assert cur.fetchone()[0] == "active"


def test_each_currency_gets_its_own_wallet_and_nothing_is_summed(cur):
    referrer, referred = _pair(cur)
    _accrue(cur, referred, f"pay_{uuid.uuid4().hex[:12]}", "499.00", "INR")
    _accrue(cur, referred, f"cs_{uuid.uuid4().hex[:12]}", "12.00", "USD", provider="stripe")

    cur.execute("SELECT currency, approved_balance FROM public.referral_wallets "
                "WHERE user_id = %s ORDER BY currency", (referrer,))
    assert cur.fetchall() == [("INR", Decimal("99.80")), ("USD", Decimal("2.40"))]


def test_a_redelivered_payment_credits_once(cur):
    referrer, referred = _pair(cur)
    pid = f"pay_{uuid.uuid4().hex[:12]}"
    _accrue(cur, referred, pid, "499.00", "INR")
    assert _accrue(cur, referred, pid, "499.00", "INR") is None
    assert _wallet(cur, referrer, "INR")[0] == Decimal("99.80")


def test_no_relationship_is_refused_and_credits_nothing(cur):
    _, _ = _pair(cur)
    stranger = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s)", (stranger, f"s-{stranger[:8]}@example.invalid"))
    cur.execute("INSERT INTO public.profiles (id) VALUES (%s)", (stranger,))
    pid = f"pay_{uuid.uuid4().hex[:12]}"
    _accrue(cur, stranger, pid, "499.00", "INR")
    cur.execute("SELECT status, commission_amount FROM public.referral_obligations WHERE provider_payment_id = %s", (pid,))
    assert cur.fetchone() == ("refused", None)
    cur.execute("SELECT count(*) FROM public.referral_commissions WHERE payment_id = %s", (pid,))
    assert cur.fetchone()[0] == 0


def test_a_payout_debits_only_its_own_currency_and_settles(cur):
    referrer, referred = _pair(cur)
    _accrue(cur, referred, f"pay_{uuid.uuid4().hex[:12]}", "5000.00", "INR")   # ₹1000 commission
    _accrue(cur, referred, f"cs_{uuid.uuid4().hex[:12]}", "50.00", "USD", provider="stripe")

    cur.execute("SELECT public.create_referral_payout_request_ccy__impl(%s, 600, 'INR', 'upi', '{}'::jsonb)",
                (referrer,))
    payout = cur.fetchone()[0]
    assert payout["currency"] == "INR" and Decimal(str(payout["amount"])) == Decimal("600")
    assert _wallet(cur, referrer, "INR")[0] == Decimal("400.00")
    assert _wallet(cur, referrer, "USD")[0] == Decimal("10.00")      # untouched

    with pytest.raises(psycopg2.Error, match="insufficient approved INR balance"):
        cur.execute("SAVEPOINT s1")
        cur.execute("SELECT public.create_referral_payout_request_ccy__impl(%s, 401, 'INR', 'upi', '{}'::jsonb)",
                    (referrer,))
    cur.execute("ROLLBACK TO SAVEPOINT s1")

    cur.execute("SELECT public.settle_referral_payout(%s, 'completed', 'UTR123', NULL)", (payout["id"],))
    assert _wallet(cur, referrer, "INR") == (Decimal("400.00"), Decimal("600.00"), Decimal("1000.00"))


def test_a_rejected_payout_is_recredited_in_its_currency(cur):
    referrer, referred = _pair(cur)
    _accrue(cur, referred, f"pay_{uuid.uuid4().hex[:12]}", "5000.00", "INR")
    cur.execute("SELECT public.create_referral_payout_request_ccy__impl(%s, 1000, 'INR', 'upi', '{}'::jsonb)",
                (referrer,))
    payout = cur.fetchone()[0]
    cur.execute("SELECT public.settle_referral_payout(%s, 'rejected', NULL, 'bad details')", (payout["id"],))
    assert _wallet(cur, referrer, "INR")[0] == Decimal("1000.00")


def test_a_refund_reverses_the_commission_once(cur):
    referrer, referred = _pair(cur)
    pid = f"pay_{uuid.uuid4().hex[:12]}"
    _accrue(cur, referred, pid, "499.00", "INR")

    cur.execute("SELECT public.reverse_referral_commission(%s, 'refund.processed')", (pid,))
    assert cur.fetchone()[0] is True
    cur.execute("SELECT public.reverse_referral_obligation('razorpay', %s, 'refund.processed')", (pid,))
    assert _wallet(cur, referrer, "INR") == (Decimal("0.00"), Decimal("0"), Decimal("0.00"))
    cur.execute("SELECT status FROM public.referral_commissions WHERE payment_id = %s", (pid,))
    assert cur.fetchone()[0] == "reversed"


def test_a_stored_amounts_currency_cannot_be_relabelled(cur):
    referrer, referred = _pair(cur)
    pid = f"pay_{uuid.uuid4().hex[:12]}"
    _accrue(cur, referred, pid, "499.00", "INR")
    for table, where in (("referral_commissions", "payment_id = %s"),
                         ("referral_wallets", "user_id = %s")):
        cur.execute("SAVEPOINT r")
        with pytest.raises(psycopg2.Error, match="currency cannot be changed"):
            cur.execute(f"UPDATE public.{table} SET currency = 'USD' WHERE {where}",
                        (pid if table == "referral_commissions" else referrer,))
        cur.execute("ROLLBACK TO SAVEPOINT r")


def test_the_usd_entry_point_still_works_and_shares_the_one_path(cur):
    referrer, referred = _pair(cur)
    pid = f"legacy_{uuid.uuid4().hex[:12]}"
    cur.execute("SELECT public.process_referral_commission(%s, %s, 'pro', 100)", (referred, pid))
    assert cur.fetchone()[0] is not None
    assert _wallet(cur, referrer, "USD")[0] == Decimal("20.00")
