"""
backend/strategy_dag/custom_indicators.py - checking a saved custom indicator.

A custom indicator is a named fragment of a strategy graph: INDICATOR, MATH, LOGIC and
FEATURE_ENGINEERING blocks plus the edges between them. The builder saves a selection of
blocks as one, and inserting one pastes a copy of those blocks into a strategy, so a
strategy that uses a custom indicator is still an ordinary graph of registry blocks and
every downstream consumer (validator, compiler, engine, marketplace) is unchanged.

This module is pure (no I/O). :func:`normalise_definition` takes what a client sent and
either returns the canonical definition to store or raises
:class:`CustomIndicatorInvalid` carrying every problem found.

What is checked
---------------
* Shape and size: 1..``MAX_NODES`` nodes, at most ``MAX_EDGES`` edges, unique ids.
* Every block exists in the registry and belongs to an allowed category. DATA, ML_DL and
  ACTION blocks are refused: a market feed would hard-code a symbol, a model needs its own
  training lifecycle, and an order inside a reusable indicator would trade wherever the
  indicator is dropped.
* Every edge stays inside the fragment.
* The fragment passes the real validator. Problems that only mean "this is a fragment, not
  a whole strategy" are expected and ignored: the indicator's own inputs are unconnected,
  and it has no market feed or order block. Anything else (illegal connection, bad
  parameter, cycle, look-ahead shift, ...) is a refusal.

What is derived, never trusted from the client
----------------------------------------------
* ``inputs``: every required input port no internal edge feeds. These are what the user
  connects after inserting the indicator.
* ``outputs``: every output port of a node no internal edge leaves, i.e. the fragment's
  results.
* Node ports and categories come from the validator's canonical graph.
"""

from __future__ import annotations

from typing import Any, Dict, List, Mapping, Optional, Set, Tuple

from backend_app.backend.strategy_dag.schema import (
    BlockCategory,
    EdgeSpec,
    GraphParseError,
    NodeSpec,
    StrategyGraph,
)

#: Upper bounds. Kept well under the strategy graph limits so an indicator can be
#: dropped into a strategy several times.
MAX_NODES = 40
MAX_EDGES = 80

#: Categories a custom indicator may contain.
ALLOWED_CATEGORIES: Tuple[BlockCategory, ...] = (
    BlockCategory.INDICATOR,
    BlockCategory.MATH,
    BlockCategory.LOGIC,
    BlockCategory.FEATURE_ENGINEERING,
)

#: Validator codes that only say "this is a fragment, not a whole strategy".
FRAGMENT_EXPECTED_CODES = frozenset(
    {
        "REQUIRED_INPUT_MISSING",
        "MISSING_REQUIRED_CATEGORY",
        "ACTION_UNREACHABLE_FROM_DATA",
        "ACTION_INPUT_PROVENANCE",
        "ORPHAN_NODE",
        "WARMUP_EXCEEDS_HISTORY",
        "TERMINAL_HAS_NO_OUTPUT",
    }
)

#: Presentation keys kept on a stored node. Everything else in ``ui`` is dropped.
_KEPT_UI_KEYS = ("position", "label")


class CustomIndicatorInvalid(ValueError):
    """The definition cannot be stored. ``issues`` lists every problem found."""

    def __init__(self, issues: List[Dict[str, Any]]):
        self.issues = issues
        first = issues[0]["message"] if issues else "invalid custom indicator"
        super().__init__(first)


def _issue(code: str, message: str, node_id: Optional[str] = None) -> Dict[str, Any]:
    out: Dict[str, Any] = {"code": code, "message": message}
    if node_id:
        out["node_id"] = node_id
    return out


def _registry(registry: Any) -> Any:
    if registry is not None:
        return registry
    from backend_app.backend.strategy_dag.registry import get_registry

    return get_registry()


def _descriptor(registry: Any, block_id: str) -> Any:
    getter = getattr(registry, "get", None)
    if callable(getter):
        return getter(block_id)
    return None


