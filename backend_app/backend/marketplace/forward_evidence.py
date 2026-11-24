"""backend_app/backend/marketplace/forward_evidence.py - a strategy's paper, testnet and live record.

PRICE-FWD-01. The Pricing_Evaluator priced a Listing from its backtests alone, so a strategy
that only *looked* good in hindsight earned the same Price_Range as one that has gone on to
trade the way its backtests said it would. This module turns the strategy's own forward
history into figures the evaluator can weigh beside the backtests.

Exposes
-------
TRACKS                  ``("paper", "testnet", "live")`` - the three forward tracks
MIN_CLOSED_TRADES       10 - a track with fewer closed trades is not yet established
MIN_SPAN_DAYS           7  - a track spanning fewer days is not yet established
EXECUTION_SELECT        the ``execution_records`` columns :func:`read_fills` reads
READ_CAP                5000 - the most fills read per strategy
TrackStats              one track's summary
classify(row)           which track one execution row belongs to
summarize(rows)         ``{track: TrackStats}`` for every track (empty tracks included)
canonical(summary)      the digest payload: exact text, sorted keys
read_fills(svc, strategy_id, owner_id)   the one read, owner-scoped (injected client)

WHERE THE RECORD COMES FROM, AND WHY IT CANNOT BE FORGED
--------------------------------------------------------
``execution_records`` is the platform's own execution ledger: one row per order the bot
runner placed for a strategy, in paper, on a testnet or with real money. Since MKT-07 the
``authenticated`` role holds SELECT on it and nothing else, so **the seller being priced
cannot write their own track record** - the same reason ``eligibility_gate`` reads its
live-history criterion here. ``strategy_deployments`` carries trade counters too, but the
owner's client can write it, and in production its counters read 0 for every deployment.

A row's track:

* ``paper``   - no ``exchange_id``: the order filled against the paper ledger.
* ``testnet`` - an ``exchange_id`` and ``is_sandbox = true``.
* ``live``    - an ``exchange_id`` and ``is_sandbox = false``: real money.

A venue row whose ``is_sandbox`` is NULL (written before EXEC-ENV-01 stamped the flag) is
counted as ``testnet``, never ``live``: an unrecorded environment must not earn the weight
real money earns.

HOW A TRADE IS COUNTED
----------------------
Per (track, symbol), oldest first, on average cost - the method ``routers/orders.py`` uses for
Trade History (LIVE-PNL-01). A buy adds to the position; a sell realises
``(price - average cost) * quantity - fee`` on the part that has a cost basis and is one
closed trade. A sell with no position (its buys predate the read) is not a trade here,
rather than a guessed one. A venue fee is stated in the quote currency by
``core.fee_conversion.fee_in_quote`` - the rule Trade History uses (LIVE-FEE-01), so a fee
charged in the base asset (``1E-7`` BTC) is priced at the fill rather than read as dollars. A
fee that is absent or cannot be stated in quote counts as zero - the paper ledger records its
fees elsewhere - which flatters a track slightly and never penalises one.

PURE, EXCEPT FOR ONE FUNCTION
-----------------------------
Everything but :func:`read_fills` is pure and takes no clock, no client and no ``float``: a
fractional ``float`` is refused, as ``pricing_evaluator`` refuses one (Requirement 8.13).
:func:`read_fills` takes the client as an argument, as ``eligibility_gate`` does, and converts
the driver's floats to the exact decimals they were parsed from before returning.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from types import MappingProxyType
from typing import Any, Dict, Iterable, List, Mapping, NamedTuple, Optional, Tuple

from backend_app.core.fee_conversion import fee_in_quote

__all__ = [
    "TRACKS",
    "MIN_CLOSED_TRADES",
    "MIN_SPAN_DAYS",
    "EXECUTION_SELECT",
    "READ_CAP",
    "TrackStats",
    "classify",
    "summarize",
    "canonical",
    "read_fills",
]

TRACKS: Tuple[str, ...] = ("paper", "testnet", "live")

#: A track is ESTABLISHED, and so allowed to move the price, once it has at least this many
#: closed trades over at least :data:`MIN_SPAN_DAYS` days. Below either, it is reported to the
#: owner with what it still needs, and it moves nothing.
MIN_CLOSED_TRADES = 10
MIN_SPAN_DAYS = 7

#: The most fills read per strategy, oldest first. A strategy past this many keeps its
#: earliest record; the span and counts are then a lower bound, never an inflation.
READ_CAP = 5000

#: ``execution_records`` columns read. ``fee`` is the JSON path the watchdog records the
#: venue fee at (LIVE-FEE-01), aliased so the row carries it as a plain key.
EXECUTION_SELECT = (
    "execution_id, strategy_id, tenant_id, status, exchange_id, is_sandbox, symbol, side, "
    "filled_size, avg_price, price, filled_at, submitted_at, created_at, "
    "fee:result->trade_result->>fee, fee_currency:result->trade_result->>fee_currency"
)

_ZERO = Decimal(0)
_SECONDS_PER_DAY = Decimal(86400)


class TrackStats(NamedTuple):
    """One forward track's summary. Every amount is a ``Decimal`` in the quote currency."""

    fills: int
    closed_trades: int
    winning_trades: int
    gross_profit: Decimal
    gross_loss: Decimal
    first_at: Optional[datetime]
    last_at: Optional[datetime]

    @property
    def span_days(self) -> Decimal:
        if self.first_at is None or self.last_at is None:
            return _ZERO
        return (
            Decimal(int((self.last_at - self.first_at).total_seconds()))
            / _SECONDS_PER_DAY
        )

    @property
    def established(self) -> bool:
        return (
            self.closed_trades >= MIN_CLOSED_TRADES and self.span_days >= MIN_SPAN_DAYS
        )


