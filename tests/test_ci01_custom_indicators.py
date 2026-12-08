"""CI-01 -- what a custom indicator may contain, checked without a database.

``normalise_definition`` is the only gate between a client's selection of blocks and the
``custom_indicators`` table, so each refusal here is a strategy that could otherwise have
pasted an unrunnable or unsafe fragment into someone's graph.
"""

from __future__ import annotations

import pytest

from backend_app.backend.strategy_dag.custom_indicators import (
    MAX_NODES,
    CustomIndicatorInvalid,
    normalise_definition,
)


def _node(node_id, block_id, category, params=None, ui=None):
    return {"id": node_id, "block_id": block_id, "category": category,
            "params": params or {}, "ui": ui or {}}


def _edge(edge_id, source, source_port, target, target_port):
    return {"id": edge_id, "source": source, "source_port": source_port,
            "target": target, "target_port": target_port}


def rsi_above_70():
    return {
        "nodes": [
            _node("a", "rsi", "INDICATOR", {"window": 14},
                  {"position": {"x": 10, "y": 20}, "label": "RSI", "colour": "red"}),
            _node("b", "constant", "MATH", {"value": 70}),
            _node("c", "gt", "LOGIC"),
        ],
        "edges": [
            _edge("e1", "a", "value", "c", "left"),
            _edge("e2", "b", "value", "c", "right"),
        ],
    }


def _codes(definition):
    with pytest.raises(CustomIndicatorInvalid) as info:
        normalise_definition(definition)
    return [issue["code"] for issue in info.value.issues]


def test_valid_fragment_derives_its_inputs_and_outputs():
    out = normalise_definition(rsi_above_70())
    assert out["inputs"] == [
        {"node_id": "a", "port": "series", "type": "PRICE_SERIES", "label": "RSI · series"}
    ]
    assert [(o["node_id"], o["port"], o["type"]) for o in out["outputs"]] == [
        ("c", "out", "BOOLEAN_SERIES")
    ]
    assert [n["id"] for n in out["nodes"]] == ["a", "b", "c"]
    assert len(out["edges"]) == 2


def test_presentation_is_trimmed_to_position_and_label():
    out = normalise_definition(rsi_above_70())
    rsi = out["nodes"][0]
    assert rsi["ui"] == {"position": {"x": 10.0, "y": 20.0}, "label": "RSI"}
    # A node without a label gets the block's display name, not its id.
    from backend_app.backend.strategy_dag.registry import get_registry

    assert out["nodes"][2]["ui"]["label"] == get_registry().get("gt").display_name


def test_ports_and_categories_come_from_the_registry_not_the_client():
    definition = rsi_above_70()
    definition["nodes"][0]["category"] = "LOGIC"
    definition["nodes"][0]["outputs"] = [{"port": "value", "type": "SIGNAL"}]
    out = normalise_definition(definition)
    rsi = out["nodes"][0]
    assert rsi["category"] == "INDICATOR"
    assert rsi["outputs"][0]["type"] == "SCALAR_SERIES"


@pytest.mark.parametrize("block_id,category", [
    ("action_buy_market", "ACTION"),
    ("ohlcv_feed", "DATA"),
])
def test_orders_and_market_feeds_are_refused(block_id, category):
    assert "BLOCK_NOT_ALLOWED" in _codes({"nodes": [_node("x", block_id, category)], "edges": []})


def test_unknown_block_is_refused():
    assert "UNKNOWN_BLOCK" in _codes({"nodes": [_node("x", "not_a_block", "INDICATOR")], "edges": []})


def test_bad_parameter_is_refused():
    assert "PARAM_OUT_OF_RANGE" in _codes(
        {"nodes": [_node("a", "rsi", "INDICATOR", {"window": -3})], "edges": []}
    )


def test_illegal_connection_is_refused():
    codes = _codes({
        "nodes": [_node("a", "gt", "LOGIC"), _node("b", "rsi", "INDICATOR")],
        "edges": [_edge("e", "a", "out", "b", "series")],
    })
    assert "ILLEGAL_CATEGORY_FLOW" in codes


def test_connection_leaving_the_fragment_is_refused():
    codes = _codes({
        "nodes": [_node("a", "rsi", "INDICATOR")],
        "edges": [_edge("e", "elsewhere", "value", "a", "series")],
    })
    assert codes == ["EDGE_LEAVES_INDICATOR"]


def test_cycle_is_refused():
    codes = _codes({
        "nodes": [_node("a", "add", "MATH"), _node("b", "add", "MATH")],
        "edges": [_edge("e1", "a", "out", "b", "left"), _edge("e2", "b", "out", "a", "left")],
    })
    assert "CYCLE" in codes


def test_size_limit():
    nodes = [_node(f"n{i}", "abs", "MATH") for i in range(MAX_NODES + 1)]
    assert _codes({"nodes": nodes, "edges": []}) == ["DEFINITION_TOO_LARGE"]


@pytest.mark.parametrize("definition", [None, [], {"nodes": []}, {"nodes": "x"}, {"nodes": [1], "edges": 3}])
def test_malformed_definitions_are_refused(definition):
    with pytest.raises(CustomIndicatorInvalid):
        normalise_definition(definition)


def test_duplicate_node_ids_are_refused():
    nodes = [_node("a", "abs", "MATH"), _node("a", "abs", "MATH")]
    assert "DUPLICATE_NODE_ID" in _codes({"nodes": nodes, "edges": []})


def test_forbidden_exchange_param_is_stripped():
    definition = rsi_above_70()
    definition["nodes"][0]["params"]["exchange"] = "binance"
    out = normalise_definition(definition)
    assert "exchange" not in out["nodes"][0]["params"]
