"""F3: verified track records for marketplace strategies, and the leaderboard built on them.

WHAT "VERIFIED" MEANS HERE
    A record is computed by the platform from the fills its own bots recorded in
    ``signals`` (``filled > 0``), never from anything the author typed. The author cannot
    edit a fill, and cannot choose which runs count: EVERY deployment the author ran of the
    listing's source strategy is included, per environment, so a losing run cannot be
    quietly left out while a winning one is shown.

ENVIRONMENTS ARE NEVER MIXED
    ``paper``   simulated fills from the paper engine.
    ``testnet`` live bots whose stored exchange key is a sandbox key.
    ``live``    live bots whose stored exchange key is a real-money key.
    A live deployment whose key environment cannot be established is reported under
    ``unconfirmed`` and never ranked.

THE FIGURES
    Realised P&L only, at average cost per (deployment, symbol); an open position is shown
    as its cost but contributes no P&L, because the record would otherwise depend on a
    price the platform chose at read time.

    ``capital_usd``  the peak cost basis the strategy held at once (summed across its
                     deployments): the money it actually put at risk.
    ``return_pct``   realised P&L / ``capital_usd``.
    ``max_drawdown_pct``  the largest fall of ``capital_usd + cumulative realised P&L``
                     from its running peak, as a percent of that peak.
    ``months_running``  first fill to the last fill (or now, while a deployment runs).

RANKING
    Only records with at least :data:`MIN_CLOSED_TRADES` closed trades and
    :data:`MIN_DAYS_RUNNING` days are ranked, so a lucky first trade cannot top the board.
"""

from __future__ import annotations

import inspect
import logging
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, Iterable, List, Optional, Tuple

logger = logging.getLogger(__name__)

ENVIRONMENTS = ("paper", "testnet", "live")
RUNNING_STATUSES = ("running", "active", "starting", "deployed")
MIN_CLOSED_TRADES = 10
MIN_DAYS_RUNNING = 30
CACHE_TTL_SECONDS = 600
MAX_CURVE_POINTS = 120


def _dec(value: Any) -> Optional[Decimal]:
    try:
        number = Decimal(str(value))
    except Exception:  # noqa: BLE001 - an unreadable number is absent
        return None
    return number if number.is_finite() else None


def _ts(value: Any) -> Optional[datetime]:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


@dataclass
class TrackRecord:
    fills: int = 0
    closed_trades: int = 0
    winning_trades: int = 0
    realized_pnl_usd: float = 0.0
    capital_usd: float = 0.0
    open_cost_usd: float = 0.0
    max_drawdown_pct: float = 0.0
    first_fill_at: Optional[str] = None
    last_fill_at: Optional[str] = None
    running: bool = False
    deployments: int = 0
    curve: List[Tuple[str, float]] = field(default_factory=list)  # (date, cumulative P&L)
    now: Optional[datetime] = None

    @property
    def return_pct(self) -> Optional[float]:
        if self.capital_usd <= 0:
            return None
        return round(self.realized_pnl_usd / self.capital_usd * 100, 2)

    @property
    def win_rate_pct(self) -> Optional[float]:
        if not self.closed_trades:
            return None
        return round(self.winning_trades / self.closed_trades * 100, 1)

    @property
    def days_running(self) -> float:
        start = _ts(self.first_fill_at)
        if start is None:
            return 0.0
        end = (self.now or datetime.now(timezone.utc)) if self.running else (_ts(self.last_fill_at) or start)
        return max(0.0, (end - start).total_seconds() / 86400)

    @property
    def months_running(self) -> float:
        return round(self.days_running / 30.44, 1)

    @property
    def ranked(self) -> bool:
        return self.closed_trades >= MIN_CLOSED_TRADES and self.days_running >= MIN_DAYS_RUNNING

    def as_dict(self) -> Dict[str, Any]:
        return {
            "fills": self.fills,
            "closed_trades": self.closed_trades,
            "win_rate_pct": self.win_rate_pct,
            "realized_pnl_usd": round(self.realized_pnl_usd, 2),
            "capital_usd": round(self.capital_usd, 2),
            "return_pct": self.return_pct,
            "max_drawdown_pct": round(self.max_drawdown_pct, 2),
            "open_cost_usd": round(self.open_cost_usd, 2),
            "first_fill_at": self.first_fill_at,
            "last_fill_at": self.last_fill_at,
            "months_running": self.months_running,
            "running": self.running,
            "deployments": self.deployments,
            "ranked": self.ranked,
            "curve": [{"date": d, "pnl_usd": round(p, 2)} for d, p in self.curve],
        }


