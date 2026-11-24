"""PRICE-FWD-01: the Price_Range weighs the strategy's paper, testnet and live record.

Pins, against the real evaluator:

* the new anchors (INR 199 … 2999, $2.99 … $35.99 recommended);
* a backtest-only strategy's maximum is held at 150 % of recommended, a paper record lifts it
  to 200 %, testnet / live to 250 %;
* an established forward record that trades WORSE than the backtests lowers the price, and
  one that matches them raises it;
* an un-established track (too few trades or days) moves nothing;
* the track is read from the row (no exchange = paper; sandbox = testnet; real money = live,
  and an unrecorded environment is never live);
* the forward record is part of the inputs digest, and the evaluation is deterministic;
* the read is owner- and strategy-scoped, and floats from the driver become exact decimals.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from backend_app.backend.marketplace import forward_evidence as fe
from backend_app.backend.marketplace import pricing_evaluator as pe


def _conditions(pf: str = "1.8", win: str = "55", n: int = 4):
    rows = []
    for i in range(n):
        rows.append(
            {
                "source_backtest_id": f"bt-{i}",
                "total_return_pct": Decimal("30"),
                "sharpe_ratio": Decimal("1.5"),
                "sortino_ratio": Decimal("2.0"),
                "max_drawdown_pct": Decimal("12"),
                "win_rate_pct": Decimal(win),
                "profit_factor": Decimal(pf),
                "total_trades": 50,
                "start_date": date(2025, 1, 1),
                "end_date": date(2025, 12, 31),
                "dataset_checksum": f"ck{i}",
                "dag_hash": "dag",
                "executed_bar_count": 8760,
                "final_capital": Decimal("13000"),
            }
        )
    return rows


T0 = datetime(2026, 10, 1, tzinfo=timezone.utc)


def _round_trips(
    track: str, count: int, *, win_every: int = 2, days: int = 20, start=T0
):
    """``count`` buy→sell round trips over ``days`` days; every ``win_every``-th one loses."""
    exchange = None if track == "paper" else "binance"
    sandbox = {"paper": None, "testnet": True, "live": False}[track]
    rows = []
    step = timedelta(days=days) / max(1, 2 * count)
    for i in range(count):
        losing = win_every and (i % win_every == win_every - 1)
        sell = "95" if losing else "110"
        for j, (side, price) in enumerate((("buy", "100"), ("sell", sell))):
            at = start + step * (2 * i + j)
            rows.append(
                {
                    "execution_id": f"{track}-{i}-{j}",
                    "status": "COMPLETED",
                    "exchange_id": exchange,
                    "is_sandbox": sandbox,
                    "symbol": "BTCUSDT",
                    "side": side,
                    "filled_size": "1",
                    "avg_price": price,
                    "price": price,
                    "filled_at": at.isoformat(),
                    "fee": None,
                }
            )
    return rows


# ── anchors and ceilings ────────────────────────────────────────────────────


def test_inr_band_is_199_to_2999_and_usd_follows_it():
    assert pe.ANCHORS["INR"] == (19_900, 280_000)
    assert pe.ANCHORS["INR"][0] + pe.ANCHORS["INR"][1] == 299_900
    assert pe.ANCHORS["USD"] == (299, 3_300)
    assert pe.EVALUATOR_VERSION == "pricing-evaluator/2.0.0-statistical"


def test_backtest_only_maximum_is_held_at_150_percent():
    ev = pe.evaluate(_conditions(), "INR", fe.empty_summary())
    mn, rec, mx = ev.price_range
    assert ev.tier == "backtest" and ev.maximum_ratio_pct == 150
    assert mx == rec * 150 // 100 and mn == rec * 60 // 100
    assert ev.quality == ev.backtest_quality and ev.forward_quality is None
    # No forward record supplied at all behaves the same.
    assert pe.price_range(_conditions(), "INR") == ev.price_range


@pytest.mark.parametrize(
    "track,ratio", [("paper", 200), ("testnet", 250), ("live", 250)]
)
def test_an_established_track_lifts_the_ceiling(track, ratio):
    forward = fe.summarize(_round_trips(track, 12))
    assert forward[track].established
    ev = pe.evaluate(_conditions(), "INR", forward)
    assert ev.tier == track and ev.maximum_ratio_pct == ratio
    assert (
        ev.price_range.maximum_price_minor
        == ev.price_range.recommended_price_minor * ratio // 100
    )


# ── the forward record moves the price both ways ────────────────────────────


def test_forward_record_worse_than_backtests_lowers_the_price():
    base = pe.evaluate(_conditions(pf="2.2", win="60"), "INR", fe.empty_summary())
    # Every second trade loses: win rate 50 %, profit factor 10/5 = 2.0 - close to backtest.
    # Every trade but one in four loses: far below what the backtests promised.
    poor = fe.summarize(_round_trips("live", 12, win_every=1))  # all losers
    ev = pe.evaluate(_conditions(pf="2.2", win="60"), "INR", poor)
    assert ev.forward_quality is not None and ev.forward_quality < ev.backtest_quality
    assert (
        ev.price_range.recommended_price_minor
        < base.price_range.recommended_price_minor
    )


def test_forward_record_matching_backtests_raises_a_weak_backtest_score():
    weak = _conditions(pf="1.3", win="45")
    base = pe.evaluate(weak, "INR", fe.empty_summary())
    strong = fe.summarize(_round_trips("live", 12, win_every=0))  # every trade wins
    ev = pe.evaluate(weak, "INR", strong)
    assert ev.forward_quality > ev.backtest_quality
    assert (
        ev.price_range.recommended_price_minor
        > base.price_range.recommended_price_minor
    )
    assert ev.forward_weight_pct == 60


def test_an_unestablished_track_moves_nothing():
    few_trades = fe.summarize(_round_trips("live", fe.MIN_CLOSED_TRADES - 1))
    short_span = fe.summarize(_round_trips("live", 20, days=fe.MIN_SPAN_DAYS - 1))
    base = pe.evaluate(_conditions(), "INR", fe.empty_summary())
    for forward in (few_trades, short_span):
        assert not forward["live"].established
        ev = pe.evaluate(_conditions(), "INR", forward)
        assert ev.price_range == base.price_range and ev.tier == "backtest"
        entry = ev.forward["live"]
        assert entry["quality"] is None
        assert entry["trades_needed"] > 0 or entry["days_needed"] > 0


def test_tracks_blend_by_weight_and_strongest_track_sets_the_share():
    forward = fe.summarize(
        _round_trips("paper", 12, win_every=0) + _round_trips("live", 12, win_every=1)
    )
    ev = pe.evaluate(_conditions(), "INR", forward)
    paper_q, live_q = ev.forward["paper"]["quality"], ev.forward["live"]["quality"]
    assert ev.forward_quality == pe._div_half_even(1 * paper_q + 3 * live_q, 4)
    assert ev.tier == "live" and ev.forward_weight_pct == 60


# ── reading the record ─────────────────────────────────────────────────────


def test_classify_never_promotes_an_unrecorded_environment_to_live():
    assert fe.classify({"exchange_id": None}) == "paper"
    assert fe.classify({"exchange_id": ""}) == "paper"
    assert fe.classify({"exchange_id": "binance", "is_sandbox": True}) == "testnet"
    assert fe.classify({"exchange_id": "binance", "is_sandbox": None}) == "testnet"
    assert fe.classify({"exchange_id": "binance", "is_sandbox": False}) == "live"


def test_summary_counts_closed_trades_on_average_cost_and_ignores_unfilled_rows():
    rows = _round_trips("testnet", 3, win_every=0)
    rows.append({**rows[0], "execution_id": "x-failed", "status": "FAILED"})
    rows.append({**rows[0], "execution_id": "x-zero", "filled_size": "0"})
    # A sell with no position before it is not a trade.
    rows.insert(
        0,
        {
            **rows[1],
            "execution_id": "orphan-sell",
            "filled_at": (T0 - timedelta(days=1)).isoformat(),
        },
    )
    stats = fe.summarize(rows)["testnet"]
    assert stats.closed_trades == 3 and stats.winning_trades == 3
    assert stats.gross_profit == Decimal("30") and stats.gross_loss == 0


def test_a_driver_float_is_refused_by_the_pure_summary():
    with pytest.raises(TypeError):
        fe.summarize(
            [
                {
                    "status": "COMPLETED",
                    "side": "buy",
                    "filled_size": 0.1,
                    "avg_price": "1",
                    "filled_at": T0.isoformat(),
                }
            ]
        )


def test_read_fills_is_owner_and_strategy_scoped_and_makes_floats_exact():
    calls = []

    class _Q:
        def __getattr__(self, name):
            def _call(*args, **kwargs):
                calls.append((name, args))
                return self

            return _call

        def execute(self):
            class R:
                data = [{"filled_size": 0.1, "avg_price": "100", "status": "COMPLETED"}]

            return R()

    class _Svc:
        def table(self, name):
            calls.append(("table", (name,)))
            return _Q()

    rows = fe.read_fills(_Svc(), "strat-1", "owner-1")
    assert ("table", ("execution_records",)) in calls
    assert ("eq", ("strategy_id", "strat-1")) in calls
    assert ("eq", ("tenant_id", "owner-1")) in calls
    assert rows[0]["filled_size"] == Decimal("0.1")


# ── determinism and the digest ─────────────────────────────────────────────


def test_forward_record_is_part_of_the_digest_and_evaluation_is_deterministic():
    conditions = _conditions()
    a = fe.summarize(_round_trips("live", 12))
    b = fe.summarize(list(reversed(_round_trips("live", 12))))
    assert pe.inputs_digest(conditions, a) == pe.inputs_digest(conditions, b)
    assert pe.evaluate(conditions, "USD", a) == pe.evaluate(conditions, "USD", b)
    more = fe.summarize(_round_trips("live", 13))
    assert pe.inputs_digest(conditions, more) != pe.inputs_digest(conditions, a)
    assert pe.inputs_digest(conditions, fe.empty_summary()) != pe.inputs_digest(
        conditions
    )


def test_every_range_stays_ordered_and_bounded_across_tiers_and_currencies():
    for currency in pe.ANCHORS:
        for forward in (
            fe.empty_summary(),
            fe.summarize(_round_trips("paper", 12)),
            fe.summarize(_round_trips("live", 30, win_every=0)),
            fe.summarize(_round_trips("live", 30, win_every=1)),
        ):
            mn, rec, mx = pe.price_range(_conditions(), currency, forward)
            assert 1 <= mn <= rec <= mx <= pe.ABSOLUTE_MAX_MINOR
            assert all(type(v) is int for v in (mn, rec, mx))


def test_a_base_asset_fee_is_priced_at_the_fill_not_read_as_quote():
    # A 1E-7 BTC fee on a 100 USDT fill is 0.00001 USDT, not 0.0000001 - and 1 BTC of fee
    # on the sell (an absurd but unambiguous figure) must cost the trade 110 USDT.
    rows = _round_trips("live", 1, win_every=0)
    for row in rows:
        row["symbol"] = "BTC/USDT"
    rows[1].update(fee="1", fee_currency="BTC")
    stats = fe.summarize(rows)["live"]
    assert stats.closed_trades == 1
    assert stats.gross_profit == 0 and stats.gross_loss == Decimal("100")
    # Unknown currency on a venue fill: not statable, counted as zero.
    rows[1].update(fee="1", fee_currency="XYZ")
    assert fe.summarize(rows)["live"].gross_profit == Decimal("10")