def _clean_ui(ui: Mapping[str, Any]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    position = ui.get("position") if isinstance(ui, Mapping) else None
    if isinstance(position, Mapping):
        try:
            out["position"] = {
                "x": float(position.get("x", 0)),
                "y": float(position.get("y", 0)),
            }
        except (TypeError, ValueError):
            out["position"] = {"x": 0.0, "y": 0.0}
    label = ui.get("label") if isinstance(ui, Mapping) else None
    if isinstance(label, str) and label.strip():
        out["label"] = label.strip()[:80]
    return out


def _parse(raw: Any) -> Tuple[List[NodeSpec], List[EdgeSpec], List[Dict[str, Any]]]:
    issues: List[Dict[str, Any]] = []
    if not isinstance(raw, Mapping):
        raise CustomIndicatorInvalid(
            [_issue("DEFINITION_NOT_OBJECT", "The definition must be an object.")]
        )
    raw_nodes = raw.get("nodes")
    raw_edges = raw.get("edges") if raw.get("edges") is not None else []
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise CustomIndicatorInvalid(
            [_issue("DEFINITION_EMPTY", "A custom indicator needs at least one block.")]
        )
    if not isinstance(raw_edges, list):
        raise CustomIndicatorInvalid(
            [_issue("DEFINITION_EDGES_INVALID", "'edges' must be a list.")]
        )
    if len(raw_nodes) > MAX_NODES:
        raise CustomIndicatorInvalid(
            [
                _issue(
                    "DEFINITION_TOO_LARGE",
                    f"A custom indicator can hold at most {MAX_NODES} blocks; this one has {len(raw_nodes)}.",
                )
            ]
        )
    if len(raw_edges) > MAX_EDGES:
        raise CustomIndicatorInvalid(
            [
                _issue(
                    "DEFINITION_TOO_LARGE",
                    f"A custom indicator can hold at most {MAX_EDGES} connections; this one has {len(raw_edges)}.",
                )
            ]
        )

    nodes: List[NodeSpec] = []
    for item in raw_nodes:
        try:
            node = NodeSpec.from_dict(item)
        except GraphParseError as exc:
            issues.append(_issue("NODE_UNREADABLE", str(exc)))
            continue
        node.ui = _clean_ui(node.ui)
        nodes.append(node)

    edges: List[EdgeSpec] = []
    for item in raw_edges:
        try:
            edges.append(EdgeSpec.from_dict(item))
        except GraphParseError as exc:
            issues.append(_issue("EDGE_UNREADABLE", str(exc)))
    return nodes, edges, issues


def _derive_ports(
    nodes: List[NodeSpec], edges: List[EdgeSpec]
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    fed: Set[Tuple[str, str]] = {(e.target, e.target_port) for e in edges}
    leaves_out: Set[str] = {e.source for e in edges}
    inputs: List[Dict[str, Any]] = []
    outputs: List[Dict[str, Any]] = []
    for node in nodes:
        label = node.ui.get("label") or node.block_id
        for port in node.inputs:
            if port.required and (node.id, port.name) not in fed:
                inputs.append(
                    {
                        "node_id": node.id,
                        "port": port.name,
                        "type": port.type.value,
                        "label": f"{label} · {port.name}",
                    }
                )
        if node.id not in leaves_out:
            for port in node.outputs:
                outputs.append(
                    {
                        "node_id": node.id,
                        "port": port.name,
                        "type": port.type.value,
                        "label": f"{label} · {port.name}",
                    }
                )
    return inputs, outputs


def normalise_definition(raw: Any, registry: Any = None) -> Dict[str, Any]:
    """The canonical definition to store, or :class:`CustomIndicatorInvalid`."""
    from backend_app.backend.strategy_dag import validator as dag_validator

    nodes, edges, issues = _parse(raw)
    resolved = _registry(registry)

    ids = [n.id for n in nodes]
    if len(set(ids)) != len(ids):
        issues.append(_issue("DUPLICATE_NODE_ID", "Two blocks share the same id."))
    edge_ids = [e.id for e in edges]
    if len(set(edge_ids)) != len(edge_ids):
        issues.append(_issue("DUPLICATE_EDGE_ID", "Two connections share the same id."))

    known = set(ids)
    for edge in edges:
        if edge.source not in known or edge.target not in known:
            issues.append(
                _issue(
                    "EDGE_LEAVES_INDICATOR",
                    "Every connection must start and end on a block inside the custom indicator.",
                )
            )

    for node in nodes:
        descriptor = _descriptor(resolved, node.block_id)
        if descriptor is None:
            issues.append(
                _issue(
                    "UNKNOWN_BLOCK",
                    f"Block '{node.block_id}' is not available on this platform.",
                    node.id,
                )
            )
            continue
        category = descriptor.category
        node.category = category
        if not node.ui.get("label"):
            node.ui["label"] = str(descriptor.display_name or node.block_id)[:80]
        if category not in ALLOWED_CATEGORIES:
            issues.append(
                _issue(
                    "BLOCK_NOT_ALLOWED",
                    f"'{descriptor.display_name}' is an {category.value.lower()} block. A custom indicator "
                    "can contain indicator, maths, logic and feature blocks only.",
                    node.id,
                )
            )

    if issues:
        raise CustomIndicatorInvalid(issues)

    graph = StrategyGraph(nodes=nodes, edges=edges)
    report = dag_validator.validate(graph, resolved, include_migration_issues=False)
    for err in report.errors:
        code = str(err.get("code") or "")
        if code in FRAGMENT_EXPECTED_CODES:
            continue
        issues.append(
            _issue(
                code or "INVALID", str(err.get("message") or code), err.get("node_id")
            )
        )
    if issues:
        raise CustomIndicatorInvalid(issues)

    canonical = report.canonical_graph or graph
    by_id = {n.id: n for n in canonical.nodes}
    final_nodes: List[NodeSpec] = []
    for node in nodes:
        server = by_id.get(node.id, node)
        server.ui = node.ui
        final_nodes.append(server)

    inputs, outputs = _derive_ports(final_nodes, edges)
    if not outputs:
        raise CustomIndicatorInvalid(
            [_issue("NO_OUTPUT", "The custom indicator produces no output.")]
        )

    return {
        "nodes": [n.to_dict() for n in final_nodes],
        "edges": [e.to_dict() for e in edges],
        "inputs": inputs,
        "outputs": outputs,
    }
