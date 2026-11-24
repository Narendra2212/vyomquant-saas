"""TRIAL-RETRY-01: an abandoned (never-authenticated) trial checkout must not lock the account out.

Production, 2026-11-24: the owner started the ₹1 trial, the Razorpay window was not completed,
and every later attempt answered "Your trial could not be set up and you have not been
charged". The first attempt's ``billing_subscriptions`` row (``is_trial``, state ``created``,
``authenticated_at`` NULL) tripped ``uq_billing_subscriptions_one_trial_per_user`` on every
retry's INSERT. A trial is used when a mandate is authenticated, not when a checkout is opened.

The fake database below enforces the real index: at most one ``is_trial`` row per user.
"""
import asyncio
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from backend_app.core import razorpay_subscriptions as rs

USER = "11111111-2222-3333-4444-555555555555"


class FakeTable:
    def __init__(self, db, name):
        self.db, self.name = db, name
        self.op, self.payload, self.filters = "select", None, []

    def select(self, *_a, **_k):
        self.op = "select"
        return self

    def insert(self, payload):
        self.op, self.payload = "insert", payload
        return self

    def update(self, payload):
        self.op, self.payload = "update", payload
        return self

    def eq(self, col, val):
        self.filters.append((col, val))
        return self

    def is_(self, col, val):
        self.filters.append((col, None))
        return self

    def limit(self, *_a):
        return self

    def _match(self, row):
        return all(row.get(c) == v for c, v in self.filters)

    def execute(self):
        rows = self.db.setdefault(self.name, [])
        if self.op == "select":
            return SimpleNamespace(data=[dict(r) for r in rows if self._match(r)])
        if self.op == "insert":
            if self.name == "billing_subscriptions" and self.payload.get("is_trial"):
                if any(r["user_id"] == self.payload["user_id"] and r.get("is_trial") for r in rows):
                    raise RuntimeError(
                        'duplicate key value violates unique constraint '
                        '"uq_billing_subscriptions_one_trial_per_user"'
                    )
            row = {"id": f"row-{len(rows) + 1}", "authenticated_at": None, **self.payload}
            rows.append(row)
            return SimpleNamespace(data=[row])
        hit = [r for r in rows if self._match(r)]
        for r in hit:
            r.update(self.payload)
        return SimpleNamespace(data=hit)


class FakeDB:
    def __init__(self):
        self.tables = {}

    def table(self, name):
        return FakeTable(self.tables, name)


class FakeRazorpay:
    def __init__(self, statuses=None, cancel_fails=False):
        self.statuses = dict(statuses or {})
        self.cancel_fails = cancel_fails
        self.created, self.cancelled = [], []
        self.subscription = SimpleNamespace(
            create=self._create, fetch=self._fetch, cancel=self._cancel
        )

    def _create(self, payload):
        sid = f"sub_new{len(self.created) + 1}"
        self.created.append(payload)
        self.statuses[sid] = "created"
        return {"id": sid, "status": "created", "short_url": f"https://rzp.io/{sid}"}

    def _fetch(self, sid):
        return {"id": sid, "status": self.statuses.get(sid, "created")}

    def _cancel(self, sid, _data=None):
        if self.cancel_fails:
            raise RuntimeError("gateway down")
        self.cancelled.append(sid)
        self.statuses[sid] = "cancelled"
        return {"id": sid, "status": "cancelled"}


def _start(db, rzp):
    async def _plan(*_a, **_k):
        return "plan_trader_inr"

    with patch.object(rs, "_client", lambda: rzp), patch.object(rs, "ensure_gateway_plan", _plan):
        return asyncio.run(
            rs.create_trial_subscription(
                sb=db, user_id=USER, user_email=None, plan_key="starter",
                billing_interval="month", currency="INR", renewal_amount_minor=49900,
            )
        )


def _trial_rows(db):
    return [r for r in db.tables.get("billing_subscriptions", []) if r.get("is_trial")]


def test_a_retry_after_an_abandoned_checkout_succeeds_and_reuses_the_row():
    db, rzp = FakeDB(), FakeRazorpay()
    first = _start(db, rzp)                       # window opened, never authenticated
    assert first.subscription_id == "sub_new1"

    second = _start(db, rzp)                      # used to fail: TRIAL_SETUP_FAILED
    assert second.subscription_id == "sub_new2"
    assert second.short_url == "https://rzp.io/sub_new2"
    rows = _trial_rows(db)
    assert len(rows) == 1, "the one-trial-per-account rule must still hold"
    assert rows[0]["gateway_subscription_id"] == "sub_new2"
    assert rows[0]["state"] == "created"
    # The abandoned one could still have been authenticated from an old tab: it is cancelled.
    assert rzp.cancelled == ["sub_new1"]


def test_an_already_dead_gateway_subscription_is_not_cancelled_again():
    db, rzp = FakeDB(), FakeRazorpay()
    _start(db, rzp)
    rzp.statuses["sub_new1"] = "expired"
    _start(db, rzp)
    assert rzp.cancelled == []
    assert _trial_rows(db)[0]["gateway_subscription_id"] == "sub_new2"


def test_a_gateway_failure_does_not_use_up_the_trial_either():
    db, rzp = FakeDB(), FakeRazorpay()

    def refuse(_payload):
        raise RuntimeError("BAD_REQUEST_ERROR")

    rzp.subscription.create = refuse
    with pytest.raises(rs.RazorpaySubscriptionError):
        _start(db, rzp)
    assert _trial_rows(db)[0]["state"] == "expired"

    rzp.subscription.create = FakeRazorpay()._create  # gateway recovers
    again = _start(db, rzp)
    assert again.subscription_id.startswith("sub_new")
    assert len(_trial_rows(db)) == 1


def test_an_authenticated_trial_is_never_replaced():
    """If the customer DID authenticate, this is a real trial whose webhook is pending."""
    db, rzp = FakeDB(), FakeRazorpay()
    _start(db, rzp)
    rzp.statuses["sub_new1"] = "authenticated"
    with pytest.raises(rs.RazorpaySubscriptionError, match="authenticated"):
        _start(db, rzp)
    assert rzp.cancelled == []
    assert _trial_rows(db)[0]["gateway_subscription_id"] == "sub_new1"


def test_a_row_marked_authenticated_still_counts_as_the_used_trial():
    db, rzp = FakeDB(), FakeRazorpay()
    _start(db, rzp)
    _trial_rows(db)[0]["authenticated_at"] = "2026-11-24T10:00:00+00:00"
    with pytest.raises(rs.RazorpaySubscriptionError):
        _start(db, rzp)                            # the database rule fires, as before
    assert len(_trial_rows(db)) == 1


def test_if_the_abandoned_subscription_cannot_be_cancelled_nothing_new_is_created():
    """Otherwise an old tab could still authenticate a subscription this server forgot."""
    db, rzp = FakeDB(), FakeRazorpay()
    _start(db, rzp)
    rzp.cancel_fails = True
    with pytest.raises(rs.RazorpaySubscriptionError):
        _start(db, rzp)
    assert len(rzp.created) == 1
    assert _trial_rows(db)[0]["gateway_subscription_id"] == "sub_new1"
