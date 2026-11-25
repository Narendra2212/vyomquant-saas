"""BILL-MANDATE-01: the trial checkout registers a ten-year mandate, not a century-long one.

Production, 2026-11-25: Razorpay's checkout read "₹1 now ... then ₹499 every month until
9 Nov 2126". ``total_count`` was 1200 for both intervals -- 1200 months is 100 years, Razorpay's
documented maximum subscription length, and 1200 years on the yearly plan. The ₹1 authentication
failed at the gateway. A mandate is now ``TOTAL_CYCLES`` = ten years of either interval, and the
end of one is announced to the customer instead of passing silently.
"""
from datetime import datetime, timezone

import pytest

from backend_app.core import razorpay_subscriptions as rs
from tests.test_trial_retry01_abandoned_trial_can_be_retried import FakeDB, FakeRazorpay, USER


def _start(interval):
    import asyncio
    from unittest.mock import patch

    db, rzp = FakeDB(), FakeRazorpay()

    async def _plan(*_a, **_k):
        return f"plan_starter_{interval}"

    with patch.object(rs, "_client", lambda: rzp), patch.object(rs, "ensure_gateway_plan", _plan):
        asyncio.run(
            rs.create_trial_subscription(
                sb=db, user_id=USER, user_email=None, plan_key="starter",
                billing_interval=interval, currency="INR", renewal_amount_minor=49900,
            )
        )
    return rzp.created[-1]


@pytest.mark.parametrize("interval,count", [("month", 120), ("year", 10)])
def test_the_mandate_runs_ten_years_of_either_interval(interval, count):
    payload = _start(interval)
    assert payload["total_count"] == count
    # The trial still starts the cycle after the ₹1 authentication, and the ₹1 is still an addon.
    assert payload["addons"][0]["item"]["amount"] == 100


@pytest.mark.parametrize("interval,months_per_cycle", [("month", 1), ("year", 12)])
def test_the_last_debit_is_a_decade_out_never_near_razorpays_100_year_ceiling(
    interval, months_per_cycle
):
    payload = _start(interval)
    start = datetime.fromtimestamp(payload["start_at"], tz=timezone.utc)
    months = payload["total_count"] * months_per_cycle
    end_year = start.year + (start.month - 1 + months) // 12
    assert end_year - start.year <= 10
    assert end_year < start.year + 100


def test_every_billing_interval_razorpay_can_bill_has_a_term():
    assert set(rs.TOTAL_CYCLES) == set(rs._RAZORPAY_PERIOD)
    assert all(0 < n for n in rs.TOTAL_CYCLES.values())


def test_a_completed_mandate_is_a_customer_notification_that_cannot_be_muted():
    from backend_app.core import notification_dispatcher as nd

    source = open("backend_app/routers/billing.py", encoding="utf-8").read()
    assert 'event_type="subscription_mandate_completed"' in source
    mapping = next(
        value for name, value in vars(nd).items()
        if isinstance(value, dict) and "trial_started" in value
    )
    assert "subscription_mandate_completed" in mapping
    assert mapping["subscription_mandate_completed"] is None  # no preference can suppress it
