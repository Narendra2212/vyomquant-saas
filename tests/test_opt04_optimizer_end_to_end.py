"""OPT-04: the optimiser varies the strategy it reports on, and the console can reach it.

A live run against production found the chain this file pins, link by link:

1. Trial values were written into ``execution_graph.metadata``, which the backtest reads
   only market identity and risk from - every trial ran the same strategy.
2. The handler built a synchronous ``ccxt.binance()`` the async data engine awaits, so
   every trial failed ("object list can't be used in 'await' expression").
3. Monte Carlo built each "confidence interval" from a one-element list (lower == upper).
4. The quality score read ``max_drawdown`` / ``win_rate``, keys no backtest emits.
5. Any run outlived the 60 s load-balancer timeout; ``/optimize/start`` + a poll fixes that.
"""

from __future__ import annotations

import asyncio
import copy
import json
from typing import Any, Dict, List

import numpy as np
import pytest

from backend_app.backend import optimization_params as op
from backend_app.backend.backtest_runtime import BacktestRuntime
from backend_app.backend.optimization_engine import (
    OptimizationConfig,
    OptimizationEngine,
    OptimizationMethod,
    OptimizationResult,
    ValidationMethod,
    _trial_score,
    bootstrap_trades,
)
from backend_app.core.dependencies import get_current_user, get_request_supabase
from backend_app.routers import strategy_operations as SO

FEED = "n_01M7A0GRT09XS1KD3023JWKH0B"
EMA = "n_01M7A0GRT09XS1KD3023JWKH0C"
CONST = "n_01M7A0GRT09XS1KD3023JWKH0D"
GT = "n_01M7A0GRT09XS1KD3023JWKH0E"
BUY = "n_01M7A0GRT09XS1KD3023JWKH0F"

GRAPH: Dict[str, Any] = {
    "schema_version": 2,
    "name": "OPT-04 fixture",
    "nodes": [
        {"id": FEED, "block_id": "ohlcv_feed", "category": "DATA",
         "params": {"mode": "streaming", "symbol": "SOL/USDT", "timeframe": "1m", "market_type": "spot"}},
        {"id": EMA, "block_id": "ema", "category": "INDICATOR", "params": {"source": "close", "window": 20}},
        {"id": CONST, "block_id": "constant", "category": "MATH", "params": {"value": 30.0}},
        {"id": GT, "block_id": "gt", "category": "LOGIC", "params": {}},
        {"id": BUY, "block_id": "action_buy_market", "category": "ACTION",
         "params": {"quantity": 0.25, "quantity_type": "percent_of_equity"}},
    ],
    "edges": [
        {"id": "e_01M7A0GRT09XS1KD3023JWKH0G", "source": FEED, "target": EMA, "source_port": "close", "target_port": "series"},
        {"id": "e_01M7A0GRT09XS1KD3023JWKH0H", "source": EMA, "target": GT, "source_port": "value", "target_port": "left"},
        {"id": "e_01M7A0GRT09XS1KD3023JWKH0J", "source": CONST, "target": GT, "source_port": "value", "target_port": "right"},
        {"id": "e_01M7A0GRT09XS1KD3023JWKH0K", "source": GT, "target": BUY, "source_port": "out", "target_port": "signal"},
    ],
}


def _tunables(risk=None):
    return op.tunable_parameters(copy.deepcopy(GRAPH), SO._current_risk(risk))


# ---------------------------------------------------------------------------
# 1. What may be searched, and how a trial is applied
# ---------------------------------------------------------------------------


