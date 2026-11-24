"""PRICING-MARGIN-01 — every paid plan keeps at least 50% margin for its HEAVIEST possible user.

Reads the quotas `SubscriptionEngine` enforces and the per-run compute caps `ml_training_policy`
applies, and costs one user using all of them (scripts/unit_economics.py). Raising a quota or a
cap past what the price pays for fails here, with the plan's numbers in the message.

Before this rule (2026-11-24) the same model put Trader at 5%, Pro Quant at -119% and Business
at -726% margin for a user at full allowance.
"""
import pytest

from backend_app.backend.ml_training_policy import ML_TIER_CAPS, ML_TIER_SEARCH_CAPS
from scripts import unit_economics as ue
from backend_app.core.entitlement_engine import PlanMapper
from backend_app.core.subscription_engine import SubscriptionEngine

PAID_SELF_SERVE = ["starter", "pro", "enterprise"]


def _economics(plan_key):
    config = SubscriptionEngine.get_plan_config(plan_key)
    price_inr = config.pricing["INR"] / 100
    tier = PlanMapper.billing_to_tenant(plan_key)
    return ue.plan_economics(
        config.name, price_inr, config.quotas, ML_TIER_SEARCH_CAPS[tier], ML_TIER_CAPS[tier]
    )


@pytest.mark.parametrize("plan_key", PAID_SELF_SERVE)
def test_every_paid_plan_keeps_half_its_revenue_at_full_use(plan_key):
    e = _economics(plan_key)
    breakdown = ", ".join(f"{k} ₹{v:.0f}" for k, v in e.lines.items())
    assert e.margin >= ue.TARGET_MARGIN, (
        f"{e.plan} (₹{e.price_inr:.0f}) keeps {e.margin:.1%} margin at full use, below "
        f"{ue.TARGET_MARGIN:.0%}. Revenue after GST ₹{e.revenue_inr:.0f}; cost ₹{e.cost_inr:.0f} = "
        f"gateway ₹{e.gateway_inr:.0f} + fixed ₹{e.fixed_inr:.0f} + compute ({breakdown}). Lower a "
        f"quota or a per-run cap, or raise the price."
    )


def test_the_published_prices_are_the_ones_modelled():
    prices = {k: SubscriptionEngine.get_plan_config(k).pricing["INR"] for k in PAID_SELF_SERVE}
    assert prices == {"starter": 49900, "pro": 99900, "enterprise": 249900}


def test_running_bots_are_the_dominant_cost_and_are_capped():
    """The 24/7 cost: live and paper deployments both run on our workers."""
    for plan_key in PAID_SELF_SERVE:
        quotas = SubscriptionEngine.get_plan_config(plan_key).quotas
        assert quotas["bots"] >= 0 and quotas["paper_strategies"] >= 0, (
            f"{plan_key}: an unlimited bot quota cannot be costed"
        )


def test_the_model_reproduces_the_old_plans_as_unprofitable():
    """A model that called the old allowances profitable would not be guarding anything."""
    old = {
        "starter": dict(bots=3, paper_strategies=3, backtests=100, optimizations=25, ml_trainings=0),
        "enterprise": dict(bots=25, paper_strategies=25, backtests=1500, optimizations=400, ml_trainings=200),
    }
    from types import SimpleNamespace as N

    trader = ue.plan_economics("Trader", 499, old["starter"],
                               N(max_total_seconds=1800, max_concurrent_trials=1), N(max_duration_seconds=0))
    business = ue.plan_economics("Business", 2499, old["enterprise"],
                                 N(max_total_seconds=10_800, max_concurrent_trials=4),
                                 N(max_duration_seconds=3_600))
    assert trader.margin < ue.TARGET_MARGIN
    assert business.margin < 0
