"""
backend/backtest_runtime.py — Integrated Backtesting Runtime

PHASE Backtesting Engine: Institutional-grade backtesting that executes
ONLY the Strategy Package produced by the Strategy Compiler.

Architecture:
Builder → Compiler → Execution Graph → Strategy Package → Backtesting Runtime
                                                ↓
                                            DAG Engine
                                                ↓
                                        VectorBT Simulation
                                                ↓
                                            Risk Engine
                                                ↓
                                        Portfolio Engine
                                                ↓
                                        Performance Analytics

IMPORTANT: Never duplicate execution logic. Backtesting and Live Trading
use the same DAG Engine execution pipeline.
"""

import asyncio
import logging
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple
from uuid import uuid4

import numpy as np
import pandas as pd

from backend_app.backend.strategy_compiler import (
    ExecutionGraph,
    StrategyPackage,
    load_plan,
    plan_to_engine_graph,
)
from backend_app.backend.dag_engine import DAGEngine, resolve_dynamic_risk_arrays
from backend_app.backend.backtesting_engine import BacktestEngine, annualization_factor
from backend_app.core.risk_engine import RiskEngine
from backend_app.backend.data_seeking_engine import DataEngine
from backend_app.backend.backtest_service import BacktestService

logger = logging.getLogger("BacktestRuntime")


# ══════════════════════════════════════════════════════════════════════════
#  PER-TRADE RISK  (P1-07)
#
#  These three quantities decide the simulation: ``trade_size_pct`` becomes
#  ``size=..., size_type="percent"`` on ``vbt.Portfolio.from_signals``, and the
#  other two become ``sl_stop`` and ``tp_stop``. They were written into
#  ``run_backtest`` as bare literals, so every backtest simulated 10% of
#  capital per trade behind a 5% stop and a 15% target no matter what the
#  strategy was configured to do.
#
#  The LIVE path reads the same three off the strategy's own ``risk`` block
#  (``strategy_builder.StrategyEngine.run_logic``), so the backtester was
#  reporting the track record of a strategy that would not be the one trading.
#  For a runtime whose stated purpose is to run the same pipeline as the live
#  path, that is the defect.
#
#  WHERE THE CONFIG LIVES. On ``strategies.risk`` (JSONB, migration 020), not
#  on the version. ``strategy_versions`` has no risk column and its
#  ``blueprint`` holds a serialized ``StrategyGraph`` -
#  ``CompiledVersion.canonical_columns`` asserts its keys are exactly the ten
#  ``CANONICAL_VERSION_COLUMNS``, none of them risk-bearing. The backtest route
#  already holds the strategy row, because ``get_strategy`` selects ``*``.
#
#  Regression: tests/test_backtest_risk_configuration_provenance.py
# ══════════════════════════════════════════════════════════════════════════

#: The keys read off ``strategies.risk``. These are the LIVE path's own spellings, taken
#: from ``strategy_builder.StrategyEngine.run_logic``, which subscripts
#: ``risk_cfg["position_size_pct"]`` and reads ``.get("stop_loss_pct")`` /
#: ``.get("take_profit_pct")``. Declared as constants so the backtester cannot drift onto
#: a second spelling of the same column and silently disagree with the live runtime again.
#: Note the asymmetry is real and deliberate: the column says ``position_size_pct`` while
#: the simulator's parameter is ``trade_size_pct``.
RISK_KEY_TRADE_SIZE = "position_size_pct"
RISK_KEY_STOP_LOSS = "stop_loss_pct"
RISK_KEY_TAKE_PROFIT = "take_profit_pct"

#: What a backtest applies when the strategy declares nothing. These are the values that
#: were hardcoded, kept verbatim so that repairing the plumbing moves no existing result.
#:
#: WHY DEFAULTS RATHER THAN A REFUSAL. The live path refuses the tick outright when
#: ``position_size_pct`` is absent, and copying that here would be wrong:
#: ``strategies.risk`` is ``DEFAULT '{}'::jsonb`` and is unvalidated free-form JSON written
#: straight from the client dict at three call sites, so a refusal would switch backtesting
#: off for every strategy that has never set a risk block. A default that is REPORTED, with
#: its provenance, is a different thing from a literal that is hidden - see
#: :func:`resolve_backtest_risk`.
DEFAULT_TRADE_SIZE_PCT = 0.10
DEFAULT_STOP_LOSS_PCT = 0.05
DEFAULT_TAKE_PROFIT_PCT = 0.15

#: The ML confidence floor. Not part of the strategy's risk block: it gates signals against
#: model predictions, and ``run_backtest`` supplies no model, in which case
#: ``backtesting_engine`` does not apply the gate at all.
DEFAULT_ML_THRESHOLD = 0.80

#: Provenance labels for :func:`resolve_backtest_risk`.
RISK_SOURCE_STRATEGY = "strategy"
RISK_SOURCE_DEFAULT = "default"

#: Configuration fields ``BacktestExecuteRequest`` accepts, and that reach no simulation on
#: this path. Declared here, beside the runtime that would have to change for any of them to
#: start working, rather than assembled in the router.
#:
#: The route's docstring used to describe its ``configuration`` echo as "the configuration
#: that was actually applied, so a client can show what produced the numbers rather than what
#: it hoped it sent". That was true of three of its seven fields. The echo itself is an
#: accurate record of what was SUBMITTED and is unchanged; this is the disclosure that makes
#: the difference legible, and the route reports it alongside.
CONFIGURATION_FIELDS_NOT_APPLIED: Dict[str, str] = {
    "spread": (
        "reaches BacktestEngine.spread and stops there; no spread is modelled by "
        "vbt.Portfolio.from_signals, as backtesting_engine's own log line now states"
    ),
    "risk_per_trade": (
        "reaches RiskEngine.risk_per_trade, which is read only by "
        "RiskEngine.calculate_position_size; the backtest never calls it. Per-trade sizing "
        "comes from the strategy's risk.position_size_pct instead - see applied_risk"
    ),
    "max_drawdown": (
        "evaluated once via RiskEngine.can_trade() before any trade is simulated, on an "
        "engine whose current_equity still equals its peak_equity; nothing updates equity "
        "during a backtest, so it is not a during-run limit"
    ),
    "daily_loss_limit": (
        "evaluated once via RiskEngine.can_trade() before any trade is simulated, on an "
        "engine whose daily_loss is still zero; nothing records a loss during a backtest, "
        "so it is not a during-run limit"
    ),
}