class TestTheSearchSpaceIsTheStrategysOwn:
    def test_numeric_block_params_and_risk_are_offered_market_and_orders_are_not(self):
        keys = {t["key"] for t in _tunables()}
        assert f"{EMA}.window" in keys
        assert f"{CONST}.value" in keys
        assert {"risk.stop_loss_pct", "risk.take_profit_pct", "risk.position_size_pct"} <= keys
        # Market identity and order sizing on the ACTION block are not strategy logic.
        assert not any(k.startswith(FEED) or k.startswith(BUY) for k in keys)

    def test_block_bounds_and_kind_come_from_the_registry(self):
        ema = next(t for t in _tunables() if t["key"] == f"{EMA}.window")
        assert ema["kind"] == "integer" and ema["value"] == 20
        assert ema["min"] == 2 and ema["max"] == 1000

    def test_risk_values_report_what_the_backtest_would_apply(self):
        by_key = {t["key"]: t for t in _tunables({"stop_loss_pct": 0.03})}
        assert by_key["risk.stop_loss_pct"]["value"] == 0.03
        assert by_key["risk.take_profit_pct"]["value"] == 0.15  # documented default

    def test_an_unknown_key_is_refused_not_ignored(self):
        with pytest.raises(op.SearchSpaceError) as exc:
            op.validate_search_space({"rsi_window": {"range": [10, 30], "n_points": 3}}, _tunables())
        assert exc.value.code == "UNKNOWN_PARAMETER"

    def test_a_value_outside_the_blocks_bounds_is_refused(self):
        with pytest.raises(op.SearchSpaceError) as exc:
            op.validate_search_space({f"{EMA}.window": {"values": [1, 5]}}, _tunables())
        assert exc.value.code == "PARAMETER_OUT_OF_BOUNDS"

    def test_integer_candidates_are_rounded_and_deduplicated(self):
        space = op.validate_search_space({f"{EMA}.window": {"range": [10, 11], "n_points": 5}}, _tunables())
        assert space[f"{EMA}.window"] == [10, 11]

    def test_dates_riding_in_parameters_are_not_parameters(self):
        space = op.validate_search_space(
            {f"{CONST}.value": {"values": [20, 40]}, "start_date": "2024-01-01", "end_date": "2024-02-01"},
            _tunables(),
        )
        assert list(space) == [f"{CONST}.value"]

    def test_an_empty_space_is_refused(self):
        with pytest.raises(op.SearchSpaceError) as exc:
            op.validate_search_space({}, _tunables())
        assert exc.value.code == "EMPTY_SEARCH_SPACE"

    def test_apply_edits_a_copy_and_keeps_integer_params_integers(self):
        original = copy.deepcopy(GRAPH)
        graph, risk = op.apply_parameters(
            GRAPH, {"take_profit_pct": 0.2},
            {f"{EMA}.window": 34.0, f"{CONST}.value": 55, "risk.stop_loss_pct": 0.02},
        )
        params = {n["id"]: n["params"] for n in graph["nodes"]}
        assert params[EMA]["window"] == 34 and isinstance(params[EMA]["window"], int)
        assert params[CONST]["value"] == 55.0
        assert risk == {"take_profit_pct": 0.2, "stop_loss_pct": 0.02}
        assert GRAPH == original

    def test_each_trial_compiles_to_an_engine_graph_carrying_its_values(self):
        graph, risk = op.apply_parameters(GRAPH, None, {f"{EMA}.window": 34, "risk.stop_loss_pct": 0.02})
        package = BacktestRuntime().build_version_package(
            {"graph_json": graph}, strategy_id="s", version="v1", strategy_risk=risk
        )
        ema = next(n for n in package.execution_graph.nodes if n["id"] == EMA)
        # The compiler's canonical -> engine rename happened, with the trial's value.
        assert ema["params"]["period"] == 34
        assert package.metadata["symbols"] == ["SOL/USDT"]
        assert package.metadata["timeframe"] == "1m"
        assert package.metadata["risk"] == {"stop_loss_pct": 0.02}


# ---------------------------------------------------------------------------
# 2. The engine runs each trial's own package
# ---------------------------------------------------------------------------


def _trades(pnls: List[float]) -> List[Dict[str, Any]]:
    return [{"net_pnl": p} for p in pnls]


class ScriptedRuntime:
    """Returns a result derived from the package it is handed, and records every package."""

    def __init__(self):
        self.packages: List[Any] = []

    async def run_backtest(self, *, strategy_package, **_):
        self.packages.append(strategy_package)
        ema = next(n for n in strategy_package.execution_graph.nodes if n["id"] == EMA)
        period = ema["params"]["period"]
        # A deterministic fake: the shorter the EMA, the better - so the search must pick it.
        sharpe = 3.0 - period / 10
        return {
            "backtest_id": f"bt-{len(self.packages)}",
            "results": {
                "sharpe_ratio": sharpe,
                "total_return_pct": sharpe * 10,
                "max_drawdown_pct": 12.0,
                "win_rate_pct": 60.0,
                "trades": _trades([100.0, -50.0, 80.0, -20.0, 40.0]),
            },
        }


