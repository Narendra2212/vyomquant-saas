"""STRAT-QUOTA-01 -- a deployment the database says is ``running`` is restarted only within quota.

The bot-count quota (``bots`` for live, ``paper_strategies`` for paper) was enforced when a
deployment was CREATED through the API. But ``strategy_deployments.status`` is owner-writable
through PostgREST (the backend's own writes use the caller's JWT, so the column cannot simply be
revoked), and the fleet restarts whatever the table says is running -- once at boot
(``resume_deployments``) and every minute for rows no process owns
(``resume_orphaned_deployments``). So a user could PATCH stopped deployments back to
``running`` and the sweep would start them, past their plan's limit.

This module decides, from the rows alone, which deployments are over quota. It is applied on
the restart paths, i.e. exactly where a status the API never granted would otherwise become a
running bot. Every order still passes the full live gate; this closes the bot-COUNT bypass.

Rules:

* Counted the way ``usage_ledger`` counts the quota: distinct strategies with a deployment in
  ``deploying`` / ``running`` / ``paused``, per user and environment.
* The strategies that have been deployed LONGEST keep their slots (earliest ``started_at``,
  then ``created_at``, then id). A flipped-back row is newer than the bots already running, so
  it is the one refused, and a legitimate bot is never displaced by it.
* When the plan limit cannot be read, nothing is refused: this is a count limit, not a safety
  control, and an unreadable plan must not stop a paying user's bots on a reboot.
"""
from __future__ import annotations

import inspect
import logging
from typing import Any, Awaitable, Callable, Dict, Iterable, List, Mapping, Optional, Set, Tuple

logger = logging.getLogger(__name__)

#: The statuses the quota counts (``usage_ledger._LIVE_DEPLOYMENT_STATES``).
COUNTED_STATES: Tuple[str, ...] = ("deploying", "running", "paused")

LimitLookup = Callable[[str, str], Awaitable[Optional[int]]]


def environment_of(row: Mapping[str, Any]) -> str:
    env = str(row.get("environment") or row.get("mode") or "").strip().lower()
    return "paper" if env == "paper" else "live"


def _seniority(row: Mapping[str, Any]) -> Tuple[str, str, str]:
    return (
        str(row.get("started_at") or row.get("created_at") or "9999"),
        str(row.get("created_at") or "9999"),
        str(row.get("id") or ""),
    )


async def over_quota_deployment_ids(
    rows: Iterable[Mapping[str, Any]], limit_for: LimitLookup
) -> Set[str]:
    """Ids of the counted deployments that fall outside their owner's plan limit."""
    groups: Dict[Tuple[str, str], List[Mapping[str, Any]]] = {}
    for row in rows:
        if str(row.get("status") or "") not in COUNTED_STATES or not row.get("user_id"):
            continue
        groups.setdefault((str(row["user_id"]), environment_of(row)), []).append(row)

    over: Set[str] = set()
    for (user_id, env), members in groups.items():
        try:
            limit = await limit_for(user_id, env)
        except Exception as exc:  # noqa: BLE001
            logger.warning("STRAT-QUOTA-01: plan limit for %s unreadable (%s); not enforced.",
                           user_id, exc)
            limit = None
        if limit is None or limit < 0:
            continue
        first_seen: Dict[str, Tuple[str, str, str]] = {}
        for row in members:
            key = str(row.get("strategy_id") or row.get("id"))
            first_seen[key] = min(first_seen.get(key, _seniority(row)), _seniority(row))
        ranked = sorted(first_seen, key=lambda k: first_seen[k])
        allowed = set(ranked[:limit])
        for row in members:
            if str(row.get("strategy_id") or row.get("id")) not in allowed:
                over.add(str(row["id"]))
    return over


async def plan_limit(user_id: str, env: str, supabase: Any = None) -> Optional[int]:
    """The user's effective bot / paper-strategy limit; -1 for unlimited; None if unreadable."""
    from backend_app.core.subscription_dependencies import get_plan_context
    from backend_app.core.subscription_engine import Resource, SubscriptionEngine

    if supabase is None:
        from backend_app.core.dependencies import get_service_supabase

        supabase = get_service_supabase()
    ctx = get_plan_context(user_id, supabase)
    ctx = await ctx if inspect.isawaitable(ctx) else ctx
    resource = Resource.PAPER_STRATEGIES.value if env == "paper" else Resource.BOTS.value
    limit = SubscriptionEngine.get_effective_quotas(ctx.plan, ctx.overrides).get(resource, 0)
    if SubscriptionEngine.is_unlimited(limit):
        return -1
    return int(limit)
