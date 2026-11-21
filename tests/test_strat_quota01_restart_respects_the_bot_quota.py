"""STRAT-QUOTA-01 -- a deployment flipped back to ``running`` is not restarted past the quota.

``strategy_deployments.status`` is owner-writable through PostgREST, and the fleet restarts
whatever the table says is running: every minute for rows no process owns, and at boot. So a
user on a 1-bot plan could PATCH a stopped deployment back to ``running`` beside their live bot
and the sweep would start it. Both restart paths now refuse the deployments outside the plan
limit; the strategies deployed longest keep their slots.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from backend_app.backend import deployment_quota as dq
from backend_app.backend.fleet_manager import FleetManager


def _ago(minutes):
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()


def _row(id_, strategy, started_min, status="running", user="u1", env="live", symbol=None):
    return {"id": id_, "strategy_id": strategy, "user_id": user, "environment": env,
            "status": status, "exchange_symbol": symbol or f"{strategy}/USDT",
            "started_at": _ago(started_min), "created_at": _ago(started_min),
            "updated_at": _ago(10)}


class _Store:
    def __init__(self, rows):
        self.rows, self.failed, self.stopped = rows, [], []

    async def rows_in(self, statuses):
        return [r for r in self.rows if r["status"] in statuses]

    async def mark_stopped(self, dep_id):
        self.stopped.append(dep_id)
        return True

    async def mark_failed(self, dep_id, reason):
        self.failed.append((dep_id, reason))
        return True


def _fleet(rows, limits):
    fleet = FleetManager.__new__(FleetManager)
    fleet._active_fleet = {}
    store = _Store(rows)
    fleet._store = lambda: store
    started = []

    async def _start(user, symbol, blueprint, *, paper_trading):
        started.append(symbol)
        return True, "ok"

    async def _limit(user_id, env):
        return limits.get((user_id, env))

    fleet.start_bot = _start
    fleet.quota_limit_for = _limit
    return fleet, store, started




def test_the_sweep_refuses_a_flipped_back_deployment_beyond_the_limit():
    # A is the bot the user deployed (60 min ago), owned by another process. B was stopped and
    # PATCHed back to running; nothing owns it, so the sweep would have started it.
    rows = [_row("dA", "A", 60), _row("dB", "B", 5)]
    fleet, store, started = _fleet(rows, {("u1", "live"): 1})
    claims = {"A/USDT": True, "B/USDT": False}
    with patch("backend_app.core.bot_ownership.claim_is_live", lambda _u, s: claims[s]):
        outcome = asyncio.run(fleet.resume_orphaned_deployments(lambda r: ({"symbol": r["exchange_symbol"]}, False)))
    assert started == []
    assert [d for d, _ in store.failed] == ["dB"]
    assert "limit" in store.failed[0][1]
    assert outcome["over_quota"] == 1


def test_within_the_limit_the_sweep_still_restarts_an_orphan():
    rows = [_row("dA", "A", 60), _row("dB", "B", 5)]
    fleet, store, started = _fleet(rows, {("u1", "live"): 2})
    with patch("backend_app.core.bot_ownership.claim_is_live", lambda *_a: False):
        asyncio.run(fleet.resume_orphaned_deployments(lambda r: ({"symbol": r["exchange_symbol"]}, False)))
    assert sorted(started) == ["A/USDT", "B/USDT"] and store.failed == []


def test_at_boot_the_senior_bot_starts_and_the_extra_one_is_refused():
    rows = [_row("dA", "A", 60), _row("dB", "B", 5)]
    fleet, store, started = _fleet(rows, {("u1", "live"): 1})
    with patch("backend_app.core.bot_ownership.claim_is_live", lambda *_a: False):
        outcome = asyncio.run(fleet.resume_deployments(lambda r: ({"symbol": r["exchange_symbol"]}, False)))
    assert started == ["A/USDT"]
    assert [d for d, _ in store.failed] == ["dB"] and outcome["over_quota"] == 1


def test_at_boot_an_over_quota_bot_running_elsewhere_is_left_alone():
    rows = [_row("dA", "A", 60), _row("dB", "B", 5)]
    fleet, store, started = _fleet(rows, {("u1", "live"): 1})
    with patch("backend_app.core.bot_ownership.claim_is_live", lambda _u, s: s == "B/USDT"):
        asyncio.run(fleet.resume_deployments(lambda r: ({"symbol": r["exchange_symbol"]}, False)))
    assert store.failed == []


def test_an_unreadable_plan_refuses_nothing():
    async def _boom(*_a):
        raise RuntimeError("db down")
    rows = [_row("dA", "A", 60), _row("dB", "B", 5)]
    assert asyncio.run(dq.over_quota_deployment_ids(rows, _boom)) == set()


def test_paused_bots_hold_their_slot_and_paper_is_counted_separately():
    rows = [
        _row("dA", "A", 60, status="paused"),          # holds the one live slot
        _row("dB", "B", 5),                             # live, over
        _row("dP", "P", 1, env="paper"),                # paper, own limit
        _row("dS", "S", 90, status="stopped"),          # not counted
    ]
    limits = {("u1", "live"): 1, ("u1", "paper"): 1}
    async def _limit(u, e):
        return limits[(u, e)]
    assert asyncio.run(dq.over_quota_deployment_ids(rows, _limit)) == {"dB"}


def test_two_deployments_of_one_strategy_use_one_slot_and_unlimited_is_unlimited():
    rows = [_row("d1", "A", 60), _row("d2", "A", 5, symbol="A2/USDT"), _row("d3", "B", 1)]
    async def _one(*_a):
        return 1
    async def _unlimited(*_a):
        return -1
    assert asyncio.run(dq.over_quota_deployment_ids(rows, _one)) == {"d3"}
    assert asyncio.run(dq.over_quota_deployment_ids(rows, _unlimited)) == set()


def test_users_are_counted_separately():
    rows = [_row("d1", "A", 60, user="u1"), _row("d2", "B", 5, user="u2")]
    async def _one(*_a):
        return 1
    assert asyncio.run(dq.over_quota_deployment_ids(rows, _one)) == set()