def resolve_backtest_risk(risk_config: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """The per-trade risk a backtest will apply, and where each number came from.

    Resolves field by field rather than all-or-nothing, because ``strategies.risk`` is
    unvalidated free-form JSON and a half-filled block is a normal state, not an error. A
    strategy that sets only ``position_size_pct`` gets its size honoured and documented
    defaults for the two stops, and the result says exactly that.

    Parameters
    ----------
    risk_config
        The strategy's ``risk`` dict, or ``None``/``{}`` when it has none. A
        non-mapping is treated as absent and logged, rather than raising: the column has
        no schema, so a string or a list in it is a data condition rather than a bug here.

    Returns
    -------
    dict
        ``trade_size_pct``, ``stop_loss_pct``, ``take_profit_pct``, plus a ``source``
        sub-dict mapping each of those three to :data:`RISK_SOURCE_STRATEGY` or
        :data:`RISK_SOURCE_DEFAULT`. The caller passes the three values to the simulator
        and reports the whole dict, so what is reported cannot drift from what was run.

    Notes
    -----
    A value present but not coercible to a float is treated as absent and logged. Silently
    passing a string through to ``vbt.Portfolio.from_signals`` would fail deep inside the
    simulation, and substituting a default without saying so is the behaviour this function
    exists to end.
    """
    source: Dict[str, str] = {}
    resolved: Dict[str, Any] = {}

    if risk_config is not None and not isinstance(risk_config, dict):
        logger.warning(
            "[BACKTEST] strategies.risk is a %s, not an object; applying documented "
            "defaults for all per-trade risk",
            type(risk_config).__name__,
        )
        risk_config = None

    config = risk_config or {}

    for param, key, default in (
        ("trade_size_pct", RISK_KEY_TRADE_SIZE, DEFAULT_TRADE_SIZE_PCT),
        ("stop_loss_pct", RISK_KEY_STOP_LOSS, DEFAULT_STOP_LOSS_PCT),
        ("take_profit_pct", RISK_KEY_TAKE_PROFIT, DEFAULT_TAKE_PROFIT_PCT),
    ):
        raw = config.get(key)
        if raw is None:
            resolved[param] = default
            source[param] = RISK_SOURCE_DEFAULT
            continue
        try:
            resolved[param] = float(raw)
        except (TypeError, ValueError):
            logger.warning(
                "[BACKTEST] strategies.risk.%s is %r, which is not a number; applying "
                "the documented default %s",
                key,
                raw,
                default,
            )
            resolved[param] = default
            source[param] = RISK_SOURCE_DEFAULT
        else:
            source[param] = RISK_SOURCE_STRATEGY

    resolved["source"] = source
    return resolved


#: The keys BOTH producers compute, and which producer owns each. ``backtesting_engine``'s
#: ``results`` and :meth:`BacktestRuntime._calculate_performance_metrics` overlap on exactly
#: these three, and until this was declared the overlap was resolved by the argument order of a
#: dict literal - ``{**stats, **performance_metrics}`` - which handed all three to the runtime
#: and got two of them wrong.
#:
#:   ``expectancy``     ENGINE.  ``(win_rate * avg_win) - ((1 - win_rate) * avg_loss)`` over
#:                      ``portfolio.trades.pnl``, the real per-trade P&L array. The runtime's
#:                      version was ``0.0``, computed from three VectorBT display names that
#:                      could never match, and it won the merge on every run.
#:   ``calmar_ratio``   ENGINE.  VectorBT's own ``Calmar Ratio`` stat. Overwritten the same way.
#:   ``sortino_ratio``  RUNTIME. Downside deviation of the equity series. The engine also emits
#:                      a VectorBT ``Sortino Ratio``; both are real measurements of different
#:                      things, and the runtime's is the one that has always been persisted, so
#:                      it stays the owner. Named here rather than left to ordering precisely
#:                      because a plain precedence inversion would have re-pointed this stored
#:                      column in silence while fixing the other two.
ENGINE_OWNED_METRICS = ("expectancy", "calmar_ratio")
RUNTIME_OWNED_METRICS = ("sortino_ratio",)


# ══════════════════════════════════════════════════════════════════════════
#  THIS HOP'S CONTRIBUTION TO THE PAYLOAD  (Requirements 2.7, 2.8)
#
#  ``backtesting_engine.BACKTEST_PAYLOAD_EMITTED_KEYS`` declares what the ENGINE emits.
#  It is not the whole payload the writer receives: :meth:`BacktestRuntime.run_backtest`
#  assembles ``{**engine payload, **its own performance metrics, four literals}`` and it is
#  that union the writer reads against. Three of the writer's sixteen read keys -
#  ``execution_time_seconds``, ``monthly_returns`` and ``daily_returns`` - are produced HERE
#  and nowhere else, so a subset check against the engine's declaration alone reports them as
#  missing when they are merely produced one hop later. This frozenset is the missing half.
#
#  WHY THE ENGINE IS NOT MADE TO EMIT THEM INSTEAD
#    Each of the three is derived from something the engine does not have, and two of them
#    would become a SECOND producer for a key that already has one - the defect class this
#    whole contract exists to catch (see :data:`ENGINE_OWNED_METRICS`, where two producers
#    silently racing on ``expectancy`` and ``calmar_ratio`` cost two persisted columns):
#
#      ``execution_time_seconds``  the wall time of the WHOLE run - data fetch, DAG
#                                  execution, simulation, analytics, charts - measured from
#                                  ``start_time`` in ``run_backtest``. The engine can only
#                                  see its own ``to_thread`` slice of that, so an engine-side
#                                  key of this name would be a different quantity under the
#                                  same spelling, shadowed by the literal below on every run.
#      ``monthly_returns``         resampled from the equity series' DatetimeIndex in
#      ``daily_returns``           :meth:`_calculate_performance_metrics`, which is this
#                                  module's analytics phase and the only place the run's
#                                  instants and the curve are held together.
#
#  Hand-transcribed from the two producers below - the ``metrics[...]`` assignments in
#  :meth:`_calculate_performance_metrics` minus the three contested keys the engine also
#  emits, plus the four literals in ``run_backtest``'s ``results`` dict - and kept honest the
#  same way the engine's declaration is: ``tests/test_backtest_key_contract.py`` asserts that
#  a REAL run's payload minus the engine's payload equals this frozenset exactly, and that it
#  is disjoint from the engine's, so no key can acquire a second producer in silence.
RUNTIME_SUPPLIED_PAYLOAD_KEYS = frozenset(
    {
        # _calculate_performance_metrics
        "recovery_factor",
        "average_trade",
        "largest_win",
        "largest_loss",
        "consecutive_wins",
        "consecutive_losses",
        "sqn",
        "kelly",
        "monthly_returns",
        "daily_returns",
        # run_backtest's own results literal
        "charts",
        "execution_time_seconds",
        "trades_count",
        "final_capital",
    }
)


def _merge_contested_metrics(stats: Dict, performance_metrics: Dict) -> Dict:
    """``stats`` merged with ``performance_metrics``, with the contested keys decided by name.

    The base merge keeps the runtime's value on a collision, as it always has - that is what
    :data:`RUNTIME_OWNED_METRICS` relies on. The loop then restores the engine's value for the
    keys :data:`ENGINE_OWNED_METRICS` names, so the outcome does not depend on which dict is
    spread second and a future edit to the literal cannot re-point a persisted column by
    accident.
    """
    merged = {**stats, **performance_metrics}
    for key in ENGINE_OWNED_METRICS:
        if key in stats:
            merged[key] = stats[key]
    for key in RUNTIME_OWNED_METRICS:
        if key in performance_metrics:
            merged[key] = performance_metrics[key]
    return merged


def _engine_metric(stats: Dict, key: str, default: float = 0.0) -> float:
    """One of ``backtesting_engine``'s own snake_case payload keys, as a usable float.

    ``_safe_stat`` in the engine deliberately answers ``None`` when a VectorBT stat is
    genuinely unavailable rather than faking a ``0`` - ``max_drawdown_pct``, ``calmar_ratio``
    and ``sortino_ratio`` can all arrive as ``None``. Every arithmetic read of those keys has
    to survive it, so the coercion lives in one place instead of at each call site.

    ``default`` is returned for a missing key, a ``None``, a non-numeric value and a
    NaN/inf - not because those are equivalent, but because none of them can be divided by.
    """
    value = stats.get(key, default)
    if value is None:
        return default
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if number != number or number in (float("inf"), float("-inf")):  # NaN / ±inf
        return default
    return number


def _closed_trade_net_pnls(stats: Dict) -> List[float]:
    """The per-trade net P&L the engine already puts on ``stats["trades"]``.

    ``net_pnl`` and not the gross ``gross_pnl``: a trade whose fees exceed its gross profit
    is a loss, and counting it as a win is how a fee-heavy strategy comes to read as
    profitable. This is the one source the win/loss aggregates in
    :meth:`BacktestRuntime._calculate_performance_metrics` are derived from, so they cannot
    disagree with the ``trades`` rows a trader can expand and check.
    """
    pnls: List[float] = []
    for trade in stats.get("trades") or []:
        if not isinstance(trade, dict):
            continue
        value = trade.get("net_pnl")
        if value is None:
            continue
        try:
            pnls.append(float(value))
        except (TypeError, ValueError):
            continue
    return pnls


def _longest_streak(trade_pnls: List[float], winning: bool) -> int:
    """The longest run of consecutive winning (or losing) trades, in execution order.

    ``stats.get("Win Streak", 0)`` and ``stats.get("Loss Streak", 0)`` read display names
    VectorBT does not publish under those spellings and the engine never emitted, so both
    columns were ``0`` on every run. Break-even trades end a streak without starting one.
    """
    longest = 0
    current = 0
    for pnl in trade_pnls:
        if (pnl > 0) if winning else (pnl < 0):
            current += 1
            longest = max(longest, current)
        else:
            current = 0
    return longest


def _requested_window_ms(start_date: str, end_date: str) -> Tuple[Optional[int], Optional[int]]:
    """``(start_date, end_date)`` ISO strings as ``(since_ms, until_ms)``, or ``(None, None)``.

    BT-02's plumbing: an unreadable or blank date answers ``(None, None)`` rather than
    raising, which falls back to ``fetch_historical_ohlcv``'s existing "most recent N bars"
    mode - the same behaviour every caller already got, for a date this function cannot
    make sense of, rather than a new way for a backtest request to fail. A date that DOES
    parse is always treated as UTC when it carries no offset, matching every other instant
    this module reads from a request rather than from a clock.
    """
    def _epoch_ms(value: str) -> Optional[int]:
        if not value:
            return None
        try:
            parsed = datetime.fromisoformat(str(value))
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return int(parsed.timestamp() * 1000)

    return _epoch_ms(start_date), _epoch_ms(end_date)


_BACKTEST_BAR_CAP = 10_000


def _data_coverage(
    ohlcv_data: list,
    start_date: str,
    end_date: str,
    timeframe_ms: Optional[int],
    bar_cap: int,
) -> Dict[str, Any]:
    """What dates the simulation actually ran over, against what was asked for (BT-05).

    A request for 2022-2026 on 15-minute bars was silently simulated over ~3.4 months: the
    exchange listed the pair in Dec 2023, and the fetch stops at ``bar_cap`` bars, so the later
    bars never loaded. Nothing told the trader. This is the plain statement of the window the
    numbers describe. ``truncated_by_cap`` means bars exist after ``last_bar`` that were not
    simulated; ``starts_after_request`` means the exchange holds nothing earlier than
    ``first_bar``. Both are facts about the data, never guesses.
    """
    def _iso(ms: int) -> str:
        return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    since_ms, until_ms = _requested_window_ms(start_date, end_date)
    first_ms = int(ohlcv_data[0][0])
    last_ms = int(ohlcv_data[-1][0])
    bar = timeframe_ms or 0
    return {
        "requested_start": _iso(since_ms) if since_ms is not None else None,
        "requested_end": _iso(until_ms) if until_ms is not None else None,
        "first_bar": _iso(first_ms),
        "last_bar": _iso(last_ms),
        "bars": len(ohlcv_data),
        "bar_cap": bar_cap,
        "truncated_by_cap": bool(
            len(ohlcv_data) >= bar_cap and until_ms is not None and last_ms + 2 * bar < until_ms
        ),
        "starts_after_request": bool(since_ms is not None and first_ms - since_ms > 2 * bar),
    }


class BacktestRuntime:
    """
    Integrated backtesting runtime that executes Strategy Packages.
    
    This is the ONLY entry point for backtesting. It:
    1. Accepts Strategy Package from compiler
    2. Executes using DAG Engine (same as live trading)
    3. Simulates using VectorBT
    4. Applies risk limits from Risk Engine
    5. Tracks portfolio state
    6. Stores results via BacktestService
    """
    
    def __init__(
        self,
        initial_capital: float = 10_000.0,
        fees: float = 0.001,
        slippage: float = 0.0005,
        spread: float = 0.0002,
        risk_per_trade: float = 0.01,
        max_drawdown: float = 0.2,
        daily_loss_limit: float = 0.05
    ):
        """
        Initialize backtesting runtime with simulation and risk parameters.
        
        Args:
            initial_capital: Starting capital
            fees: Commission rate (0.001 = 0.1%)
            slippage: Slippage rate (0.0005 = 0.05%)
            spread: Spread rate (0.0002 = 0.02%)
            risk_per_trade: Risk per trade as fraction of equity (0.01 = 1%)
            max_drawdown: Maximum drawdown limit (0.2 = 20%)
            daily_loss_limit: Daily loss limit (0.05 = 5%)
        """
        # PHASE D: Market Simulator (VectorBT)
        self.vectorbt_engine = BacktestEngine(
            initial_capital=initial_capital,
            fees=fees,
            slippage=slippage,
            spread=spread
        )
        
        # Store backtest results for UI
        self.last_backtest_results = None
        
        # PHASE E: Risk Engine (same as live trading)
        self.risk_engine = RiskEngine(
            initial_capital=initial_capital,
            risk_per_trade=risk_per_trade,
            max_drawdown=max_drawdown,
            daily_loss_limit=daily_loss_limit
        )
        
        # PHASE C: Execution Runtime (DAG Engine - same as live trading)
        self.dag_engine = DAGEngine(enable_tracing=True)
        
        # PHASE B: Historical Data Engine
        self.data_engine = None  # Injected at runtime with exchange instance
        
        # PHASE K: Backtest Service for storage
        self.backtest_service = BacktestService()
        
        logger.info(f"[BACKTEST_RUNTIME] Initialized with ${initial_capital:.2f} capital")
    
    def set_data_engine(self, exchange_instance):
        """Inject exchange instance for historical data fetching."""
        self.data_engine = DataEngine(exchange_instance)

    # ══════════════════════════════════════════════════════════════════════
    #  THE VERSION LOAD PATH  (strategy-builder task 2.4, Requirements 22.3, 22.5)
    # ══════════════════════════════════════════════════════════════════════

    @staticmethod
    def load_version_plan(version_row: Any, *, registry: Any = None):
        """The ``LoadedPlan`` for a stored version row.

        This is the backtester's half of Requirement 22.5. It used to reconstruct the
        strategy from the ``blueprint`` column, which meant the backtester executed a
        graph it had re-derived rather than the artifact the save path actually produced -
        so a backtest and a live run could disagree about the same version.

        Now the persisted ``compiled_plan`` is read and used **as-is** when
        ``CompiledPlan.from_dict(row["compiled_plan"]).matches_graph(graph)``. It is
        recompiled only on a hash mismatch, and only compiled from the graph when no plan
        was stored at all - which is every existing row until migration 004 part 1 is
        applied, so a missing or NULL ``compiled_plan`` is a normal case here, not a
        crash.

        Returns
            ``LoadedPlan`` carrying ``plan``, ``graph``, ``reused`` and ``reason``, so the
            caller can log or assert which branch was taken rather than assume.
        """
        loaded = load_plan(version_row, registry)
        logger.info(
            "[BACKTEST] Version plan %s: dag_hash=%s reused=%s reason=%s",
            "reused" if loaded.reused else "recompiled",
            loaded.dag_hash,
            loaded.reused,
            loaded.reason,
        )
        return loaded

    def build_version_package(
        self,
        version_row: Any,
        *,
        strategy_id: str,
        version: str,
        strategy_risk: Optional[Dict[str, Any]],
        registry: Any = None,
    ) -> StrategyPackage:
        """The engine-ready ``StrategyPackage`` for a stored version (or a bare graph).

        Split out of :meth:`run_version_backtest` (OPT-04) so the optimiser builds every
        trial exactly the way a plain backtest builds its one run: the graph is loaded and
        compiled through :meth:`load_version_plan`, adapted with ``plan_to_engine_graph``,
        and its market identity is read from the DATA nodes. ``version_row`` can be a
        version row or any mapping ``load_plan`` accepts, including ``{"graph_json": ...}``
        holding a trial's edited graph, which then recompiles (and re-validates) because
        its hash no longer matches a stored plan.
        """
        from backend_app.backend.strategy_dag.schema import BlockCategory

        loaded = self.load_version_plan(version_row, registry=registry)
        nodes, edges = plan_to_engine_graph(loaded.plan, registry)

        symbols: List[str] = []
        timeframes: List[str] = []
        for node in loaded.graph.nodes:
            if node.category is not BlockCategory.DATA:
                continue
            symbol = node.params.get("symbol")
            frame = node.params.get("timeframe")
            if isinstance(symbol, str) and symbol and symbol not in symbols:
                symbols.append(symbol)
            if isinstance(frame, str) and frame and frame not in timeframes:
                timeframes.append(frame)

        if not symbols:
            # SB-06: nothing here substitutes a market. A version whose DATA nodes carry
            # no symbol cannot be backtested against anything in particular, and saying
            # so is better than quietly backtesting BTC/USDT.
            raise ValueError(
                f"Version {version} declares no symbol on any DATA node; there is "
                "nothing to backtest against. Set the DATA block's symbol."
            )

        metadata: Dict[str, Any] = {
            "strategy_name": loaded.graph.name or strategy_id,
            "symbols": symbols,
            "dag_hash": loaded.dag_hash,
            "warmup_bars": loaded.plan.warmup_bars,
            "plan_reused": loaded.reused,
            # The strategy's per-trade risk, carried on the package the same way market
            # identity is. `run_backtest` reads it through `resolve_backtest_risk`.
            # Metadata rather than a second `run_backtest` parameter because
            # `optimization_engine` calls `run_backtest` directly at six sites through
            # `_modify_package_parameters`, which deepcopies the package and updates
            # `execution_graph.metadata` - so a package built here carries its risk into
            # every optimisation trial, while an added positional argument would have had
            # to be threaded through all six by hand.
            "risk": strategy_risk,
        }
        if timeframes:
            metadata["timeframe"] = timeframes[0]

        execution_graph = ExecutionGraph(
            id=str(uuid4()),
            version=version,
            nodes=nodes,
            edges=edges,
            execution_order=list(loaded.plan.execution_order),
            metadata=metadata,
        )
        package = StrategyPackage(
            id=str(uuid4()),
            strategy_id=strategy_id,
            version=version,
            execution_graph=execution_graph,
            metadata=execution_graph.metadata,
            dependencies={},
        )

        return package

    async def run_version_backtest(
        self,
        version_row: Any,
        user: dict,
        strategy_id: str,
        version_id: str,
        version: str,
        start_date: str,
        end_date: str,
        exchange_instance,
        *,
        strategy_risk: Optional[Dict[str, Any]],
        registry: Any = None,
        on_record_created: Optional[Callable[[str], None]] = None,
    ) -> Dict:
        """Backtest a stored version from its persisted plan.

        The plan-shaped entry point for :meth:`run_backtest`: it resolves the version's
        ``CompiledPlan`` through :meth:`load_version_plan`, adapts it to the node/edge
        lists the DAG engine consumes, and then reuses the existing simulation path
        unchanged - the market simulator, the risk engine and the portfolio engine are
        untouched by task 2.4.

        Market identity comes from the graph's DATA nodes, so nothing here falls back to
        ``BTC/USDT`` / ``15m`` (SB-06).

        Parameters
        ----------
        strategy_risk
            The strategy's ``strategies.risk`` dict, which carries the per-trade risk the
            LIVE path applies. KEYWORD-ONLY AND WITHOUT A DEFAULT, deliberately: the
            per-trade risk used to be three literals inside :meth:`run_backtest`, and a
            default here would be the same defect one layer up - a caller that forgot to
            pass it would get a silently different simulation from the one the strategy
            will trade. ``None`` is accepted and means "this strategy has no risk block",
            which is the common case because the column defaults to ``'{}'``; it resolves
            to documented defaults that the result reports. See
            :func:`resolve_backtest_risk`.

            The value cannot be read from ``version_row``: ``strategy_versions`` has no
            risk column. It comes from the strategy row the route has already loaded.
        """
        package = self.build_version_package(
            version_row,
            strategy_id=strategy_id,
            version=version,
            strategy_risk=strategy_risk,
            registry=registry,
        )

        return await self.run_backtest(
            strategy_package=package,
            user=user,
            strategy_id=strategy_id,
            version_id=version_id,
            version=version,
            start_date=start_date,
            end_date=end_date,
            exchange_instance=exchange_instance,
            # Forwarded, not consumed: the row this names is created by `run_backtest`, so
            # the plan-shaped entry point only has to carry the observer through.
            on_record_created=on_record_created,
        )
    
    async def run_backtest(
        self,
        strategy_package: StrategyPackage,
        user: dict,
        strategy_id: str,
        version_id: str,
        version: str,
        start_date: str,
        end_date: str,
        exchange_instance,
        *,
        on_record_created: Optional[Callable[[str], None]] = None,
    ) -> Dict:
        """
        Execute backtest using Strategy Package.
        
        Args:
            strategy_package: Compiled Strategy Package from compiler
            user: User dictionary
            strategy_id: Strategy ID
            version_id: Version ID
            version: Version string
            start_date: Backtest start date
            end_date: Backtest end date
            exchange_instance: CCXT exchange instance for data fetching
            on_record_created: Called once with the ``strategy_backtests`` id, the moment
                that row exists and before the simulation it describes begins.

                KEYWORD-ONLY AND OPTIONAL, because it exists for one caller shape: a route
                that answers its client with a handle instead of a result
                (``.../backtests/start``). The row is created with ``status='running'`` and
                moved to ``completed``/``failed`` by the same ``BacktestService``, so it is
                already a complete job record — an asynchronous caller needs the id and
                nothing else, and no second status store has to exist for it.

                The synchronous caller passes nothing and is unaffected: there is no
                behaviour here to opt out of, only one to opt into.

        Returns:
            Complete backtest results with metrics, trades, charts
        """
        start_time = datetime.now(timezone.utc)
        
        # Set data engine
        self.set_data_engine(exchange_instance)
        
        # PHASE K: Create backtest record
        backtest_record = await self.backtest_service.create_backtest(
            user=user,
            strategy_id=strategy_id,
            version_id=version_id,
            version=version,
            blueprint=strategy_package.execution_graph.to_dict(),
            dataset=f"{strategy_package.metadata.get('symbols', ['BTC/USDT'])[0]}",
            start_date=start_date,
            end_date=end_date,
            initial_capital=self.vectorbt_engine.initial_capital,
            commission=self.vectorbt_engine.fees,
            slippage=self.vectorbt_engine.slippage
        )
        
        backtest_id = backtest_record["id"]

        # The row exists from here, carrying `status='running'`, which is what makes it a
        # usable handle before the simulation it describes has finished.
        #
        # Guarded, and the guard is the point: this callback belongs to a caller that is
        # only OBSERVING the run. If answering its client fails, the run it was watching
        # must still complete and still record its own result — the alternative is a
        # backtest abandoned halfway because a response could not be sent.
        if on_record_created is not None:
            try:
                on_record_created(backtest_id)
            except Exception:  # noqa: BLE001 - an observer must not fail the observed run
                logger.exception(
                    "on_record_created failed for backtest %s; the run continues", backtest_id
                )

        try:
            # PHASE B: Fetch historical data
            logger.info(f"[BACKTEST] Fetching historical data from {start_date} to {end_date}")
            symbol = strategy_package.metadata.get("symbols", ["BTC/USDT"])[0]
            timeframe = strategy_package.metadata.get("timeframe", "15m")

            # BT-02: `start_date`/`end_date` used to be logged and recorded on the backtest
            # row and otherwise ignored - `fetch_historical_ohlcv` with no `since_ms` always
            # answers "the most recent N bars", so a backtest asked for over 2020 ran on
            # whatever the most recent bars happened to be when it was called, and a
            # walk-forward window's train and test periods (different date ranges, same
            # call shape) ran on the IDENTICAL data. `_requested_window_ms` turns the two
            # ISO strings this method already receives into the bounds that mode needs.
            since_ms, until_ms = _requested_window_ms(start_date, end_date)
            ohlcv_data = await self.data_engine.fetch_historical_ohlcv(
                symbol=symbol,
                timeframe=timeframe,
                limit=_BACKTEST_BAR_CAP,  # Fetch up to this many bars
                max_retries=3,
                since_ms=since_ms,
                until_ms=until_ms,
            )
            
            if not ohlcv_data or len(ohlcv_data) < 50:
                raise ValueError(f"Insufficient historical data: {len(ohlcv_data) if ohlcv_data else 0} bars")
            
            logger.info(f"[BACKTEST] Fetched {len(ohlcv_data)} OHLCV bars")
            try:
                tf_ms = self.data_engine._timeframe_ms(timeframe)
            except Exception:  # noqa: BLE001 - coverage is informational, never a reason to fail a run
                tf_ms = None
            data_coverage = _data_coverage(ohlcv_data, start_date, end_date, tf_ms, _BACKTEST_BAR_CAP)
            
            # Convert to DataFrame
            df = pd.DataFrame(
                ohlcv_data,
                columns=["timestamp", "open", "high", "low", "close", "volume"]
            )
            df["timestamp"] = pd.to_datetime(df["timestamp"], unit="ms", utc=True)
            df = df.set_index("timestamp").sort_index()
            
            # PHASE C: Execute using DAG Engine (same as live trading)
            logger.info(f"[BACKTEST] Executing strategy using DAG Engine")
            execution_graph = strategy_package.execution_graph
            
            # Convert execution graph to DAG Engine format
            dag_results = self.dag_engine.execute(
                nodes=execution_graph.nodes,
                edges=execution_graph.edges,
                market_data=df
            )
            
            # Extract signals from DAG execution
            signals = dag_results.get("signals", pd.Series())
            
            if signals.empty or len(signals) == 0:
                logger.warning("[BACKTEST] Strategy generated no signals - using placeholder")
                signals = pd.Series(0, index=df.index)
            
            logger.info(f"[BACKTEST] Generated {len(signals)} signals")
            
            # Align signals with price data
            signals = signals.reindex(df.index).fillna(0)
            
            # PHASE D: Run VectorBT simulation
            logger.info(f"[BACKTEST] Running VectorBT simulation")
            
            # Convert signals to entry/exit format for VectorBT
            # Positive signals = long entries, negative signals = exits
            entries = signals > 0
            exits = signals < 0
            
            # PHASE E: Apply risk engine constraints
            # Filter signals that violate risk limits
            if not self.risk_engine.can_trade():
                logger.warning("[BACKTEST] Risk limits exceeded - no trades executed")
                entries = pd.Series(False, index=df.index)
                exits = pd.Series(False, index=df.index)
            
            # ── The STRATEGY'S per-trade risk, not three literals ─────────────
            # This block used to read
            #
            #     "trade_size_pct": 0.10,
            #     "stop_loss_pct":  0.05,
            #     "take_profit_pct": 0.15,
            #
            # so every backtest ever run simulated 10% of capital per trade behind a 5%
            # stop and a 15% target, whatever the strategy was configured to do. The live
            # path reads those same three off the strategy's `risk` block, so a backtest
            # and a live deployment of one strategy applied different risk and the
            # backtest's figures described something that would not trade.
            #
            # Resolved field by field with documented, REPORTED defaults - see
            # `resolve_backtest_risk` for why a missing block defaults rather than refuses.
            # Regression: tests/test_backtest_risk_configuration_provenance.py
            applied_risk = resolve_backtest_risk(strategy_package.metadata.get("risk"))
            logger.info(
                "[BACKTEST] Per-trade risk applied: size=%s (%s) stop=%s (%s) target=%s (%s)",
                applied_risk["trade_size_pct"],
                applied_risk["source"]["trade_size_pct"],
                applied_risk["stop_loss_pct"],
                applied_risk["source"]["stop_loss_pct"],
                applied_risk["take_profit_pct"],
                applied_risk["source"]["take_profit_pct"],
            )

            # ── RISK-01: per-bar stop / target / size from builder blocks ────────
            # An entry action may have stop / target / size series wired into it. Each
            # bar is clamped against the strategy's own numbers above, so a block can
            # tighten a stop or shrink a size but never loosen either. With nothing
            # wired, the three values below are exactly the scalars resolved above.
            dynamic_risk = dag_results.get("dynamic_risk") or {}
            per_bar_risk = resolve_dynamic_risk_arrays(
                dynamic_risk,
                {
                    "stop_loss_pct": applied_risk["stop_loss_pct"],
                    "take_profit_pct": applied_risk["take_profit_pct"],
                    "size_pct": applied_risk["trade_size_pct"],
                },
                df.index,
            )
            dynamic_ports = sorted(
                port for port, series in dynamic_risk.items() if series is not None
            )
            if dynamic_ports:
                logger.info(
                    "[BACKTEST] Per-bar risk from builder blocks on %s (clamped to the "
                    "strategy's risk block)",
                    dynamic_ports,
                )

            # Run VectorBT backtest
            stats, returned_equity_curve = await self.vectorbt_engine.run_backtest_async(
                ohlcv_list=ohlcv_data,
                feature_matrix=np.zeros((len(df), 1)),  # Placeholder for ML features
                model_path="",  # No ML model by default
                tech_long_condition=entries.values,
                tech_short_condition=exits.values,
                params={
                    "timeframe": timeframe,
                    "trade_size_pct": per_bar_risk["size_pct"],
                    "ml_threshold": DEFAULT_ML_THRESHOLD,
                    "stop_loss_pct": per_bar_risk["stop_loss_pct"],
                    "take_profit_pct": per_bar_risk["take_profit_pct"],
                }
            )

            # ── The curve is read from the PAYLOAD, not from the tuple ─────────
            # It used to be unpacked into a local, read twice (by
            # ``_calculate_performance_metrics`` and ``_generate_charts``) and then left out
            # of the ``results`` literal below, so ``strategy_backtests.equity_curve``
            # persisted as ``[]`` for a run that produced one point per bar and the chart
            # rendered empty. The engine now carries the curve as a payload key on both of
            # its paths, so the ``{**stats}`` spread below carries it through on its own -
            # there is no longer a hand-off to forget.
            #
            # ``setdefault`` rather than ``get``: an engine that still answers with the
            # tuple alone (a caller's own subclass, or a double) has its curve adopted into
            # the payload here, so from this line on there is exactly one place the curve
            # lives regardless of which engine produced it.
            equity_curve = stats.setdefault("equity_curve", returned_equity_curve)

            # PHASE G: Performance Analytics
            performance_metrics = self._calculate_performance_metrics(
                stats, equity_curve, df, timeframe=timeframe
            )
            
            # PHASE H: Generate charts
            charts = self._generate_charts(
                equity_curve, df, performance_metrics
            )
            
            # Calculate execution time
            execution_time = (datetime.now(timezone.utc) - start_time).total_seconds()

            # ── The engine's key names, not VectorBT's display names ───────────
            # ``stats.get("Final Equity", self.vectorbt_engine.initial_capital)`` is the
            # single most damaging read in this module. ``Final Equity`` is a VectorBT
            # *display* name; ``stats`` is the engine's own ``results`` dict, which
            # normalised it to ``final_equity`` before returning. So the lookup missed on
            # every run and the default won unconditionally: **every completed backtest
            # reported its starting capital as its final capital**. Worse than a zero - a
            # zero looks like a bug and gets questioned, whereas the starting capital reads
            # as "this strategy broke exactly even", and a profitable run and a ruinous one
            # render identically.
            #
            # The fallback is kept for an engine that emits no ``final_equity`` at all, but
            # it no longer does so in silence: substituting the starting capital for a
            # measured result is a claim worth a log line.
            final_equity = stats.get("final_equity")
            if final_equity is None:
                logger.warning(
                    "[BACKTEST] engine payload carried no 'final_equity'; reporting the "
                    "starting capital as final_capital. Payload keys: %s", sorted(stats)
                )
                final_equity = self.vectorbt_engine.initial_capital

            # Prepare results
            results = {
                **_merge_contested_metrics(stats, performance_metrics),
                "charts": charts,
                "execution_time_seconds": execution_time,
                # ``stats.get("Total Trades", 0)`` missed the same way, and published
                # ``trades_count: 0`` beside the engine's real ``total_trades`` in this very
                # literal - a payload that contradicted itself about how many trades the run
                # made. Repointed rather than dropped because the results surface declares
                # it as the fallback input for the trade count (``Backtester.jsx``
                # ``tradeCount``, ``pageFields.js`` ``inputs``), so it is a live key, not a
                # dead one. It now agrees with ``total_trades`` instead of contradicting it.
                "trades_count": stats.get("total_trades", 0),
                "final_capital": final_equity,
            }
            
            # PHASE K: Update backtest with results
            #
            # ``executed_bar_count`` (marketplace-subscriptions-paper-trading task 12.1,
            # Requirements 3.8, 3.4, 25.1): ``len(ohlcv_data)`` is the number of bars this
            # simulation actually ran over - the same value the guard above tests against
            # 50 and the same one the log line reports - and it was computed here and
            # thrown away, so ``strategy_backtests`` carried no bar count at all and the
            # marketplace Evidence_Validator's "non-null, at least 50" criterion could
            # never pass. It is recorded now, in the same UPDATE as the metrics it
            # describes. Nothing re-judges it here: the 50-bar guard above and the
            # 20-trade significance warning in ``backtesting_engine`` are unchanged.
            await self.backtest_service.update_backtest_results(
                user=user,
                backtest_id=backtest_id,
                results=results,
                executed_bar_count=len(ohlcv_data),
                # BT-07: a run that did not cover its request is stored as what it covered.
                covered_window=(
                    (data_coverage["first_bar"], data_coverage["last_bar"])
                    if data_coverage
                    and (
                        data_coverage.get("truncated_by_cap")
                        or data_coverage.get("starts_after_request")
                    )
                    else None
                ),
            )
            
            logger.info(f"[BACKTEST] Completed backtest {backtest_id} in {execution_time:.2f}s")

            return {
                "backtest_id": backtest_id,
                "status": "completed",
                "results": results,
                # The dates the simulation really covered (BT-05); on the envelope, not in
                # `results`, because `results` is the measured payload with a pinned key set.
                "data_coverage": data_coverage,
                # ── What per-trade risk this run actually simulated ────────────
                # Reported from the same dict the simulator was handed, so it cannot
                # drift from the run. Carried on the ENVELOPE rather than inside
                # `results`, because `results` is the engine's measured payload - its key
                # set is pinned by `BACKTEST_PAYLOAD_EMITTED_KEYS` and persisted to
                # `strategy_backtests`, and configuration is not a measurement.
                #
                # `source` says, per field, whether the number came from the strategy or
                # from a documented default. Without it a client cannot distinguish "this
                # strategy risks 10% per trade" from "this strategy has never been
                # configured and we assumed 10%", which is the distinction the hardcoded
                # literals destroyed.
                "applied_risk": applied_risk,
                # RISK-01: which of stop / target / size were driven per bar by builder
                # blocks (each clamped to `applied_risk`). Empty when none were wired.
                "dynamic_risk_ports": dynamic_ports,
                # The accepted-but-unapplied configuration fields, so a caller can tell a
                # control from a decoration. See CONFIGURATION_FIELDS_NOT_APPLIED.
                "configuration_not_applied": dict(CONFIGURATION_FIELDS_NOT_APPLIED),
            }
            
        except Exception as e:
            logger.error(f"[BACKTEST] Failed: {e}")
            # Update backtest with error status. BT-03: recording the failure must never replace
            # the failure -- if this write itself fails (the database is the thing that broke),
            # the caller still receives the ORIGINAL error below, not a second, unrelated one.
            try:
                await self.backtest_service.update_backtest_results(
                    user=user,
                    backtest_id=backtest_id,
                    results={
                        "status": "failed",
                        "error": str(e),
                        "execution_time_seconds": (datetime.now(timezone.utc) - start_time).total_seconds()
                    }
                )
            except Exception as record_exc:  # noqa: BLE001 - the original error is what matters
                logger.error(
                    f"[BACKTEST] Could not record the failure of {backtest_id}: {record_exc}"
                )
            raise
    
    def _calculate_performance_metrics(
        self,
        stats: Dict,
        equity_curve: List,
        price_data: pd.DataFrame,
        timeframe: str = "5m"
    ) -> Dict:
        """
        PHASE G: Calculate comprehensive performance analytics.

        Args:
            stats: the ENGINE'S ``results`` payload, whose keys are snake_case. It is *not*
                ``portfolio.stats()`` and it does not carry VectorBT's display names.
            equity_curve: Equity curve data
            price_data: Price data DataFrame
            timeframe: the bar size the run actually executed on (e.g. ``"5m"``, ``"1h"``).
                Feeds :func:`backtesting_engine.annualization_factor`, the SAME
                timeframe-derived factor the Sharpe ratio uses, so Sortino and Sharpe are
                annualized consistently instead of Sortino alone assuming a daily bar
                regardless of what was actually simulated. Defaults to the platform's own
                default timeframe, matching the engine's own default.

        Returns:
            Dictionary of performance metrics

        WHY EVERY ``stats`` READ BELOW IS snake_case
            This method used to read ten VectorBT *display* names out of ``stats`` -
            ``Max Drawdown [%]``, ``Net Profit``, ``Total Trades``, ``Best Trade``,
            ``Worst Trade``, ``Win Streak``, ``Loss Streak``, ``Win Rate [%]``,
            ``Avg Winning Trade`` and ``Avg Losing Trade`` - and ``run_backtest`` read two
            more. ``stats`` is the engine's already-normalised ``results`` dict, so all
            twelve missed on **every single run** and each ``, 0)`` default won, fabricating
            twelve columns out of arithmetic on zeros: ``calmar_ratio``,
            ``recovery_factor``, ``average_trade``, ``largest_win``, ``largest_loss``,
            ``consecutive_wins``, ``consecutive_losses``, ``expectancy``, ``kelly``,
            ``sqn``, ``trades_count`` and ``final_capital``. Every one of them was rendered
            to a trader as a measured result.

            Six had a snake_case counterpart to point at. The other six - best and worst
            trade, the two streaks, the two averages - have no engine key at all, so there
            was nothing to repoint them at; they are derived below from the per-trade
            ``net_pnl`` values the engine already puts on ``stats["trades"]``.
        """
        # ── The equity series, on the index the run actually ran on ────────
        # DEFECT 49. This used to build the series with a default RangeIndex and then, at
        # the bottom of the method, do ``equity_series.index = pd.to_datetime(index)`` on
        # it - which reads ``0..239`` as NANOSECONDS since the epoch. All 240 points landed
        # inside one 240ns window in January 1970, so ``resample('M')`` and ``resample('D')``
        # each produced a single bucket and ``pct_change().dropna()`` returned nothing:
        # ``monthly_returns`` and ``daily_returns`` persisted as ``[]`` on every run, for
        # runs that carried a timestamp on every point. Both columns are in the writer's
        # read-key set and both were written, so the key-set contract reported them present
        # and correct while the values were empty - a flat result is indistinguishable from
        # a destroyed index once the list is stored.
        #
        # The timestamps are taken from the curve itself, where they already are, normalised
        # the same way :meth:`_generate_charts` normalises this identical argument.
        timestamps = None
        if isinstance(equity_curve, list) and len(equity_curve) > 0 and isinstance(equity_curve[0], dict):
            equity_series = pd.Series([float(e.get("equity", 0.0)) for e in equity_curve])
            stamps = [e.get("timestamp") for e in equity_curve]
            if all(stamp is not None for stamp in stamps):
                timestamps = pd.to_datetime(pd.Index(stamps), errors="coerce", utc=True)
        else:
            equity_series = pd.Series(equity_curve, dtype=float)

        if len(equity_series) == 0:
            return {"sortino_ratio": 0.0, "calmar_ratio": 0.0, "recovery_factor": 0.0}

        # A curve whose own timestamps are unusable falls back to the bar index the run
        # executed over - the same instants, read off the other end of the same simulation -
        # and only then to leaving the positional index alone. What it must never do again is
        # reinterpret ``0..n-1`` as epoch nanoseconds.
        if timestamps is not None and timestamps.isna().any():
            timestamps = None
        if timestamps is None and isinstance(price_data.index, pd.DatetimeIndex) \
                and len(price_data.index) == len(equity_series):
            timestamps = price_data.index
        if timestamps is not None:
            equity_series.index = timestamps

        returns = equity_series.pct_change().dropna()

        # Calculate additional metrics
        metrics = {}
        
        # Sortino Ratio (downside risk only), annualized by the ACTUAL bar size.
        #
        # This used to be ``(returns.mean() / downside_returns.std()) * (252 ** 0.5)`` -
        # the same hardcoded equities trading-day factor that was already found and fixed
        # on the Sharpe ratio in ``backtesting_engine.py`` (see ``BARS_PER_YEAR`` /
        # ``annualization_factor`` there). It was never applied here, so Sortino stayed
        # wrong by the same multiplicative amount Sharpe used to be - about 20x on the
        # platform's default 5-minute timeframe - even after Sharpe was corrected. This is
        # the metric that actually wins the merge in ``_merge_contested_metrics``
        # (``sortino_ratio`` is in ``RUNTIME_OWNED_METRICS``), so this is the value a
        # trader sees.
        # Regression: tests/test_sortino_annualization_matches_timeframe.py
        downside_returns = returns[returns < 0]
        if len(downside_returns) > 0 and downside_returns.std() > 0:
            metrics["sortino_ratio"] = (
                returns.mean() / downside_returns.std()
            ) * annualization_factor(timeframe)
        else:
            metrics["sortino_ratio"] = 0.0

        # Calmar Ratio (annual return / max drawdown).
        #
        # Dead on arrival for the persisted column - ``calmar_ratio`` is in
        # ``ENGINE_OWNED_METRICS`` and the engine's own (correct) VectorBT figure always
        # wins the merge - but it had the identical hardcoded-252 defect and is fixed here
        # too, so a future refactor that ever makes this value live again (e.g. dropping
        # the merge precedence) does not silently resurrect the bug.
        bars_per_year = annualization_factor(timeframe) ** 2
        if len(equity_series) > 0 and equity_series.iloc[0] != 0:
            annual_return = (equity_series.iloc[-1] / equity_series.iloc[0] - 1) * (
                bars_per_year / len(equity_series)
            )
        else:
            annual_return = 0.0
        # ``max_drawdown_pct``, not ``Max Drawdown [%]``.
        max_dd = _engine_metric(stats, "max_drawdown_pct") / 100
        if max_dd > 0:
            metrics["calmar_ratio"] = annual_return / max_dd
        else:
            metrics["calmar_ratio"] = 0.0
        
        # Recovery Factor (net profit / max drawdown)
        # ``total_pnl``, not ``Net Profit``. The engine computed this figure all along and
        # spent it on a log line; it is a payload key now, which is what gives this read
        # something to point at.
        net_profit = _engine_metric(stats, "total_pnl")
        if max_dd > 0:
            metrics["recovery_factor"] = net_profit / max_dd
        else:
            metrics["recovery_factor"] = 0.0
        
        # Average Trade
        # ``total_trades``, not ``Total Trades``.
        total_trades = int(_engine_metric(stats, "total_trades"))
        if total_trades > 0:
            metrics["average_trade"] = net_profit / total_trades
        else:
            metrics["average_trade"] = 0.0

        # ── Per-trade aggregates, from the engine's own trade rows ─────────
        # ``Best Trade``, ``Worst Trade``, ``Win Streak``, ``Loss Streak``,
        # ``Avg Winning Trade`` and ``Avg Losing Trade`` have no counterpart in the engine's
        # payload, so there is no key to repoint them at. What they wanted is on
        # ``stats["trades"]``: one ``net_pnl`` per closed trade, emitted all along. Deriving
        # all six from that one list also means one definition of "winning" across the
        # method, rather than six lookups that could disagree.
        trade_pnls = _closed_trade_net_pnls(stats)
        wins = [pnl for pnl in trade_pnls if pnl > 0]
        losses = [pnl for pnl in trade_pnls if pnl < 0]

        # Largest Win/Loss
        metrics["largest_win"] = max(wins) if wins else 0.0
        metrics["largest_loss"] = min(losses) if losses else 0.0
        
        # Consecutive Wins/Losses
        metrics["consecutive_wins"] = _longest_streak(trade_pnls, winning=True)
        metrics["consecutive_losses"] = _longest_streak(trade_pnls, winning=False)
        
        # Expectancy
        # ``win_rate_pct``, not ``Win Rate [%]``; the two averages from the trade rows.
        win_rate = _engine_metric(stats, "win_rate_pct") / 100
        avg_win = (sum(wins) / len(wins)) if wins else 0.0
        avg_loss = abs(sum(losses) / len(losses)) if losses else 0.0
        if avg_loss != 0:
            metrics["expectancy"] = (win_rate * avg_win) - ((1 - win_rate) * abs(avg_loss))
        else:
            metrics["expectancy"] = 0.0
        
        # SQN (System Quality Number)
        if total_trades > 0 and returns.std() > 0:
            metrics["sqn"] = (np.sqrt(total_trades) * returns.mean()) / returns.std()
        else:
            metrics["sqn"] = 0.0
        
        # Kelly Criterion
        if avg_loss != 0 and avg_win != 0:
            metrics["kelly"] = win_rate - ((1 - win_rate) / (avg_win / abs(avg_loss)))
        else:
            metrics["kelly"] = 0.0
        
        # ── Monthly and Daily Returns (DEFECT 49) ──────────────────────────
        # Resampled on the DatetimeIndex established at the top of this method. The
        # ``equity_series.index = pd.to_datetime(equity_series.index)`` that used to sit here
        # is gone: by this point the index is already the run's real instants, and re-reading
        # a RangeIndex as epoch nanoseconds is the whole defect.
        #
        # A run shorter than the bucket legitimately yields no rows - a four-hour backtest
        # has no month-over-month return - which is a different thing from the empty lists
        # the nanosecond index produced for every run regardless of span.
        if isinstance(equity_series.index, pd.DatetimeIndex):
            monthly_returns = equity_series.resample('M').last().pct_change().dropna()
            daily_returns = equity_series.resample('D').last().pct_change().dropna()
            metrics["monthly_returns"] = monthly_returns.tolist()
            metrics["daily_returns"] = daily_returns.tolist()
        else:
            # No timestamps anywhere - neither on the curve nor on the bars. An empty list
            # is the honest answer; a positional index resampled as time is not.
            logger.warning(
                "[BACKTEST] equity curve carried no usable timestamps; monthly and daily "
                "returns are not derivable for this run"
            )
            metrics["monthly_returns"] = []
            metrics["daily_returns"] = []
        
        return metrics
    
    def _generate_charts(
        self,
        equity_curve: List,
        price_data: pd.DataFrame,
        metrics: Dict
    ) -> Dict:
        """
        PHASE H: Generate chart data for visualization.
        
        Args:
            equity_curve: Equity curve data
            price_data: Price data DataFrame
            metrics: Performance metrics
            
        Returns:
            Dictionary of chart data
        """
        # ``equity_curve`` arrives as ``eq_df.to_dict(orient="records")`` - a list of
        # ``{"timestamp", "equity"}`` mappings - so ``pd.Series(equity_curve)`` produced a
        # Series OF DICTS with a RangeIndex, and the first arithmetic on it
        # (``cummax()`` in :meth:`_calculate_drawdown_curve`) raised
        # "'>=' not supported between instances of 'dict' and 'dict'". Every backtest that
        # reached charting therefore answered 500.
        #
        # Normalised the same way :meth:`_calculate_performance_metrics` already normalises
        # the identical argument, so the two readers of one value agree about its shape:
        # the values are the equities and the index is the timestamps.
        if (
            isinstance(equity_curve, list)
            and equity_curve
            and isinstance(equity_curve[0], dict)
        ):
            equity_series = pd.Series(
                [float(point.get("equity", 0.0)) for point in equity_curve],
                index=pd.to_datetime([point.get("timestamp") for point in equity_curve]),
            )
        else:
            equity_series = pd.Series(equity_curve, dtype=float)
            equity_series.index = pd.to_datetime(equity_series.index)
        
        # ``astype("int64")``, never ``astype(int)``: a DatetimeIndex converts to epoch
        # NANOSECONDS, which needs 64 bits, and ``int`` is platform-dependent - it is
        # ``int32`` on Windows, where pandas 2.x then refuses the cast outright with
        # "Converting from datetime64[ns] to int32 is not supported". So this raised on
        # every backtest that got as far as charting, on one of the platforms this backend
        # is developed on, and silently truncated nothing on the other. Found by the
        # Requirement 26.4 end-to-end sandbox suite (``tests/sandbox_lifecycle/``).
        charts = {
            "equity_curve": {
                "timestamps": equity_series.index.astype("int64").tolist(),
                "values": equity_series.tolist()
            },
            "drawdown_curve": self._calculate_drawdown_curve(equity_series),
            "monthly_returns": metrics.get("monthly_returns", []),
            "daily_returns": metrics.get("daily_returns", []),
            "price_chart": {
                "timestamps": price_data.index.astype("int64").tolist(),
                "close": price_data["close"].tolist()
            }
        }
        
        return charts
    
    def _calculate_drawdown_curve(self, equity_series: pd.Series) -> Dict:
        """Calculate drawdown curve for charting."""
        running_max = equity_series.cummax()
        drawdown = (equity_series - running_max) / running_max * 100
        
        return {
            # ``int64`` for the same reason as :meth:`_generate_charts` above.
            "timestamps": equity_series.index.astype("int64").tolist(),
            "values": drawdown.tolist()
        }


# Singleton instance
_backtest_runtime = None

def get_backtest_runtime() -> BacktestRuntime:
    """Get singleton BacktestRuntime instance."""
    global _backtest_runtime
    if _backtest_runtime is None:
        _backtest_runtime = BacktestRuntime()
    return _backtest_runtime