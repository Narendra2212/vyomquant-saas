"""BILL-TRIAL-02: cancelling during the ₹1 trial ends the paid plan immediately.

Production, 2026-11-25: a customer paid the ₹1 trial, cancelled autopay, and kept Pro Quant for
the rest of the ten days -- "users can misuse the resources". Product decision: a trial
cancellation drops the account to Free at once, whether it is made in the product
(``POST /api/billing/cancel``) or by revoking the mandate from the bank / UPI app (Razorpay's
``subscription.cancelled`` webhook). A customer who has paid the FULL price keeps the period they
paid for, unchanged. Terms 6A / Refund 1 and 3 say so at LEGAL_VERSION 2026-11-25.
"""
import asyncio
import inspect
import re
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from backend_app.core import billing_lifecycle as bl
from backend_app.core import legal_documents
from backend_app.routers import billing


class _Table:
    def __init__(self, log):
        self.log = log

    def update(self, payload):
        self.log.append(payload)
        return self

    def eq(self, *_a):
        return self

    def execute(self):
        return SimpleNamespace(data=[{}])


class _DB:
    def __init__(self):
        self.updates = []

    def table(self, _name):
        return _Table(self.updates)


def _cancel(at_period_end):
    db = _DB()
    with patch.object(bl, "redis_manager", SimpleNamespace(delete=AsyncMock())):
        asyncio.run(
            bl.BillingLifecycle.cancel_subscription(
                user_id="u1", cancel_at_period_end=at_period_end, supabase=db,
                clear_gateway_subscription=True,
            )
        )
    return db.updates[-1]


def test_an_immediate_cancel_moves_the_account_to_free_now():
    patch_ = _cancel(at_period_end=False)
    assert patch_["subscription_tier"] == "free"
    assert patch_["cancel_at_period_end"] is False
    assert patch_["gateway_subscription_id"] is None


def test_a_paid_period_cancel_keeps_the_tier_to_period_end():
    patch_ = _cancel(at_period_end=True)
    assert "subscription_tier" not in patch_
    assert patch_["cancel_at_period_end"] is True


def _source(fn_name):
    src = inspect.getsource(billing)
    start = src.index(f"async def {fn_name}(")
    nxt = re.search(r"\n@router\.|\nasync def |\ndef ", src[start + 10:])
    return src[start: start + 10 + (nxt.start() if nxt else len(src))]


def test_the_cancel_route_ends_the_plan_now_only_inside_the_trial():
    src = _source("cancel_subscription")
    # The mandate is withdrawn immediately in the trial (unchanged), AND the plan now goes with it.
    assert "at_cycle_end=not in_trial" in src
    assert "cancel_at_period_end=not in_trial" in src
    assert "Your access continues until the end of the trial period" not in src
    assert "now on the Free plan" in src


def test_the_webhook_downgrades_a_trial_revoked_from_the_bank_or_upi_app():
    src = inspect.getsource(billing)
    block = src[src.index('elif event_name in ("subscription.cancelled", "subscription.completed")'):]
    block = block[: block.index("_update_subscription_row(")]
    # Decided from the ledger: an is_trial subscription that never reached `active`.
    assert 'bool(sub_row.get("is_trial"))' in block
    for state in ('"created"', '"authenticated"', '"trialing"'):
        assert state in block
    assert '"active"' not in block, "a converted subscription must keep its paid period"
    assert '"subscription_tier": "free"' in block
    assert '"cancel_at_period_end": not trial_never_converted' in block


def test_the_terms_were_re_versioned_for_the_change():
    assert legal_documents.LEGAL_VERSION == "2026-11-25"
    docs = open("algo22-terminal/src/legal/documents.js", encoding="utf-8").read()
    assert "export const LEGAL_VERSION = '2026-11-25';" in docs
    assert "You keep access for the remainder of the 10 days you paid for" not in docs
    assert "You keep access for the rest of the trial period" not in docs
    assert "YOUR PAID PLAN ENDS AT ONCE" in docs
