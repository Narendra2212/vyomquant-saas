"""Migration 092: platform-listed strategies, against a real PostgreSQL.

Proves, on the real schema and functions:
  * a listing authored by a platform account must be 'platform', and only a platform
    account can author one - on insert and on update, whichever column changes;
  * every existing (creator) listing keeps the 'creator' default;
  * create_creator_payout pays a platform account nothing: its earnings stay with the
    platform, and the statements it would have claimed stay unclaimed;
  * the same sweep still pays a creator exactly as 091 does;
  * no browser role can read or write platform_accounts;
  * the listing_source trigger runs as its owner (093), so a browser-role write is
    decided by row-level security, not refused for want of platform_accounts access.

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


def _user(cur, label, *, platform=False):
    ident = str(uuid.uuid4())
    cur.execute(
        "INSERT INTO auth.users (id, email) VALUES (%s, %s)",
        (ident, f"plat092-{label}-{ident[:8]}@example.invalid"),
    )
    cur.execute("INSERT INTO public.profiles (id) VALUES (%s) ON CONFLICT DO NOTHING", (ident,))
    if platform:
        cur.execute(
            "INSERT INTO public.platform_accounts (user_id, label) VALUES (%s, 'test platform')",
            (ident,),
        )
    return ident


def _listing(cur, author, source=None):
    cols = "author_id, source_strategy_id, name, category, symbol, timeframe, exchange_id"
    vals = [author, str(uuid.uuid4()), "[QA-CERT] 092", "other", "BTC/USDT", "1h", "binance"]
    if source is not None:
        cols += ", listing_source"
        vals.append(source)
    cur.execute(
        f"INSERT INTO public.library_strategies ({cols}) VALUES ({', '.join(['%s'] * len(vals))}) "
        "RETURNING id, listing_source",
        vals,
    )
    return cur.fetchone()


@pytest.fixture
def db():
    conn = _conn()
    made = []
    yield conn, made
    with conn.cursor() as cur:
        for uid in made:
            cur.execute("DELETE FROM public.marketplace_creator_payouts WHERE owner_id = %s", (uid,))
            cur.execute("DELETE FROM public.copy_profit_statements WHERE seller_id = %s", (uid,))
            cur.execute("DELETE FROM public.copy_follows WHERE leader_user_id = %s", (uid,))
            cur.execute("DELETE FROM public.library_strategies WHERE author_id = %s", (uid,))
            cur.execute("DELETE FROM public.platform_accounts WHERE user_id = %s", (uid,))
    conn.close()


def _make(db, label, platform=False):
    conn, made = db
    with conn.cursor() as cur:
        uid = _user(cur, label, platform=platform)
    made.append(uid)
    return uid


def test_a_creator_listing_defaults_to_creator(db):
    creator = _make(db, "creator")
    with db[0].cursor() as cur:
        assert _listing(cur, creator)[1] == "creator"


def test_a_platform_account_listing_must_say_platform(db):
    import psycopg2

    platform = _make(db, "platform", platform=True)
    with db[0].cursor() as cur:
        assert _listing(cur, platform, "platform")[1] == "platform"
        with pytest.raises(psycopg2.errors.CheckViolation):
            _listing(cur, platform)  # the 'creator' default


def test_only_a_platform_account_can_author_a_platform_listing(db):
    import psycopg2

    creator = _make(db, "creator")
    with db[0].cursor() as cur:
        with pytest.raises(psycopg2.errors.CheckViolation):
            _listing(cur, creator, "platform")
        listing_id, _ = _listing(cur, creator)
        with pytest.raises(psycopg2.errors.CheckViolation):
            cur.execute(
                "UPDATE public.library_strategies SET listing_source = 'platform' WHERE id = %s",
                (listing_id,),
            )


def test_a_listing_cannot_be_moved_onto_a_platform_account_as_creator(db):
    import psycopg2

    creator = _make(db, "creator")
    platform = _make(db, "platform", platform=True)
    with db[0].cursor() as cur:
        listing_id, _ = _listing(cur, creator)
        with pytest.raises(psycopg2.errors.CheckViolation):
            cur.execute(
                "UPDATE public.library_strategies SET author_id = %s WHERE id = %s",
                (platform, listing_id),
            )


def test_an_unknown_listing_source_is_refused(db):
    import psycopg2

    creator = _make(db, "creator")
    with db[0].cursor() as cur:
        with pytest.raises(psycopg2.errors.CheckViolation):
            _listing(cur, creator, "partner")


def _paid_statement(cur, seller):
    follower = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s)", (follower, f"plat092-f-{follower[:8]}@example.invalid"))
    cur.execute("INSERT INTO public.profiles (id) VALUES (%s) ON CONFLICT DO NOTHING", (follower,))
    cur.execute(
        "INSERT INTO public.copy_follows (follower_id, leader_user_id, library_id, leader_strategy_id, "
        " follower_strategy_id, symbol, pricing_model, profit_share_pct) "
        "VALUES (%s, %s, %s, %s, %s, 'BTC/USDT', 'profit_share', 20) RETURNING id",
        (follower, seller, str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())),
    )
    follow_id = cur.fetchone()[0]
    cur.execute(
        "INSERT INTO public.copy_profit_statements (follow_id, follower_id, seller_id, period_start, period_end, "
        " realised_pnl, hwm_before, hwm_after, chargeable_profit, share_pct, fee_amount, test_mode, status, "
        " amount_minor, charge_currency, fx_rate, provider_order_id, provider_payment_id, paid_at, "
        " seller_share_minor, platform_fee_minor) "
        "VALUES (%s, %s, %s, '2026-02-01', '2026-02-01', 50, 0, 50, 50, 20, 10, false, 'paid', "
        " 85500, 'INR', 85.5, %s, %s, now(), 76950, 8550) RETURNING id",
        (follow_id, follower, seller, f"order_{uuid.uuid4().hex[:12]}", f"pay_{uuid.uuid4().hex[:12]}"),
    )
    return cur.fetchone()[0]


def _sweep(cur, owner):
    end = datetime.now(timezone.utc)
    cur.execute(
        "SELECT id, amount_minor, currency FROM public.create_creator_payout(%s, %s, %s)",
        (owner, end - timedelta(days=7), end),
    )
    return cur.fetchall()


def test_a_platform_account_is_never_paid_out(db):
    platform = _make(db, "platform", platform=True)
    with db[0].cursor() as cur:
        stmt = _paid_statement(cur, platform)
        assert _sweep(cur, platform) == []
        cur.execute("SELECT count(*) FROM public.copy_profit_payout_claims WHERE statement_id = %s", (stmt,))
        assert cur.fetchone()[0] == 0
        cur.execute("SELECT count(*) FROM public.marketplace_creator_payouts WHERE owner_id = %s", (platform,))
        assert cur.fetchone()[0] == 0


def test_a_creator_is_still_paid_out(db):
    creator = _make(db, "creator")
    with db[0].cursor() as cur:
        _paid_statement(cur, creator)
        assert [(p[1], p[2]) for p in _sweep(cur, creator)] == [(76950, "INR")]


def test_no_browser_role_can_touch_platform_accounts(db):
    with db[0].cursor() as cur:
        for role in ("anon", "authenticated"):
            for priv in ("SELECT", "INSERT", "UPDATE", "DELETE"):
                cur.execute("SELECT has_table_privilege(%s, 'public.platform_accounts', %s)", (role, priv))
                assert cur.fetchone()[0] is False, (role, priv)
        cur.execute("SELECT relrowsecurity FROM pg_class WHERE oid = 'public.platform_accounts'::regclass")
        assert cur.fetchone()[0] is True


def test_the_listing_source_trigger_runs_as_its_owner(db):
    """093: the trigger reads platform_accounts, which no browser role may read.

    Run as the caller it raised "permission denied for table platform_accounts" on any
    browser-role write touching author_id, before row-level security could decide it.
    """
    with db[0].cursor() as cur:
        cur.execute(
            "SELECT p.prosecdef, p.proconfig FROM pg_proc p "
            "WHERE p.oid = 'public.library_strategies_check_listing_source()'::regprocedure"
        )
        secdef, config = cur.fetchone()
        assert secdef is True
        assert any(c.startswith("search_path=") for c in (config or []))
        for role in ("anon", "authenticated"):
            cur.execute(
                "SELECT has_function_privilege(%s, "
                "'public.library_strategies_check_listing_source()', 'EXECUTE')",
                (role,),
            )
            assert cur.fetchone()[0] is False, role