def _engine(runtime: ScriptedRuntime):
    engine = OptimizationEngine()
    engine.set_backtest_runtime(runtime)
    builder_runtime = BacktestRuntime()

    def build(params):
        graph, risk = op.apply_parameters(GRAPH, None, params)
        return builder_runtime.build_version_package(
            {"graph_json": graph}, strategy_id="s", version="v1", strategy_risk=risk
        )

    engine.set_package_builder(build)
    base = builder_runtime.build_version_package({"graph_json": GRAPH}, strategy_id="s", version="v1", strategy_risk=None)
    return engine, base


def _config(**overrides):
    cfg = OptimizationConfig(
        method=OptimizationMethod.GRID_SEARCH,
        validation_method=ValidationMethod.TIME_SERIES_CV,
        parameters={f"{EMA}.window": {"values": [10, 20, 30]}, "start_date": "2024-01-01", "end_date": "2024-02-01"},
        n_iterations=3,
        run_walk_forward=False,
        run_sensitivity=False,
        run_benchmark=False,
        n_monte_carlo=200,
        monte_carlo_seed=7,
    )
    for k, v in overrides.items():
        setattr(cfg, k, v)
    return cfg


def _run(coro):
    return asyncio.run(coro)


class TestTrialsDiffer:
    def test_every_trial_backtests_its_own_parameters_and_the_best_one_wins(self):
        runtime = ScriptedRuntime()
        engine, base = _engine(runtime)
        report = _run(engine.generate_research_report(base, _config(), {"id": "u"}, "s", "v-id", "v1", None))
        periods = [next(n for n in p.execution_graph.nodes if n["id"] == EMA)["params"]["period"]
                   for p in runtime.packages]
        assert periods[:3] == [10, 20, 30]
        assert {r.metrics["sharpe_ratio"] for r in report.optimization_results} == {2.0, 1.0, 0.0}
        assert report.best_parameters == {f"{EMA}.window": 10}

    def test_flags_off_means_those_analyses_do_not_run(self):
        runtime = ScriptedRuntime()
        engine, base = _engine(runtime)
        report = _run(engine.generate_research_report(
            base, _config(run_monte_carlo=False), {"id": "u"}, "s", "v-id", "v1", None
        ))
        assert report.walk_forward_results == []
        assert report.sensitivity_results == []
        assert report.monte_carlo_results == []
        assert report.benchmark_comparison == {}
        assert len(runtime.packages) == 3  # the three trials, nothing else

    def test_without_a_builder_the_legacy_metadata_path_is_unchanged(self):
        engine = OptimizationEngine()
        _, base = _engine(ScriptedRuntime())
        modified = engine._modify_package_parameters(base, {"x": 1})
        assert modified.execution_graph.metadata["x"] == 1


# ---------------------------------------------------------------------------
# 3. Monte Carlo is a real distribution
# ---------------------------------------------------------------------------