_EMPTY = TrackStats(0, 0, 0, _ZERO, _ZERO, None, None)


# ══════════════════════════════════════════════════════════════════════════
# READING ONE ROW
# ══════════════════════════════════════════════════════════════════════════


def classify(row: Mapping[str, Any]) -> str:
    """The track one ``execution_records`` row belongs to. See the module docstring."""
    exchange = row.get("exchange_id")
    if exchange is None or str(exchange).strip() == "":
        return "paper"
    return "live" if row.get("is_sandbox") is False else "testnet"


def _decimal(value: Any) -> Optional[Decimal]:
    """An exact, finite, non-negative-or-not figure, or ``None`` when absent or unparseable."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, float):
        raise TypeError(
            "forward evidence must arrive as exact decimals - read_fills converts the "
            "driver's floats; a float here means a caller skipped it (Requirement 8.13)"
        )
    try:
        number = value if isinstance(value, Decimal) else Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        return None
    return number if number.is_finite() else None


def _fee_in_quote(row: Mapping[str, Any], track: str, price: Decimal) -> Decimal:
    """The row's fee in the quote currency (LIVE-FEE-01's rule), zero when unstatable."""
    if _decimal(row.get("fee")) is None:
        return _ZERO
    fee = fee_in_quote(
        row.get("fee"),
        row.get("fee_currency"),
        row.get("symbol"),
        price,
        paper=(track == "paper"),
    )
    return fee if fee is not None and fee.is_finite() and fee >= 0 else _ZERO


def _instant(row: Mapping[str, Any]) -> Optional[datetime]:
    for key in ("filled_at", "submitted_at", "created_at"):
        value = row.get(key)
        if isinstance(value, datetime):
            return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        if isinstance(value, str) and value.strip():
            text = value.strip().replace("Z", "+00:00")
            try:
                parsed = datetime.fromisoformat(text)
            except ValueError:
                continue
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    return None


# ══════════════════════════════════════════════════════════════════════════
# THE SUMMARY
# ══════════════════════════════════════════════════════════════════════════


def summarize(rows: Iterable[Mapping[str, Any]]) -> Mapping[str, TrackStats]:
    """``{track: TrackStats}`` for all three tracks, from the strategy's execution rows.

    Only filled rows count: ``status`` COMPLETED, a positive filled size, a price and an
    instant. Rows are ordered by instant (then ``execution_id``) here, so the caller's read
    order cannot change a single figure.
    """
    usable: List[Tuple[datetime, str, Mapping[str, Any]]] = []
    for row in rows:
        if str(row.get("status") or "").upper() != "COMPLETED":
            continue
        quantity = _decimal(row.get("filled_size"))
        price = _decimal(row.get("avg_price"))
        if price is None or price <= 0:
            price = _decimal(row.get("price"))
        at = _instant(row)
        side = str(row.get("side") or "").strip().lower()
        if (
            quantity is None
            or quantity <= 0
            or price is None
            or price <= 0
            or at is None
        ):
            continue
        if side not in ("buy", "sell"):
            continue
        usable.append((at, str(row.get("execution_id") or ""), row))
    usable.sort(key=lambda item: (item[0], item[1]))

    acc: Dict[str, Dict[str, Any]] = {
        track: {
            "fills": 0,
            "closed": 0,
            "wins": 0,
            "profit": _ZERO,
            "loss": _ZERO,
            "first": None,
            "last": None,
        }
        for track in TRACKS
    }
    books: Dict[Tuple[str, str], List[Decimal]] = {}

    for at, _execution_id, row in usable:
        track = classify(row)
        stats = acc[track]
        quantity = _decimal(row.get("filled_size"))
        price = _decimal(row.get("avg_price"))
        if price is None or price <= 0:
            price = _decimal(row.get("price"))
        fee = _fee_in_quote(row, track, price)
        stats["fills"] += 1
        stats["first"] = at if stats["first"] is None else stats["first"]
        stats["last"] = at

        book = books.setdefault(
            (track, str(row.get("symbol") or "").upper()), [_ZERO, _ZERO]
        )
        if str(row.get("side")).strip().lower() == "buy":
            book[0] += quantity
            book[1] += quantity * price + fee
            continue
        if book[0] <= 0:
            continue
        matched = min(quantity, book[0])
        average = book[1] / book[0]
        pnl = (price - average) * matched - fee
        book[1] -= average * matched
        book[0] -= matched
        if book[0] <= 0:
            book[0], book[1] = _ZERO, _ZERO
        stats["closed"] += 1
        if pnl > 0:
            stats["wins"] += 1
            stats["profit"] += pnl
        elif pnl < 0:
            stats["loss"] += -pnl

    return MappingProxyType(
        {
            track: TrackStats(
                fills=values["fills"],
                closed_trades=values["closed"],
                winning_trades=values["wins"],
                gross_profit=values["profit"],
                gross_loss=values["loss"],
                first_at=values["first"],
                last_at=values["last"],
            )
            for track, values in acc.items()
        }
    )


def empty_summary() -> Mapping[str, TrackStats]:
    """The summary of a strategy with no forward record at all."""
    return MappingProxyType({track: _EMPTY for track in TRACKS})


def canonical(summary: Mapping[str, TrackStats]) -> str:
    """The digest payload: every figure as exact text, keys sorted, no whitespace.

    It covers the counts, the gross figures and both ends of each track, so a new fill on
    any track changes the digest - and ``POST .../price`` then recomputes the range against
    the record as it now stands (Requirement 8.8).
    """
    payload = {}
    for track in TRACKS:
        stats = summary.get(track, _EMPTY)
        payload[track] = {
            "fills": stats.fills,
            "closed": stats.closed_trades,
            "wins": stats.winning_trades,
            "profit": (
                str(stats.gross_profit.normalize()) if stats.gross_profit else "0"
            ),
            "loss": str(stats.gross_loss.normalize()) if stats.gross_loss else "0",
            "first": stats.first_at.isoformat() if stats.first_at else None,
            "last": stats.last_at.isoformat() if stats.last_at else None,
        }
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


# ══════════════════════════════════════════════════════════════════════════
# THE ONE READ
# ══════════════════════════════════════════════════════════════════════════


def _exact(value: Any) -> Any:
    """A driver ``float`` as the exact decimal it was parsed from (as MKT-01 does)."""
    return Decimal(repr(value)) if isinstance(value, float) else value


def read_fills(svc: Any, strategy_id: Any, owner_id: Any) -> List[Dict[str, Any]]:
    """The strategy's filled executions, owner-scoped, oldest first, at most :data:`READ_CAP`.

    Scoped on ``strategy_id`` AND ``tenant_id`` = the owner, so no other tenant's orders can
    enter a price (tenant == user on this platform). The ``filled_size > 0`` test is applied
    in :func:`summarize`, not sent to PostgREST: the column is text, and a text comparison
    would drop real fills. A read failure propagates - the caller answers it as a read
    failure, never as an empty record that would quietly price the strategy lower.
    """
    response = (
        svc.table("execution_records")
        .select(EXECUTION_SELECT)
        .eq("strategy_id", str(strategy_id))
        .eq("tenant_id", str(owner_id))
        .eq("status", "COMPLETED")
        .order("created_at")
        .limit(READ_CAP)
        .execute()
    )
    data = getattr(response, "data", None)
    if data is None and isinstance(response, Mapping):
        data = response.get("data")
    return [{key: _exact(value) for key, value in row.items()} for row in (data or [])]
