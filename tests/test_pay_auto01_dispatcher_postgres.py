"""PAY-AUTO-01 -- the payout dispatcher end to end against a real PostgreSQL.

The dispatcher's own code runs unchanged; only two things are substituted:
  * the Supabase service client, by `_PgClient` below, a small PostgREST-shaped adapter
    that turns the dispatcher's `.table(...).select().eq()...execute()` and `.rpc()`
    calls into SQL on a real database provisioned from the repository migrations;
  * RazorpayX, by `_FakeRail`, which records every call and answers as scripted.
No network and no money are involved.

Gated on AERORA_TEST_DATABASE_URL naming PostgreSQL. A SKIP here is NOT a pass.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

_PG_URL = os.environ.get("AERORA_TEST_DATABASE_URL", "")
pg_only = pytest.mark.skipif(
    not _PG_URL.startswith("postgres"),
    reason="requires PostgreSQL: set AERORA_TEST_DATABASE_URL. A SKIP here is NOT a pass.",
)


# ── PostgREST-shaped adapter over psycopg2 ───────────────────────────────────────
class _Query:
    def __init__(self, conn, table):
        self._c, self._t = conn, table
        self._op, self._payload, self._cols = "select", None, "*"
        self._where, self._args, self._order, self._limit = [], [], "", ""
        self._conflict = None

    def select(self, cols="*"):
        self._op, self._cols = "select", cols
        return self

    def update(self, payload):
        self._op, self._payload = "update", payload
        return self

    def insert(self, payload):
        self._op, self._payload = "insert", payload
        return self

    def upsert(self, payload, on_conflict=None):
        self._op, self._payload, self._conflict = "upsert", payload, on_conflict
        return self

    def delete(self):
        self._op = "delete"
        return self

    def _w(self, sql, *args):
        self._where.append(sql)
        self._args.extend(args)
        return self

    def eq(self, col, val):
        return self._w(f"{col} = %s", val) if val is not None else self._w(f"{col} IS NULL")

    def lte(self, col, val):
        return self._w(f"{col} <= %s", val)

    def lt(self, col, val):
        return self._w(f"{col} < %s", val)

    def gte(self, col, val):
        return self._w(f"{col} >= %s", val)

    def gt(self, col, val):
        return self._w(f"{col} > %s", val)

    def like(self, col, val):
        return self._w(f"{col} LIKE %s", val)

    def in_(self, col, vals):
        return self._w(f"{col}::text = ANY(%s)", [str(v) for v in vals])

    def order(self, col, desc=False):
        self._order = f" ORDER BY {col} {'DESC' if desc else 'ASC'}"
        return self

    def limit(self, n):
        self._limit = f" LIMIT {int(n)}"
        return self

    def execute(self):
        from psycopg2.extras import Json, RealDictCursor

        def adapt(v):
            return Json(v) if isinstance(v, (dict, list)) else v

        where = (" WHERE " + " AND ".join(self._where)) if self._where else ""
        with self._c.cursor(cursor_factory=RealDictCursor) as cur:
            if self._op == "select":
                cur.execute(f"SELECT {self._cols} FROM public.{self._t}{where}{self._order}{self._limit}",
                            self._args)
            elif self._op == "update":
                sets = ", ".join(f"{k} = %s" for k in self._payload)
                cur.execute(f"UPDATE public.{self._t} SET {sets}{where} RETURNING *",
                            [adapt(v) for v in self._payload.values()] + self._args)
            elif self._op == "delete":
                cur.execute(f"DELETE FROM public.{self._t}{where} RETURNING *", self._args)
            else:
                cols = list(self._payload)
                sql = (f"INSERT INTO public.{self._t} ({', '.join(cols)}) VALUES "
                       f"({', '.join(['%s'] * len(cols))})")
                if self._op == "upsert":
                    keys = [k.strip() for k in self._conflict.split(",")]
                    sets = ", ".join(f"{k} = EXCLUDED.{k}" for k in cols if k not in keys)
                    sql += f" ON CONFLICT ({', '.join(keys)}) DO UPDATE SET {sets}"
                cur.execute(sql + " RETURNING *", [adapt(self._payload[k]) for k in cols])
            rows = [dict(r) for r in cur.fetchall()]
        for r in rows:
            for k, v in list(r.items()):
                if hasattr(v, "isoformat"):
                    r[k] = v.isoformat()
                elif isinstance(v, uuid.UUID):
                    r[k] = str(v)
        return SimpleNamespace(data=rows)


class _Rpc:
    def __init__(self, conn, name, params):
        self._c, self._n, self._p = conn, name, params

    def execute(self):
        from psycopg2.extras import RealDictCursor

        args = ", ".join(f"{k} => %s" for k in self._p)
        with self._c.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(f"SELECT * FROM public.{self._n}({args})", list(self._p.values()))
            rows = [dict(r) for r in cur.fetchall()]
        if rows and list(rows[0]) == [self._n]:
            vals = [r[self._n] for r in rows]
            return SimpleNamespace(data=vals if len(vals) != 1 else vals[0])
        rows = [{k: (str(v) if isinstance(v, uuid.UUID) else v.isoformat() if hasattr(v, "isoformat") else v)
                 for k, v in r.items()} for r in rows]
        if len(rows) == 1:
            return SimpleNamespace(data=rows[0] if rows[0].get("id") else None)
        return SimpleNamespace(data=rows)


class _PgClient:
    def __init__(self, conn):
        self._c = conn

    def table(self, name):
        return _Query(self._c, name)

    def rpc(self, name, params):
        return _Rpc(self._c, name, params)


# ── fake RazorpayX ───────────────────────────────────────────────────────────────
class _FakeRail:
    def __init__(self, payout_status="processing", fail_with=None, unavailable_times=0):
        self.calls = []
        self.payout_status = payout_status
        self.fail_with = fail_with
        self.unavailable_times = unavailable_times
        self.by_key = {}

    async def create_contact(self, *, name, reference_id):
        self.calls.append(("contact", reference_id))
        return f"cont_{reference_id[:8]}"

    async def create_fund_account(self, *, contact_id, method, name, account_number=None, ifsc=None, vpa=None):
        self.calls.append(("fund", method, account_number, ifsc, vpa))
        return f"fa_{contact_id}"

    async def create_payout(self, *, idempotency_key, fund_account_id, amount_paise, mode, reference_id, narration):
        from backend_app.core.razorpayx_client import RazorpayXError, RazorpayXUnavailable

        self.calls.append(("payout", idempotency_key, amount_paise, mode))
        if self.unavailable_times:
            self.unavailable_times -= 1
            raise RazorpayXUnavailable("timeout")
        if self.fail_with:
            raise RazorpayXError(self.fail_with, 400)
        # Idempotency: same key -> same payout.
        p = self.by_key.setdefault(idempotency_key, {
            "id": f"pout_{len(self.by_key) + 1}", "status": self.payout_status,
            "reference_id": reference_id, "utr": "UTR-OK" if self.payout_status == "processed" else None})
        return dict(p)

    async def fetch_payout(self, pid):
        for p in self.by_key.values():
            if p["id"] == pid:
                return dict(p)
        raise KeyError(pid)


# ── fixtures ─────────────────────────────────────────────────────────────────────
@pytest.fixture()
def pg():
    import psycopg2

    c = psycopg2.connect(_PG_URL)
    c.autocommit = True
    with c.cursor() as cur:
        # Isolate from other tests' rows: this test owns the payout tables' content.
        cur.execute("DELETE FROM public.payout_dispatches; DELETE FROM public.payout_approvals;")
        cur.execute("UPDATE public.marketplace_creator_payouts SET status='rejected', settled_at=now() "
                    "WHERE status='pending'")
        cur.execute("UPDATE public.referral_payouts SET status='rejected' WHERE status IN ('pending','processing')")
        cur.execute("UPDATE public.payout_settings SET auto_enabled=true, hold_days=14, "
                    "min_payout_minor='{\"INR\": 10000}', manual_approval_above_minor=1000000, "
                    "last_referral_sweep_at=now() WHERE id=1")
    yield c
    with c.cursor() as cur:
        cur.execute("UPDATE public.payout_settings SET auto_enabled=false, last_referral_sweep_at=NULL WHERE id=1")
    c.close()


@pytest.fixture(autouse=True)
def _crypto_key(monkeypatch):
    from cryptography.fernet import Fernet

    from backend_app.core import payout_crypto

    monkeypatch.setenv("MASTER_ENCRYPTION_KEYS", Fernet.generate_key().decode())
    payout_crypto.reset_cache()
    yield
    payout_crypto.reset_cache()


def _user(cur):
    uid = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s)", (uid, f"pd-{uid[:8]}@example.invalid"))
    cur.execute("INSERT INTO public.profiles (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
    return uid


def _bank_beneficiary(cur, uid, changed_hours_ago=72):
    from backend_app.core import payout_crypto

    cur.execute(
        "INSERT INTO public.payout_beneficiaries (user_id, method, account_holder_name, "
        "bank_account_number_enc, bank_account_last4, bank_ifsc, details_changed_at) "
        "VALUES (%s, 'bank_account', 'Asha Creator', %s, '6789', 'HDFC0001234', "
        "now() - %s * interval '1 hour')",
        (uid, payout_crypto.encrypt("123456789"), changed_hours_ago))


def _creator_payout(cur, owner, amount_minor=175770, age_days=15, currency="INR"):
    cur.execute(
        "INSERT INTO public.marketplace_creator_payouts (owner_id, amount_minor, currency, period_start, "
        "period_end, created_at) VALUES (%s, %s, %s, now() - interval '30 days', now(), "
        "now() - %s * interval '1 day') RETURNING id", (owner, amount_minor, currency, age_days))
    return str(cur.fetchone()[0])


def _status(cur, pid):
    cur.execute("SELECT status, reference FROM public.marketplace_creator_payouts WHERE id=%s", (pid,))
    return cur.fetchone()


def _run(dispatcher):
    return asyncio.run(dispatcher.run_once())


#: INR per unit. A test FX source, so no test reaches a live rate feed.
_TEST_RATES = {"INR": "1", "USD": "84.1234567890", "EUR": "91.25"}


def _fx(rates=None):
    from decimal import Decimal

    from backend_app.core.payout_dispatcher import InrQuote

    table = _TEST_RATES if rates is None else rates
    at = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)

    async def quote(ccy):
        r = table.get(ccy)
        return None if r is None else InrQuote(Decimal(r), "identity" if ccy == "INR" else "test_feed", at)

    return quote


def _dispatcher(pg, rail, rates=None):
    from backend_app.core.payout_dispatcher import PayoutDispatcher

    return PayoutDispatcher(db=_PgClient(pg), client=rail, fx=_fx(rates))


# ── tests ────────────────────────────────────────────────────────────────────────
@pg_only
def test_does_nothing_when_switched_off(pg):
    with pg.cursor() as cur:
        cur.execute("UPDATE public.payout_settings SET auto_enabled=false WHERE id=1")
        owner = _user(cur)
        _bank_beneficiary(cur, owner)
        pid = _creator_payout(cur, owner)
    rail = _FakeRail()
    _run(_dispatcher(pg, rail))
    assert rail.calls == []
    with pg.cursor() as cur:
        assert _status(cur, pid)[0] == "pending"


@pg_only
def test_creator_payout_sent_then_completed_by_webhook(pg):
    with pg.cursor() as cur:
        owner = _user(cur)
        _bank_beneficiary(cur, owner)
        pid = _creator_payout(cur, owner)
    rail = _FakeRail(payout_status="processing")
    d = _dispatcher(pg, rail)
    stats = _run(d)
    assert stats["sent"] == 1
    payout_calls = [c for c in rail.calls if c[0] == "payout"]
    assert payout_calls[0][2] == 175770 and payout_calls[0][3] == "IMPS"
    fund = [c for c in rail.calls if c[0] == "fund"][0]
    assert fund[2] == "123456789" and fund[3] == "HDFC0001234", "decrypted account number reaches the rail"
    with pg.cursor() as cur:
        assert _status(cur, pid)[0] == "pending"
        cur.execute("SELECT status, provider_payout_id FROM public.payout_dispatches WHERE payout_id=%s", (pid,))
        assert cur.fetchone() == ("sent", "pout_1")

    # second tick: nothing re-sent
    _run(d)
    assert len([c for c in rail.calls if c[0] == "payout"]) == 1

    matched = asyncio.run(d.handle_provider_event({"id": "pout_1", "status": "processed", "utr": "UTR777"}))
    assert matched
    with pg.cursor() as cur:
        assert _status(cur, pid) == ("completed", "UTR777")
    # duplicate webhook is harmless
    asyncio.run(d.handle_provider_event({"id": "pout_1", "status": "reversed"}))
    with pg.cursor() as cur:
        assert _status(cur, pid) == ("completed", "UTR777")


@pg_only
def test_hold_period_cooldown_threshold_and_admin_hold(pg):
    with pg.cursor() as cur:
        young_owner = _user(cur)
        _bank_beneficiary(cur, young_owner)
        young = _creator_payout(cur, young_owner, age_days=3)            # inside 14-day hold

        new_details_owner = _user(cur)
        _bank_beneficiary(cur, new_details_owner, changed_hours_ago=5)   # 48 h cool-down
        cooling = _creator_payout(cur, new_details_owner)

        no_details_owner = _user(cur)
        nodetails = _creator_payout(cur, no_details_owner)

        big_owner = _user(cur)
        _bank_beneficiary(cur, big_owner)
        big = _creator_payout(cur, big_owner, amount_minor=2_000_000)    # above ₹10,000 threshold

        held_owner = _user(cur)
        _bank_beneficiary(cur, held_owner)
        held = _creator_payout(cur, held_owner)
        cur.execute("INSERT INTO public.payout_approvals (payout_kind, payout_id, decision, decided_by) "
                    "VALUES ('creator', %s, 'held', %s)", (held, held_owner))
    rail = _FakeRail()
    d = _dispatcher(pg, rail)
    _run(d)
    assert [c for c in rail.calls if c[0] == "payout"] == []
    with pg.cursor() as cur:
        for pid in (young, cooling, nodetails, big, held):
            assert _status(cur, pid)[0] == "pending"
        cur.execute("INSERT INTO public.payout_approvals (payout_kind, payout_id, decision, decided_by) "
                    "VALUES ('creator', %s, 'approved', %s)", (big, big_owner))
    _run(d)
    sent = [c for c in rail.calls if c[0] == "payout"]
    assert len(sent) == 1 and sent[0][2] == 2_000_000


@pg_only
def test_rail_rejection_returns_payout_and_frees_it(pg):
    with pg.cursor() as cur:
        owner = _user(cur)
        _bank_beneficiary(cur, owner)
        pid = _creator_payout(cur, owner)
    rail = _FakeRail(fail_with="Invalid IFSC")
    _run(_dispatcher(pg, rail))
    with pg.cursor() as cur:
        assert _status(cur, pid)[0] == "rejected"
        cur.execute("SELECT status, failure_reason FROM public.payout_dispatches WHERE payout_id=%s", (pid,))
        status, reason = cur.fetchone()
        assert status == "failed" and "Invalid IFSC" in reason


@pg_only
def test_unknown_outcome_is_retried_with_same_key_and_never_doubles(pg):
    with pg.cursor() as cur:
        owner = _user(cur)
        _bank_beneficiary(cur, owner)
        pid = _creator_payout(cur, owner)
    rail = _FakeRail(payout_status="processed", unavailable_times=1)
    d = _dispatcher(pg, rail)
    first = _run(d)
    assert first["unknown"] == 1
    with pg.cursor() as cur:
        assert _status(cur, pid)[0] == "pending"
    _run(d)
    keys = [c[1] for c in rail.calls if c[0] == "payout"]
    assert len(keys) == 2 and keys[0] == keys[1], "retry reuses the idempotency key"
    assert len(rail.by_key) == 1
    with pg.cursor() as cur:
        assert _status(cur, pid) == ("completed", "UTR-OK")


@pg_only
def test_referral_sweep_and_upi_send(pg):
    with pg.cursor() as cur:
        cur.execute("UPDATE public.payout_settings SET last_referral_sweep_at=NULL WHERE id=1")
        uid = _user(cur)
        cur.execute("INSERT INTO public.payout_beneficiaries (user_id, method, account_holder_name, vpa, "
                    "details_changed_at) VALUES (%s, 'vpa', 'Ravi Referrer', 'ravi@okaxis', now() - interval '3 days')",
                    (uid,))
        cur.execute("INSERT INTO public.referral_wallets (user_id, currency, approved_balance, lifetime_earnings) "
                    "VALUES (%s, 'INR', 499, 499)", (uid,))
    rail = _FakeRail(payout_status="processed")
    stats = _run(_dispatcher(pg, rail))
    assert stats["created_referral"] >= 1
    sent = [c for c in rail.calls if c[0] == "payout"]
    assert any(c[2] == 49900 and c[3] == "UPI" for c in sent)
    with pg.cursor() as cur:
        cur.execute("SELECT approved_balance, paid_balance FROM public.referral_wallets "
                    "WHERE user_id=%s AND currency='INR'", (uid,))
        a, p = cur.fetchone()
        assert float(a) == 0 and float(p) == 499


@pg_only
def test_refund_after_payout_created_is_renetted_not_overpaid(pg):
    with pg.cursor() as cur:
        owner = _user(cur)
        _bank_beneficiary(cur, owner)
        buyer = _user(cur)
        cur.execute(
            "INSERT INTO public.library_strategies (author_id, source_strategy_id, name, category, symbol, "
            "timeframe, exchange_id, moderation_status, is_active, price_minor, currency) VALUES "
            "(%s, %s, 'pd-listing', 'trend', 'BTC/USDT', '1h', 'binance', 'approved', true, 195300, 'INR') "
            "RETURNING id", (owner, str(uuid.uuid4())))
        listing = cur.fetchone()[0]
        cur.execute("INSERT INTO public.library_subscriptions (library_id, user_id, status, subscription_tier, "
                    "price_minor, currency) VALUES (%s, %s, 'pending', 'pro', 195300, 'INR') RETURNING id",
                    (listing, buyer))
        sub = cur.fetchone()[0]
        pay_ref = f"pay_{uuid.uuid4().hex[:10]}"
        for rev in (False, True):
            cur.execute(
                "INSERT INTO public.marketplace_settlements (subscription_id, listing_id, owner_id, purchaser_id, "
                "amount_minor, owner_share_minor, platform_fee_minor, currency, provider, provider_reference, "
                "is_reversal, reverses_reference, settled_at) VALUES (%s, %s, %s, %s, 195300, 175770, 19530, "
                "'INR', 'razorpay', %s, %s, %s, now())",
                (sub, listing, owner, buyer, f"rfnd_{uuid.uuid4().hex[:10]}" if rev else pay_ref, rev,
                 pay_ref if rev else None))
        pid = _creator_payout(cur, owner)
    rail = _FakeRail()
    _run(_dispatcher(pg, rail))
    assert [c for c in rail.calls if c[0] == "payout"] == []
    with pg.cursor() as cur:
        assert _status(cur, pid)[0] == "rejected"


def test_webhook_signature():
    from backend_app.core.razorpayx_client import verify_webhook_signature

    body = json.dumps({"event": "payout.processed"}).encode()
    sig = hmac.new(b"whsec", body, hashlib.sha256).hexdigest()
    assert verify_webhook_signature(body, sig, secret="whsec")
    assert not verify_webhook_signature(body, sig, secret="other")
    assert not verify_webhook_signature(body + b" ", sig, secret="whsec")
    assert not verify_webhook_signature(body, None, secret="whsec")
    assert not verify_webhook_signature(body, sig, secret="")


def test_rail_disabled_without_full_config(monkeypatch):
    from backend_app.core import razorpayx_client as rx

    for k in ("RAZORPAYX_KEY_ID", "RAZORPAYX_KEY_SECRET", "RAZORPAYX_ACCOUNT_NUMBER",
              "RAZORPAYX_WEBHOOK_SECRET", "RAZORPAYX_PAYOUTS_ENABLED"):
        monkeypatch.delenv(k, raising=False)
    assert not rx.is_configured()
    monkeypatch.setenv("RAZORPAYX_KEY_ID", "rzp_test_x")
    monkeypatch.setenv("RAZORPAYX_KEY_SECRET", "s")
    monkeypatch.setenv("RAZORPAYX_ACCOUNT_NUMBER", "2323230000000000")
    monkeypatch.setenv("RAZORPAYX_WEBHOOK_SECRET", "w")
    assert not rx.is_configured(), "enable flag still required"
    monkeypatch.setenv("RAZORPAYX_PAYOUTS_ENABLED", "true")
    assert rx.is_configured() and rx.is_test_mode()


def test_mode_selection():
    from backend_app.core.razorpayx_client import choose_mode

    assert choose_mode("vpa", 100) == "UPI"
    assert choose_mode("bank_account", 5_00_000 * 100) == "IMPS"
    assert choose_mode("bank_account", 5_00_000 * 100 + 1) == "NEFT"


# ── other currencies: converted to INR, the only currency RazorpayX pays out in ──
@pg_only
def test_usd_creator_payout_is_sent_in_inr_at_a_locked_rate(pg):
    with pg.cursor() as cur:
        owner = _user(cur)
        _bank_beneficiary(cur, owner)
        pid = _creator_payout(cur, owner, amount_minor=1757, currency="USD")  # $17.57
    rail = _FakeRail(payout_status="processed")
    stats = _run(_dispatcher(pg, rail))
    assert stats["processed"] == 1
    # 17.57 x 84.1234567890 = 1478.0491357... -> 147804 paise, rounded DOWN
    assert [c[2] for c in rail.calls if c[0] == "payout"] == [147804]
    with pg.cursor() as cur:
        cur.execute("SELECT amount_minor, currency, source_amount, source_currency, fx_rate, fx_rate_source "
                    "FROM public.payout_dispatches WHERE payout_id=%s", (pid,))
        amount, ccy, src_amount, src_ccy, rate, source = cur.fetchone()
        assert (amount, ccy, float(src_amount), src_ccy) == (147804, "INR", 17.57, "USD")
        assert str(rate) == "84.1234567890" and source == "test_feed"
        # the payout itself stays a USD payout, settled with the bank reference
        cur.execute("SELECT status, currency, amount_minor FROM public.marketplace_creator_payouts WHERE id=%s",
                    (pid,))
        assert cur.fetchone() == ("completed", "USD", 1757)


@pg_only
def test_no_live_rate_means_the_payout_waits(pg):
    with pg.cursor() as cur:
        owner = _user(cur)
        _bank_beneficiary(cur, owner)
        pid = _creator_payout(cur, owner, amount_minor=5000, currency="USD")
    rail = _FakeRail(payout_status="processed")
    stats = _run(_dispatcher(pg, rail, rates={"INR": "1"}))
    assert stats["skipped"] >= 1
    assert [c for c in rail.calls if c[0] == "payout"] == []
    with pg.cursor() as cur:
        assert _status(cur, pid)[0] == "pending"
        cur.execute("SELECT count(*) FROM public.payout_dispatches WHERE payout_id=%s", (pid,))
        assert cur.fetchone()[0] == 0


@pg_only
def test_minimum_and_approval_threshold_apply_to_the_inr_amount(pg):
    with pg.cursor() as cur:
        owner = _user(cur)
        _bank_beneficiary(cur, owner)
        small = _creator_payout(cur, owner, amount_minor=100, currency="USD")      # $1 = Rs 84 < Rs 100 min
        big = _creator_payout(cur, owner, amount_minor=12000, currency="USD")      # $120 = Rs 10,094 > Rs 10,000
    rail = _FakeRail(payout_status="processed")
    _run(_dispatcher(pg, rail))
    assert [c for c in rail.calls if c[0] == "payout"] == []
    with pg.cursor() as cur:
        assert _status(cur, small)[0] == "pending" and _status(cur, big)[0] == "pending"
        cur.execute("INSERT INTO public.payout_approvals (payout_kind, payout_id, decision, decided_by) "
                    "VALUES ('creator', %s, 'approved', %s)", (big, owner))
    _run(_dispatcher(pg, rail))
    assert [c[2] for c in rail.calls if c[0] == "payout"] == [1009481]  # 120 x 84.1234567890, floored


@pg_only
def test_eur_referral_wallet_is_swept_and_paid_in_inr(pg):
    with pg.cursor() as cur:
        cur.execute("UPDATE public.payout_settings SET last_referral_sweep_at=NULL WHERE id=1")
        cur.execute("UPDATE public.referral_wallets SET approved_balance=0 WHERE approved_balance > 0")
        uid = _user(cur)
        tiny = _user(cur)
        for u in (uid, tiny):
            cur.execute("INSERT INTO public.payout_beneficiaries (user_id, method, account_holder_name, vpa, "
                        "details_changed_at) VALUES (%s, 'vpa', 'Eva Referrer', 'eva@okicici', "
                        "now() - interval '3 days')", (u,))
        cur.execute("INSERT INTO public.referral_wallets (user_id, currency, approved_balance, lifetime_earnings) "
                    "VALUES (%s, 'EUR', 40, 40), (%s, 'EUR', 1, 1)", (uid, tiny))
    rail = _FakeRail(payout_status="processed")
    stats = _run(_dispatcher(pg, rail))
    # Rs 100 minimum = EUR 1.10 at 91.25, so the EUR 1 wallet waits.
    assert stats["created_referral"] == 1
    assert [c[2] for c in rail.calls if c[0] == "payout"] == [365000]  # EUR 40 x 91.25
    with pg.cursor() as cur:
        cur.execute("SELECT approved_balance, paid_balance FROM public.referral_wallets "
                    "WHERE user_id=%s AND currency='EUR'", (uid,))
        a, p = cur.fetchone()
        assert float(a) == 0 and float(p) == 40, "the EUR wallet is settled in EUR"
        cur.execute("SELECT approved_balance FROM public.referral_wallets WHERE user_id=%s AND currency='EUR'",
                    (tiny,))
        assert float(cur.fetchone()[0]) == 1


@pg_only
def test_failed_conversion_payout_returns_money_in_its_own_currency(pg):
    with pg.cursor() as cur:
        cur.execute("UPDATE public.payout_settings SET last_referral_sweep_at=NULL WHERE id=1")
        cur.execute("UPDATE public.referral_wallets SET approved_balance=0 WHERE approved_balance > 0")
        uid = _user(cur)
        cur.execute("INSERT INTO public.payout_beneficiaries (user_id, method, account_holder_name, vpa, "
                    "details_changed_at) VALUES (%s, 'vpa', 'Eva Referrer', 'eva@okicici', "
                    "now() - interval '3 days')", (uid,))
        cur.execute("INSERT INTO public.referral_wallets (user_id, currency, approved_balance, lifetime_earnings) "
                    "VALUES (%s, 'EUR', 40, 40)", (uid,))
    rail = _FakeRail(fail_with="Invalid VPA")
    _run(_dispatcher(pg, rail))
    with pg.cursor() as cur:
        cur.execute("SELECT approved_balance, paid_balance FROM public.referral_wallets "
                    "WHERE user_id=%s AND currency='EUR'", (uid,))
        a, p = cur.fetchone()
        assert float(a) == 40 and float(p) == 0
