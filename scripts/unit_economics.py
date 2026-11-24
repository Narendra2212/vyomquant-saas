"""PRICING-MARGIN-01 — what one paying user can cost us, and the 50% margin every plan must keep.

Run it to print the current table:  python -m scripts.unit_economics

The owner's rule (2026-11-24): after GST, the payment gateway, AWS and every other cost, each
paid plan must keep at least 50% margin PER USER. This module is the model behind that rule.
`tests/test_pricing_margin01_every_plan_keeps_half.py` evaluates it against the quotas
`SubscriptionEngine` actually enforces and the per-run compute caps `ml_training_policy` actually
applies, so a quota or cap that would break the margin fails the build instead of shipping.

WORST CASE, NOT AVERAGE. A plan's cost is computed with every quota used to the limit, every
optimization and training run hitting its time cap, and the payment taken on the dearest rail.
Average users cost far less; the point of a guardrail is that even the heaviest user of a plan
cannot push it below the line.

EVERY NUMBER BELOW IS AN ASSUMPTION WITH A SOURCE, AND THE ONE MOST WORTH MEASURING IS
`BOT_*`: a running bot (live or paper) is the dominant cost of every paid plan. It is an
engineering estimate (a 1–10 s polling loop on a shared worker), not a CloudWatch measurement —
AWS access was not available when this was written. Measure CPU and memory per running bot in
production and update it; if it is lower, quotas can be raised and the test will say by how much.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Mapping

# ── Revenue side ────────────────────────────────────────────────────────────────────────────
#: Published INR prices include 18% GST (Terms §, `legal/documents.js`), so revenue is price/1.18.
GST_RATE = 0.18
#: Razorpay's dearest rail: international cards, 3% + 18% GST on the fee. Domestic UPI/cards are
#: 2% + GST (2.36%); the worst case is used so a foreign card cannot break the margin.
GATEWAY_FEE_RATE = 0.03 * 1.18
#: The margin every paid plan must keep, as a share of revenue after GST.
TARGET_MARGIN = 0.50

# ── AWS unit prices (ap-southeast-1, Fargate Linux/x86, on-demand, public price list) ──────
USD_INR = 85.0
FARGATE_VCPU_HOUR_USD = 0.05056
FARGATE_GB_HOUR_USD = 0.00553
HOURS_PER_MONTH = 730

#: One running bot (live or paper), 24/7: CPU share and memory on a shared worker, plus a share of
#: Redis, logs and egress. ESTIMATE — see the module docstring.
BOT_VCPU = 0.005
BOT_MEMORY_GB = 0.0625
BOT_SHARED_USD_MONTH = 0.05

#: One backtest: up to 3 minutes on the 0.5 vCPU / 1 GB backtest worker.
BACKTEST_SECONDS = 180
BACKTEST_WORKER = (0.5, 1.0)          # (vCPU, GB)
#: Optimization trials run on the backtest worker; ML training on the 2 vCPU / 8 GB worker.
OPTIMIZATION_WORKER = (0.5, 1.0)
TRAINING_WORKER = (2.0, 8.0)

# ── Everything that is not per-resource ─────────────────────────────────────────────────────
#: Fixed platform cost (API ×2, market data, workers, Redis, load balancer, NAT, Supabase,
#: monitoring): about $600/month, spread over a planning base of 1,000 paying users.
FIXED_PLATFORM_USD_MONTH = 600.0
PLANNING_PAID_USERS = 1000
#: Free users are carried by paid ones: ~5 free per paid, using ~12% of the Free worst case.
FREE_SUBSIDY_INR_PER_PAID_USER = 30.0
#: Per-user database rows, storage, email and monitoring.
PER_USER_OVERHEAD_INR = 10.0


def _worker_inr_per_hour(worker) -> float:
    vcpu, gb = worker
    return (vcpu * FARGATE_VCPU_HOUR_USD + gb * FARGATE_GB_HOUR_USD) * USD_INR


def bot_inr_per_month() -> float:
    hourly = BOT_VCPU * FARGATE_VCPU_HOUR_USD + BOT_MEMORY_GB * FARGATE_GB_HOUR_USD
    return (hourly * HOURS_PER_MONTH + BOT_SHARED_USD_MONTH) * USD_INR


def backtest_inr() -> float:
    return _worker_inr_per_hour(BACKTEST_WORKER) * BACKTEST_SECONDS / 3600


def optimization_inr(max_total_seconds: int, max_concurrent_trials: int) -> float:
    """One optimization search at its time cap, every concurrent trial on its own worker share."""
    return _worker_inr_per_hour(OPTIMIZATION_WORKER) * max_total_seconds * max(1, max_concurrent_trials) / 3600


def training_inr(max_duration_seconds: int) -> float:
    return _worker_inr_per_hour(TRAINING_WORKER) * max_duration_seconds / 3600


def fixed_share_inr() -> float:
    return FIXED_PLATFORM_USD_MONTH * USD_INR / PLANNING_PAID_USERS


@dataclass(frozen=True)
class PlanEconomics:
    plan: str
    price_inr: float
    revenue_inr: float          # after GST
    gateway_inr: float
    variable_inr: float         # worst-case compute
    fixed_inr: float            # platform share + free subsidy + per-user overhead
    lines: Mapping[str, float]

    @property
    def cost_inr(self) -> float:
        return self.gateway_inr + self.variable_inr + self.fixed_inr

    @property
    def margin(self) -> float:
        return (self.revenue_inr - self.cost_inr) / self.revenue_inr if self.revenue_inr else 0.0


def plan_economics(plan: str, price_inr: float, quotas: Mapping[str, int],
                   search_caps, training_caps) -> PlanEconomics:
    """Worst-case monthly economics of ONE user on ``plan``.

    ``quotas`` uses ``Resource`` values; ``search_caps`` / ``training_caps`` are the plan's
    ``ml_training_policy`` tier caps (attributes ``max_total_seconds``, ``max_concurrent_trials``,
    ``max_duration_seconds``). Unlimited quotas (negative) are not modelled and raise.
    """
    def q(name: str) -> int:
        value = int(quotas.get(name, 0) or 0)
        if value < 0:
            raise ValueError(f"{plan}: unlimited {name} cannot be costed; give it a number.")
        return value

    bots = q("bots") + q("paper_strategies")
    lines: Dict[str, float] = {
        "running bots": bots * bot_inr_per_month(),
        "backtests": q("backtests") * backtest_inr(),
        "optimizations": q("optimizations") * optimization_inr(
            int(getattr(search_caps, "max_total_seconds", 0)),
            int(getattr(search_caps, "max_concurrent_trials", 0)),
        ),
        "ml trainings": q("ml_trainings") * training_inr(
            int(getattr(training_caps, "max_duration_seconds", 0))
        ),
    }
    revenue = price_inr / (1 + GST_RATE)
    fixed = fixed_share_inr() + FREE_SUBSIDY_INR_PER_PAID_USER + PER_USER_OVERHEAD_INR
    return PlanEconomics(
        plan=plan,
        price_inr=price_inr,
        revenue_inr=revenue,
        gateway_inr=price_inr * GATEWAY_FEE_RATE,
        variable_inr=sum(lines.values()),
        fixed_inr=fixed,
        lines=lines,
    )


def _main() -> None:  # pragma: no cover - a reporting CLI
    from backend_app.backend.ml_training_policy import ML_TIER_CAPS, ML_TIER_SEARCH_CAPS
    from backend_app.core.entitlement_engine import PlanMapper
    from backend_app.core.subscription_engine import SubscriptionEngine

    print(f"Unit costs: running bot Rs {bot_inr_per_month():.1f}/month, backtest Rs "
          f"{backtest_inr():.2f}, fixed share Rs {fixed_share_inr():.0f}/paid user")
    for key in ("starter", "pro", "enterprise"):
        config = SubscriptionEngine.get_plan_config(key)
        tier = PlanMapper.billing_to_tenant(key)
        e = plan_economics(config.name, config.pricing["INR"] / 100, config.quotas,
                           ML_TIER_SEARCH_CAPS[tier], ML_TIER_CAPS[tier])
        print(f"{e.plan:10s} Rs {e.price_inr:5.0f}: revenue after GST Rs {e.revenue_inr:5.0f}, "
              f"worst-case cost Rs {e.cost_inr:5.0f}, margin {e.margin:.1%}")


if __name__ == "__main__":  # pragma: no cover
    _main()