class TestMonteCarlo:
    def test_bootstrap_is_seeded_and_its_band_has_width(self):
        a = bootstrap_trades([100.0, -50.0, 80.0, -20.0, 40.0], 10_000.0, 500, seed=3)
        b = bootstrap_trades([100.0, -50.0, 80.0, -20.0, 40.0], 10_000.0, 500, seed=3)
        assert a == b
        low, high = a["confidence_intervals"]["total_return_pct"]
        assert low < high
        assert 0.0 <= a["metrics"]["probability_of_loss_pct"] <= 100.0
        dd_low, dd_high = a["confidence_intervals"]["max_drawdown_pct"]
        assert 0.0 <= dd_low <= dd_high <= 100.0

    def test_mean_return_matches_the_trades_expectation(self):
        pnl = [100.0, -50.0, 80.0, -20.0, 40.0]
        out = bootstrap_trades(pnl, 10_000.0, 20_000, seed=1)
        expected = np.mean(pnl) * len(pnl) / 10_000.0 * 100.0
        assert out["metrics"]["total_return_pct"] == pytest.approx(expected, rel=0.05)

    def test_it_resamples_the_best_trials_trades_without_another_backtest(self):
        runtime = ScriptedRuntime()
        engine, base = _engine(runtime)
        report = _run(engine.generate_research_report(base, _config(), {"id": "u"}, "s", "v-id", "v1", None))
        mc = report.monte_carlo_results[0]
        assert mc.n_simulations == 200
        assert mc.scenario_params["method"] == "trade_bootstrap"
        assert mc.scenario_params["parameters"] == {f"{EMA}.window": 10}
        assert mc.scenario_params["n_trades"] == 5
        low, high = mc.confidence_intervals["total_return_pct"]
        assert low < high
        assert len(runtime.packages) == 3

    def test_fewer_than_two_trades_reports_no_distribution_rather_than_a_fake_one(self):
        class OneTrade(ScriptedRuntime):
            async def run_backtest(self, **kw):
                out = await super().run_backtest(**kw)
                out["results"]["trades"] = _trades([10.0])
                return out

        engine, base = _engine(OneTrade())
        report = _run(engine.generate_research_report(base, _config(), {"id": "u"}, "s", "v-id", "v1", None))
        mc = report.monte_carlo_results[0]
        assert mc.n_simulations == 0 and mc.confidence_intervals == {}
        assert "fewer than two" in mc.scenario_params["reason"]
        # No band means robustness is unknown (0.5), not perfect.
        assert report.strategy_score["robustness"] == 0.5


# ---------------------------------------------------------------------------
# 4. The score reads keys backtests actually emit
# ---------------------------------------------------------------------------


class TestScoreReadsRealKeys:
    def _result(self, **metrics):
        return OptimizationResult(trial_id="t", parameters={}, metrics=metrics, backtest_id="b", execution_time_seconds=0)

    def test_drawdown_and_win_rate_are_read_from_their_pct_keys(self):
        engine = OptimizationEngine()
        score = engine._calculate_strategy_score(
            [self._result(sharpe_ratio=1.0, max_drawdown_pct=25.0, win_rate_pct=40.0)], [], []
        )
        assert score["risk"] == pytest.approx(0.5)
        assert score["consistency"] == pytest.approx(0.4)

    def test_an_unmeasured_sharpe_neither_crashes_nor_wins(self):
        assert _trial_score({"sharpe_ratio": None, "total_return_pct": 5}) < _trial_score({"sharpe_ratio": -1})
        engine = OptimizationEngine()
        best = engine._get_best_parameters([
            OptimizationResult("a", {"p": 1}, {"sharpe_ratio": None}, "b", 0),
            OptimizationResult("b", {"p": 2}, {"sharpe_ratio": 0.5}, "b", 0),
        ])
        assert best == {"p": 2}

    def test_a_negative_sharpe_does_not_produce_a_negative_return_score(self):
        engine = OptimizationEngine()
        score = engine._calculate_strategy_score([self._result(sharpe_ratio=-3.0)], [], [])
        assert score["return"] == 0.0


# ---------------------------------------------------------------------------
# 5. The routes
# ---------------------------------------------------------------------------

OWNER = {"id": "11111111-1111-4111-8111-111111111111", "email": "qa@example.com"}
STRATEGY_ID = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa"
VERSION_ID = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb"


class _Result:
    def __init__(self, data):
        self.data = data


class _Table:
    def __init__(self, store, name):
        self.store, self.name, self.filters, self.payload = store, name, [], None

    def select(self, *_a, **_k):
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, *_a, **_k):
        return self

    def insert(self, payload):
        # PostgREST sends the payload as JSON. Serialise it here as the real client does, so
        # a numpy scalar reaching an insert fails this suite instead of production (it did:
        # "Object of type bool_ is not JSON serializable" after every run's last backtest).
        json.dumps(payload)
        self.payload = payload
        return self

    def execute(self):
        if self.payload is not None:
            self.store.setdefault("inserted", []).append((self.name, self.payload))
            return _Result([self.payload])
        rows = [r for r in self.store.get(self.name, []) if all(str(r.get(c)) == str(v) for c, v in self.filters)]
        return _Result(rows)


class _Supabase:
    def __init__(self, store):
        self.store = store

    def table(self, name):
        return _Table(self.store, name)


