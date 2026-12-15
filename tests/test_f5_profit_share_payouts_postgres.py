"""F5 / migration 091: paid copy-trading profit share is paid out to the seller by the
weekly creator payout, against a real PostgreSQL.

Proves, on the real functions:
  * a paid statement's seller share joins the seller's INR creator payout, together
    with any INR marketplace earnings, and is claimed in the same transaction;
  * a second sweep pays nothing twice;
  * a rejected payout frees the statement again (next sweep pays it);
  * test-mode, due and pending statements are never paid out;
  * a paid statement without a seller share cannot be stored.

Gated on AERORA_TEST_DATABASE_URL naming PostgreSQL. A SKIP here is NOT a pass.
"""

from __future__ import annotations

import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest

_PG_URL = os.environ.get("AERORA_TEST_DATABASE_URL", "")

pytestmark = pytest.mark.skipif(
    not _PG_URL.startswith(("postgres://", "postgresql://")),
    reason="requires PostgreSQL: set AERORA_TEST_DATABASE_URL to a postgres DSN. A SKIP is not a pass.",
)


def _conn():
    import psycopg2

    c = psycopg2.connect(_PG_URL)
    c.autocommit = True
    return c


def _user(cur, label):
    ident = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s)", (ident, f"f5pay-{label}-{ident[:8]}@example.invalid"))
    cur.execute("INSERT INTO public.profiles (id) VALUES (%s) ON CONFLICT DO NOTHING", (ident,))
    return ident


def _follow(cur, follower, seller):
    cur.execute(
        "INSERT INTO public.copy_follows (follower_id, leader_user_id, library_id, leader_strategy_id, "
        " follower_strategy_id, symbol, pricing_model, profit_share_pct) "
        "VALUES (%s, %s, %s, %s, %s, 'BTC/USDT', 'profit_share', 20) RETURNING id",
        (follower, seller, str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())),
    )
    return cur.fetchone()[0]


def _statement(cur, follow_id, follower, seller, *, status="paid", amount_minor=85500, period="2026-02-01"):
    paid = status == "paid"
    seller_share = (amount_minor * 90) // 100 if paid else None
    fee = amount_minor - seller_share if paid else None
    billed = status != "test"
    cur.execute(
        "INSERT INTO public.copy_profit_statements (follow_id, follower_id, seller_id, period_start, period_end, "
        " realised_pnl, hwm_before, hwm_after, chargeable_profit, share_pct, fee_amount, test_mode, status, "
        " amount_minor, charge_currency, fx_rate, provider_order_id, provider_payment_id, paid_at, "
        " seller_share_minor, platform_fee_minor) "
        "VALUES (%s, %s, %s, %s, %s, 50, 0, 50, 50, 20, 10, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id",
        (
            follow_id, follower, seller, period, period, not billed, status,
            amount_minor if billed else None, "INR" if billed else None, 85.5 if billed else None,
            f"order_{uuid.uuid4().hex[:12]}" if billed else None,
            f"pay_{uuid.uuid4().hex[:12]}" if paid else None,
            datetime.now(timezone.utc) if paid else None,
            seller_share, fee,
        ),
    )
    return cur.fetchone()[0]


def _create(cur, owner):
    end = datetime.now(timezone.utc)
    cur.execute(
        "SELECT id, amount_minor, currency FROM public.create_creator_payout(%s, %s, %s)",
        (owner, end - timedelta(days=7), end),
    )
    return cur.fetchall()


@pytest.fixture
def parties():
    conn = _conn()
    with conn.cursor() as cur:
        follower, seller = _user(cur, "follower"), _user(cur, "seller")
        follow_id = _follow(cur, follower, seller)
    yield conn, follower, seller, follow_id
    with conn.cursor() as cur:
        cur.execute("DELETE FROM public.marketplace_creator_payouts WHERE owner_id = %s", (seller,))
        cur.execute("DELETE FROM public.copy_profit_statements WHERE seller_id = %s", (seller,))
        cur.execute("DELETE FROM public.copy_follows WHERE leader_user_id = %s", (seller,))
    conn.close()


def test_a_paid_statement_is_paid_out_once(parties):
    conn, follower, seller, follow_id = parties
    with conn.cursor() as cur:
        stmt = _statement(cur, follow_id, follower, seller)
        payouts = _create(cur, seller)
        assert [(p[1], p[2]) for p in payouts] == [(76950, "INR")]
        cur.execute("SELECT payout_id FROM public.copy_profit_payout_claims WHERE statement_id = %s", (stmt,))
        assert cur.fetchone()[0] == payouts[0][0]
        assert _create(cur, seller) == []


def test_a_rejected_payout_frees_the_statement(parties):
    conn, follower, seller, follow_id = parties
    with conn.cursor() as cur:
        _statement(cur, follow_id, follower, seller)
        (payout_id, amount, _ccy), = _create(cur, seller)
        cur.execute("SELECT public.settle_creator_payout(%s, 'rejected', NULL, 'bank refused')", (payout_id,))
        again = _create(cur, seller)
        assert [(p[1], p[2]) for p in again] == [(amount, "INR")]
        assert again[0][0] != payout_id


def test_a_completed_payout_keeps_the_statement_claimed(parties):
    conn, follower, seller, follow_id = parties
    with conn.cursor() as cur:
        _statement(cur, follow_id, follower, seller)
        (payout_id, _a, _c), = _create(cur, seller)
        cur.execute("SELECT public.settle_creator_payout(%s, 'completed', 'UTR123', NULL)", (payout_id,))
        assert _create(cur, seller) == []


def test_unpaid_and_test_statements_are_never_paid_out(parties):
    conn, follower, seller, follow_id = parties
    with conn.cursor() as cur:
        _statement(cur, follow_id, follower, seller, status="test", period="2026-01-01")
        _statement(cur, follow_id, follower, seller, status="due", period="2026-02-01")
        _statement(cur, follow_id, follower, seller, status="pending_payment", period="2026-03-01")
        assert _create(cur, seller) == []


def test_two_paid_statements_make_one_payout(parties):
    conn, follower, seller, follow_id = parties
    with conn.cursor() as cur:
        _statement(cur, follow_id, follower, seller, period="2026-01-01", amount_minor=10000)
        _statement(cur, follow_id, follower, seller, period="2026-02-01", amount_minor=20001)
        assert [(p[1], p[2]) for p in _create(cur, seller)] == [(9000 + 18000, "INR")]


def test_a_paid_statement_needs_a_conserved_split(parties):
    import psycopg2

    conn, follower, seller, follow_id = parties
    with conn.cursor() as cur:
        stmt = _statement(cur, follow_id, follower, seller, status="due")
        with pytest.raises(psycopg2.errors.CheckViolation):
            cur.execute(
                "UPDATE public.copy_profit_statements SET status = 'paid', provider_payment_id = 'pay_x', "
                "paid_at = now() WHERE id = %s",
                (stmt,),
            )
        with pytest.raises(psycopg2.errors.CheckViolation):
            cur.execute(
                "UPDATE public.copy_profit_statements SET status = 'paid', provider_payment_id = 'pay_x', "
                "paid_at = now(), seller_share_minor = 1, platform_fee_minor = 1 WHERE id = %s",
                (stmt,),
            )
