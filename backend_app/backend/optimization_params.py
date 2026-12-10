"""What an optimisation may vary in a strategy, and how one trial's values are applied (OPT-04).

WHY THIS EXISTS
---------------
The optimiser used to "apply" a trial by writing its values into
``execution_graph.metadata`` - a dict the backtest reads only ``symbols``, ``timeframe`` and
``risk`` from. A search over ``rsi_window`` therefore ran the same strategy N times and
reported the first of N identical results as "best". The parameter names the Research
console offered (``rsi_window``, ``macd_fast``...) were not tied to any node either, so even
a working apply step would have had nothing to change.

A parameter is now addressed by WHERE it lives:

* ``"<node_id>.<param>"`` - a numeric parameter of one block in the canonical strategy graph
  (an indicator's ``window``, a constant's ``value``...). A trial edits the canonical graph
  and the backtest recompiles it, so the block's own declared bounds are validated by the
  compiler exactly as a saved strategy's are, and the canonical -> engine renames
  (``window`` -> ``period``) happen in the one place that already does them.
* ``"risk.<key>"`` - the strategy's per-trade risk (``stop_loss_pct``, ``take_profit_pct``,
  ``position_size_pct``), as fractions, overriding ``strategies.risk`` for that trial.

Anything else is refused before a single backtest runs, rather than silently ignored.
"""

from __future__ import annotations

import copy
import itertools
import math
from typing import Any, Dict, Iterable, List, Mapping, Optional, Tuple

#: Categories whose numeric parameters may be searched. DATA (market identity) and ACTION
#: (order placement / sizing) are not strategy logic to fit; per-trade size is searchable
#: through ``risk.position_size_pct`` instead, which is what the backtest actually applies.
TUNABLE_CATEGORIES = frozenset({"INDICATOR", "MATH", "LOGIC", "FEATURE_ENGINEERING"})

RISK_PREFIX = "risk."

#: ``risk.<key>`` -> (label, min, max). Fractions of equity / price, as ``strategies.risk``
#: stores them. Bounds are sanity limits for a search, not trading advice.
RISK_PARAMETERS: Dict[str, Tuple[str, float, float]] = {
    "stop_loss_pct": ("Stop loss (fraction)", 0.001, 0.5),
    "take_profit_pct": ("Take profit (fraction)", 0.001, 10.0),
    "position_size_pct": ("Position size (fraction of equity)", 0.001, 1.0),
}

#: The most distinct values one parameter may take in a search.
MAX_POINTS_PER_PARAMETER = 50


class SearchSpaceError(ValueError):
    """A requested search space the strategy cannot run. ``code`` is the API error code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def canonical_graph(version_row: Mapping[str, Any]) -> Dict[str, Any]:
    """The version's canonical ``{"nodes", "edges", ...}`` graph as a plain dict."""
    from backend_app.backend.strategy_dag.schema import extract_raw_graph

    return copy.deepcopy(extract_raw_graph(version_row))


def _spec_params(block_id: str, registry: Any = None) -> Dict[str, Any]:
    """The block's declared params from the same registry the compiler validates against."""
    if registry is None:
        from backend_app.backend.strategy_dag import registry as registry_module

        registry = registry_module.get_registry()
    descriptor = registry.get(block_id)
    if descriptor is None:
        return {}
    return {p.key: p for p in descriptor.params}


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def tunable_parameters(
    graph: Mapping[str, Any],
    current_risk: Optional[Mapping[str, Any]] = None,
    *,
    registry: Any = None,
) -> List[Dict[str, Any]]:
    """Every parameter of this strategy an optimisation may vary, with its current value.

    ``current_risk`` is the per-trade risk a backtest of this strategy applies today, keyed
    as ``strategies.risk`` is (``stop_loss_pct``, ``take_profit_pct``,
    ``position_size_pct``) - the caller resolves it with ``resolve_backtest_risk`` so this
    module stays free of the backtester (Requirement 22.2's importer pin).

    Each entry: ``key``, ``label``, ``kind`` (``integer``/``number``), ``value``, ``min``,
    ``max``, ``step`` and, for node parameters, ``node_id`` / ``block_id`` / ``param``.
    """
    out: List[Dict[str, Any]] = []
    for node in graph.get("nodes") or []:
        if not isinstance(node, Mapping):
            continue
        category = str(node.get("category") or "").upper()
        if category not in TUNABLE_CATEGORIES:
            continue
        node_id = node.get("id")
        block_id = node.get("block_id") or ""
        params = node.get("params") or {}
        specs = _spec_params(block_id, registry)
        for name, value in params.items():
            spec = specs.get(name)
            if spec is None or not _is_number(value):
                continue
            kind = getattr(spec.type, "value", str(spec.type))
            if kind not in ("NUMBER", "INTEGER"):
                continue
            out.append({
                "key": f"{node_id}.{name}",
                "node_id": node_id,
                "block_id": block_id,
                "param": name,
                "label": f"{block_id} · {spec.label or name}",
                "kind": "integer" if kind == "INTEGER" else "number",
                "value": value,
                "min": spec.min,
                "max": spec.max,
                "step": spec.step,
            })

    risk_now = current_risk if isinstance(current_risk, Mapping) else {}
    for name, (label, low, high) in RISK_PARAMETERS.items():
        out.append({
            "key": f"{RISK_PREFIX}{name}",
            "label": label,
            "kind": "number",
            "value": risk_now.get(name),
            "min": low,
            "max": high,
            "step": None,
        })
    return out