class FakeService:
    def __init__(self):
        version = {
            "id": VERSION_ID, "strategy_id": STRATEGY_ID, "version": "v1.0",
            "graph_json": copy.deepcopy(GRAPH), "is_current": True,
        }
        self.store = {"strategy_versions": [version]}
        self.strategy = {"id": STRATEGY_ID, "user_id": OWNER["id"], "symbol": "SOL/USDT",
                         "timeframe": "1m", "risk": {}, "archived_at": None, "current_version": version}

    async def get_strategy(self, user, strategy_id):
        if strategy_id != STRATEGY_ID or user["id"] != OWNER["id"]:
            return None
        return {"strategy": self.strategy, "version": self.strategy["current_version"],
                "deployments": [], "performance": {}}

    def _get_supabase(self, user):
        return _Supabase(self.store)


class _Budget:
    def to_dict(self):
        return {"requested": 3, "allowed": 50}


class SlowRuntime(BacktestRuntime):
    """The real package builder, a scripted run that takes a moment."""

    def __init__(self):
        super().__init__()
        self.scripted = ScriptedRuntime()

    async def run_backtest(self, **kw):
        await asyncio.sleep(0.05)
        return await self.scripted.run_backtest(**kw)


@pytest.fixture
def client(monkeypatch):
    from fastapi.testclient import TestClient

    from backend_app.backend import strategy_archive as archive
    from backend_app.core.rate_limit import limiter
    from backend_app.main import app

    service = FakeService()

    async def get_service():
        return service

    async def feed():
        return object()

    async def budget(*_a, **_k):
        return _Budget()

    def engine_for(body):
        runtime = SlowRuntime()
        engine = OptimizationEngine()
        engine.set_backtest_runtime(runtime)
        return engine, runtime

    monkeypatch.setattr(SO, "get_strategy_service", get_service)
    monkeypatch.setattr(SO, "_backtest_exchange_instance", feed)
    monkeypatch.setattr(SO, "_approved_search_budget", budget)
    monkeypatch.setattr(SO, "_optimization_engine_for", engine_for)
    monkeypatch.setattr(archive, "assert_strategy_not_archived", lambda *a, **k: None)
    limiter.reset()
    app.dependency_overrides[get_current_user] = lambda: OWNER
    app.dependency_overrides[get_request_supabase] = lambda: None
    app.dependency_overrides[SO.require_optimization] = lambda: None
    app.dependency_overrides[SO.check_optimization_quota] = lambda: None
    try:
        c = TestClient(app, raise_server_exceptions=False)
        c.service = service
        c.app_ = app
        yield c
    finally:
        app.dependency_overrides.clear()
        limiter.reset()


BODY = {
    "parameters": {f"{EMA}.window": {"values": [10, 20, 30]}},
    "start_date": "2024-01-01",
    "end_date": "2024-02-01",
    "n_iterations": 3,
    "run_walk_forward": False,
    "run_sensitivity": False,
    "run_benchmark": False,
    "n_monte_carlo": 50,
}