def build_record(
    fills: Iterable[Dict[str, Any]],
    *,
    running: bool = False,
    deployments: int = 0,
    now: Optional[datetime] = None,
) -> TrackRecord:
    """Pure: one environment's fills (all of a listing's deployments) -> its record."""
    rows = []
    for row in fills:
        qty, price = _dec(row.get("filled")), _dec(row.get("average_price"))
        side = str(row.get("decision") or "").upper()
        at = _ts(row.get("executed_at"))
        if not qty or qty <= 0 or not price or price <= 0 or side not in ("BUY", "SELL") or at is None:
            continue
        rows.append((at, str(row.get("deployment_id") or ""), str(row.get("symbol") or "").upper(), side, qty, price))
    rows.sort(key=lambda r: r[0])

    rec = TrackRecord(running=running, deployments=deployments, now=now)
    lots: Dict[Tuple[str, str], List[Decimal]] = {}  # key -> [qty, cost]
    held = Decimal("0")
    peak_capital = Decimal("0")
    pnl = Decimal("0")
    peak_equity = Decimal("0")
    worst_dd = Decimal("0")
    daily: Dict[str, Decimal] = {}

    for at, dep, symbol, side, qty, price in rows:
        rec.fills += 1
        lot = lots.setdefault((dep, symbol), [Decimal("0"), Decimal("0")])
        if side == "BUY":
            lot[0] += qty
            lot[1] += qty * price
            held += qty * price
            peak_capital = max(peak_capital, held)
        else:
            if lot[0] <= 0:
                continue  # an exit of nothing this deployment bought
            closed = min(qty, lot[0])
            avg = lot[1] / lot[0]
            realised = (price - avg) * closed
            lot[0] -= closed
            lot[1] -= avg * closed
            held -= avg * closed
            pnl += realised
            rec.closed_trades += 1
            if realised > 0:
                rec.winning_trades += 1
        equity = peak_capital + pnl
        peak_equity = max(peak_equity, equity)
        if peak_equity > 0:
            worst_dd = max(worst_dd, (peak_equity - equity) / peak_equity)
        daily[at.date().isoformat()] = pnl

    if rows:
        rec.first_fill_at = rows[0][0].isoformat()
        rec.last_fill_at = rows[-1][0].isoformat()
    rec.realized_pnl_usd = float(pnl)
    rec.capital_usd = float(peak_capital)
    rec.open_cost_usd = float(sum((lot[1] for lot in lots.values() if lot[0] > 0), Decimal("0")))
    rec.max_drawdown_pct = float(worst_dd * 100)
    points = sorted(daily.items())
    if len(points) > MAX_CURVE_POINTS:
        step = len(points) / MAX_CURVE_POINTS
        points = [points[int(i * step)] for i in range(MAX_CURVE_POINTS - 1)] + [points[-1]]
    rec.curve = [(d, float(v)) for d, v in points]
    return rec


# ---------------------------------------------------------------------------
# I/O
# ---------------------------------------------------------------------------


async def _run(query: Any) -> List[Dict[str, Any]]:
    res = query.execute()
    res = await res if inspect.isawaitable(res) else res
    return list(getattr(res, "data", None) or [])


def classify(deployment: Dict[str, Any], key_sandbox: Dict[str, Optional[bool]]) -> str:
    """``paper`` | ``testnet`` | ``live`` | ``unconfirmed`` for one deployment."""
    env = str(deployment.get("environment") or deployment.get("mode") or "").lower()
    if env == "paper":
        return "paper"
    sandbox = key_sandbox.get(str(deployment.get("exchange_id") or "").lower())
    if sandbox is True:
        return "testnet"
    if sandbox is False:
        return "live"
    return "unconfirmed"


async def _key_environments(sb: Any, user_id: str) -> Dict[str, Optional[bool]]:
    """exchange -> sandbox flag of the author's stored key; ``None`` when keys disagree."""
    rows = await _run(sb.table("exchange_keys").select("exchange_id, sandbox").eq("user_id", user_id))
    out: Dict[str, Optional[bool]] = {}
    for row in rows:
        ex = str(row.get("exchange_id") or "").lower()
        flag = bool(row.get("sandbox"))
        out[ex] = flag if ex not in out or out[ex] == flag else None
    return out