def _values_for(key: str, spec: Any) -> List[float]:
    if isinstance(spec, Mapping) and "values" in spec:
        values = list(spec["values"] or [])
    elif isinstance(spec, Mapping) and "range" in spec:
        rng = spec.get("range") or []
        if len(rng) != 2 or not all(_is_number(v) for v in rng):
            raise SearchSpaceError("INVALID_PARAMETER_RANGE", f"{key}: range must be [min, max]")
        n = spec.get("n_points", 10)
        if not isinstance(n, int) or isinstance(n, bool) or n < 1:
            raise SearchSpaceError("INVALID_PARAMETER_RANGE", f"{key}: n_points must be a positive integer")
        if n > MAX_POINTS_PER_PARAMETER:
            raise SearchSpaceError(
                "INVALID_PARAMETER_RANGE",
                f"{key}: at most {MAX_POINTS_PER_PARAMETER} points per parameter",
            )
        low, high = float(rng[0]), float(rng[1])
        if low > high:
            raise SearchSpaceError("INVALID_PARAMETER_RANGE", f"{key}: min is above max")
        values = [low] if n == 1 else [low + (high - low) * i / (n - 1) for i in range(n)]
    else:
        raise SearchSpaceError(
            "INVALID_PARAMETER_RANGE", f"{key}: give either 'values' or 'range' + 'n_points'"
        )
    if not values:
        raise SearchSpaceError("INVALID_PARAMETER_RANGE", f"{key}: no values to search")
    if len(values) > MAX_POINTS_PER_PARAMETER:
        raise SearchSpaceError(
            "INVALID_PARAMETER_RANGE", f"{key}: at most {MAX_POINTS_PER_PARAMETER} values"
        )
    if not all(_is_number(v) for v in values):
        raise SearchSpaceError("INVALID_PARAMETER_RANGE", f"{key}: every value must be a number")
    return [float(v) for v in values]


def validate_search_space(
    parameters: Mapping[str, Any], tunables: Iterable[Mapping[str, Any]]
) -> Dict[str, List[float]]:
    """Check every requested parameter against what this strategy exposes.

    Returns ``key -> candidate values`` (integers rounded for integer parameters). Raises
    :class:`SearchSpaceError` naming the first problem: an unknown key, a value outside the
    block's declared bounds, or a malformed range. ``start_date`` / ``end_date`` are the
    request's date window riding in the same dict and are skipped.
    """
    by_key = {t["key"]: t for t in tunables}
    space: Dict[str, List[float]] = {}
    for key, spec in parameters.items():
        if key in ("start_date", "end_date"):
            continue
        tunable = by_key.get(key)
        if tunable is None:
            raise SearchSpaceError(
                "UNKNOWN_PARAMETER",
                f"'{key}' is not a parameter of this strategy. Searchable parameters are "
                f"'<node_id>.<param>' for a numeric block parameter, or "
                f"{', '.join(RISK_PREFIX + k for k in RISK_PARAMETERS)}.",
            )
        values = _values_for(key, spec)
        if tunable["kind"] == "integer":
            values = sorted({int(round(v)) for v in values})
        low, high = tunable.get("min"), tunable.get("max")
        for v in values:
            if (low is not None and v < low) or (high is not None and v > high):
                raise SearchSpaceError(
                    "PARAMETER_OUT_OF_BOUNDS",
                    f"{key}={v} is outside the allowed range [{low}, {high}]",
                )
        space[key] = values
    if not space:
        raise SearchSpaceError("EMPTY_SEARCH_SPACE", "Choose at least one parameter to search.")
    return space


def grid_size(space: Mapping[str, List[float]]) -> int:
    size = 1
    for values in space.values():
        size *= len(values)
    return size


def grid(space: Mapping[str, List[float]]) -> List[Dict[str, float]]:
    keys = list(space)
    return [dict(zip(keys, combo)) for combo in itertools.product(*(space[k] for k in keys))]


def apply_parameters(
    graph: Mapping[str, Any],
    strategy_risk: Optional[Mapping[str, Any]],
    params: Mapping[str, Any],
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """``(graph, risk)`` with one trial's values applied. Neither input is mutated.

    Keys that are neither a node parameter nor a ``risk.`` key raise
    :class:`SearchSpaceError`; validate the space first with :func:`validate_search_space`.
    """
    new_graph = copy.deepcopy(dict(graph))
    new_risk: Dict[str, Any] = dict(strategy_risk) if isinstance(strategy_risk, Mapping) else {}
    nodes = {n.get("id"): n for n in new_graph.get("nodes") or [] if isinstance(n, dict)}
    for key, value in params.items():
        if key in ("start_date", "end_date"):
            continue
        if key.startswith(RISK_PREFIX):
            name = key[len(RISK_PREFIX):]
            if name not in RISK_PARAMETERS:
                raise SearchSpaceError("UNKNOWN_PARAMETER", f"'{key}' is not a risk parameter")
            new_risk[name] = float(value)
            continue
        node_id, _, param = key.partition(".")
        node = nodes.get(node_id)
        if node is None or not param or param not in (node.get("params") or {}):
            raise SearchSpaceError("UNKNOWN_PARAMETER", f"'{key}' is not a parameter of this strategy")
        current = node["params"][param]
        node["params"][param] = (
            int(round(float(value))) if isinstance(current, int) and not isinstance(current, bool)
            else float(value)
        )
    return new_graph, new_risk