class TestRoutes:
    def test_parameters_lists_the_strategys_tunables(self, client):
        res = client.get(f"/api/strategies/{STRATEGY_ID}/optimize/parameters")
        assert res.status_code == 200, res.text
        keys = [p["key"] for p in res.json()["parameters"]]
        assert f"{EMA}.window" in keys and "risk.stop_loss_pct" in keys

    def test_execution_graph_is_optional_and_the_stored_version_is_optimised(self, client):
        res = client.post(f"/api/strategies/{STRATEGY_ID}/optimize", json=BODY)
        assert res.status_code == 200, res.text
        report = res.json()["research_report"]
        assert report["best_parameters"] == {f"{EMA}.window": 10}
        # Trial payloads are figures only - no trade lists or curves in the stored report.
        assert "trades" not in report["optimization_results"][0]["metrics"]
        inserted = [p for name, p in client.service.store["inserted"] if name == "strategy_research_reports"]
        assert len(inserted) == 1 and inserted[0]["version_id"] == VERSION_ID

    def test_a_numpy_score_below_the_gate_still_stores_the_report(self, client, monkeypatch):
        # Production: the score is a numpy float, so `score >= 0.6` is a numpy bool_. Below the
        # gate, `np.False_ and ...` short-circuits to that bool_, which reached the insert and
        # failed every run after its last backtest. The fake insert serialises like PostgREST.
        real = OptimizationEngine._calculate_strategy_score

        def numpy_score(self, *a, **k):
            score = real(self, *a, **k)
            return {key: np.float64(0.3) for key in score}

        monkeypatch.setattr(OptimizationEngine, "_calculate_strategy_score", numpy_score)
        res = client.post(f"/api/strategies/{STRATEGY_ID}/optimize", json=BODY)
        assert res.status_code == 200, res.text
        assert res.json()["deployment_approved"] is False
        inserted = [p for name, p in client.service.store["inserted"] if name == "strategy_research_reports"]
        assert len(inserted) == 1 and inserted[0]["deployment_approved"] is False

    def test_an_unknown_parameter_is_a_422_before_anything_runs(self, client):
        res = client.post(f"/api/strategies/{STRATEGY_ID}/optimize",
                          json={**BODY, "parameters": {"rsi_window": {"range": [10, 30], "n_points": 3}}})
        assert res.status_code == 422
        assert "UNKNOWN_PARAMETER" in res.text

    def test_a_grid_larger_than_the_iterations_is_refused_not_truncated(self, client):
        res = client.post(f"/api/strategies/{STRATEGY_ID}/optimize", json={**BODY, "n_iterations": 2})
        assert res.status_code == 422
        assert "GRID_LARGER_THAN_ITERATIONS" in res.text

    def test_another_users_strategy_is_a_404(self, client):
        res = client.post("/api/strategies/ffffffff-9999-4999-8999-ffffffffffff/optimize/start", json=BODY)
        assert res.status_code == 404

    def test_start_answers_at_once_and_the_job_completes(self, client):
        import httpx

        async def scenario():
            transport = httpx.ASGITransport(app=client.app_)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                res = await ac.post(f"/api/strategies/{STRATEGY_ID}/optimize/start", json=BODY)
                assert res.status_code == 202, res.text
                job = res.json()
                # Three trials of 50 ms each: an answer before they could all have run.
                first = await ac.get(f"/api/strategies/{STRATEGY_ID}/optimize/jobs/{job['job_id']}")
                states = [first.json()]
                for _ in range(200):
                    if states[-1].get("status") != "running":
                        break
                    await asyncio.sleep(0.02)
                    states.append((await ac.get(
                        f"/api/strategies/{STRATEGY_ID}/optimize/jobs/{job['job_id']}"
                    )).json())
                return job, states

        job, states = asyncio.run(scenario())
        assert job["status"] == "running" and job["n_trials"] == 3
        assert job["estimated_backtests"] == 3
        assert states[0]["status"] == "running"
        final = states[-1]
        assert final["status"] == "completed", final
        assert final["backtests_run"] == 3
        assert final["result"]["research_report"]["best_parameters"] == {f"{EMA}.window": 10}

    def test_a_job_is_not_readable_under_another_strategy(self, client):
        res = client.post(f"/api/strategies/{STRATEGY_ID}/optimize/start", json=BODY)
        job_id = res.json()["job_id"]
        other = client.get(f"/api/strategies/ffffffff-9999-4999-8999-ffffffffffff/optimize/jobs/{job_id}")
        assert other.status_code == 404


class TestTheFeedIsFetchedOncePerRun:
    def test_identical_pages_are_fetched_once_and_returned_as_copies(self):
        calls = []

        class Venue:
            id = "binance"

            async def fetch_ohlcv(self, symbol, timeframe, since=None, limit=None):
                calls.append((symbol, timeframe, since, limit))
                return [[since or 0, 1.0, 2.0, 0.5, 1.5, 10.0]]

        feed = SO._MemoizedFeed(Venue())

        async def scenario():
            a = await feed.fetch_ohlcv("SOL/USDT", "1m", since=1, limit=1000)
            a[0][1] = 999.0  # one trial mutating its bars
            b = await feed.fetch_ohlcv("SOL/USDT", "1m", since=1, limit=1000)
            c = await feed.fetch_ohlcv("SOL/USDT", "1m", since=2, limit=1000)
            return a, b, c

        a, b, c = asyncio.run(scenario())
        assert calls == [("SOL/USDT", "1m", 1, 1000), ("SOL/USDT", "1m", 2, 1000)]
        assert b[0][1] == 1.0  # the mutation did not leak into the next trial
        assert feed.id == "binance"  # everything else passes through