async def records_for_strategy(sb: Any, author_id: str, strategy_id: str, *, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Every environment's record for one author's strategy."""
    deployments = await _run(
        sb.table("strategy_deployments")
        .select("id, environment, mode, exchange_id, status")
        .eq("user_id", author_id)
        .eq("strategy_id", strategy_id)
    )
    out: Dict[str, Any] = {}
    if not deployments:
        return {env: build_record([], now=now).as_dict() for env in ENVIRONMENTS}
    needs_keys = any(str(d.get("environment") or d.get("mode") or "").lower() != "paper" for d in deployments)
    keys = await _key_environments(sb, author_id) if needs_keys else {}
    by_env: Dict[str, List[Dict[str, Any]]] = {}
    for d in deployments:
        by_env.setdefault(classify(d, keys), []).append(d)
    ids = [str(d["id"]) for d in deployments if d.get("id")]
    fills = await _run(
        sb.table("signals")
        .select("deployment_id, symbol, decision, filled, average_price, executed_at")
        .in_("deployment_id", ids)
        .gt("filled", 0)
    )
    fills_by_dep: Dict[str, List[Dict[str, Any]]] = {}
    for f in fills:
        fills_by_dep.setdefault(str(f.get("deployment_id")), []).append(f)
    for env in ENVIRONMENTS + ("unconfirmed",):
        deps = by_env.get(env, [])
        if env == "unconfirmed" and not deps:
            continue
        env_fills = [f for d in deps for f in fills_by_dep.get(str(d.get("id")), [])]
        running = any(str(d.get("status") or "").lower() in RUNNING_STATUSES for d in deps)
        out[env] = build_record(env_fills, running=running, deployments=len(deps), now=now).as_dict()
    return out


_cache: Dict[str, Tuple[float, Any]] = {}


def _cached(key: str) -> Any:
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < CACHE_TTL_SECONDS:
        return hit[1]
    return None


def _store(key: str, value: Any) -> Any:
    _cache[key] = (time.monotonic(), value)
    return value


def clear_cache() -> None:
    _cache.clear()


PUBLIC_MODERATION = ("approved", "featured")


async def listing_record(sb: Any, library_id: str) -> Optional[Dict[str, Any]]:
    cached = _cached(f"listing:{library_id}")
    if cached is not None:
        return cached
    rows = await _run(
        sb.table("library_strategies")
        .select("id, name, author_id, source_strategy_id, symbol, timeframe, category, price")
        .eq("id", library_id)
        .eq("is_active", True)
        .in_("moderation_status", list(PUBLIC_MODERATION))
        .limit(1)
    )
    if not rows:
        return None
    listing = rows[0]
    records: Dict[str, Any] = {}
    if listing.get("author_id") and listing.get("source_strategy_id"):
        records = await records_for_strategy(sb, str(listing["author_id"]), str(listing["source_strategy_id"]))
    else:
        records = {env: build_record([]).as_dict() for env in ENVIRONMENTS}
    return _store(f"listing:{library_id}", {"listing": _public_listing(listing), "records": records})


def _public_listing(row: Dict[str, Any]) -> Dict[str, Any]:
    return {k: row.get(k) for k in ("id", "name", "symbol", "timeframe", "category", "price")}


async def leaderboard(sb: Any, environment: str, *, limit: int = 50) -> List[Dict[str, Any]]:
    """Ranked listings for one environment. Unranked records are left off, not shown last."""
    if environment not in ENVIRONMENTS:
        raise ValueError(environment)
    cached = _cached(f"board:{environment}")
    if cached is None:
        listings = await _run(
            sb.table("library_strategies")
            .select("id, name, author_id, source_strategy_id, symbol, timeframe, category, price")
            .eq("is_active", True)
            .in_("moderation_status", list(PUBLIC_MODERATION))
            .limit(500)
        )
        rows: List[Dict[str, Any]] = []
        for listing in listings:
            if not listing.get("author_id") or not listing.get("source_strategy_id"):
                continue
            try:
                full = await listing_record(sb, str(listing["id"]))
            except Exception as exc:  # noqa: BLE001 - one unreadable listing leaves the board
                logger.warning("[TRACK_RECORDS] %s unreadable: %s", listing.get("id"), exc)
                continue
            rec = (full or {}).get("records", {}).get(environment)
            if not rec or not rec.get("ranked") or rec.get("return_pct") is None:
                continue
            summary = {k: v for k, v in rec.items() if k != "curve"}
            rows.append({"listing": _public_listing(listing), "record": summary})
        rows.sort(key=lambda r: (r["record"]["return_pct"], -r["record"]["max_drawdown_pct"]), reverse=True)
        for i, row in enumerate(rows, start=1):
            row["rank"] = i
        cached = _store(f"board:{environment}", rows)
    return cached[: max(1, min(int(limit), 100))]
