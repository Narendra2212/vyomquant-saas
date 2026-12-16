"""Migration 092: platform-listed strategies - the catalog, the gate's platform evaluation,
the listing label and the seeding plan. No database (see the ``_postgres`` sibling for that).
"""

from __future__ import annotations

import re
import asyncio
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

import pytest

from scripts import platform_catalog as catalog
from backend_app.backend.marketplace import eligibility_gate as gate
from backend_app.backend.marketplace import evidence_validator as ev
from backend_app.backend.marketplace import listing_projection as projection

ROOT = Path(__file__).resolve().parents[1]
ANCHOR = date(2026, 11, 30)


# ---------------------------------------------------------------------------
# The catalog
# ---------------------------------------------------------------------------


def test_the_catalog_lists_distinct_strategies():
    # Catalog v2 lists only the strategies that passed out-of-sample validation; how many
    # pass is a measured outcome, so this pins distinctness rather than a count.
    assert len(catalog.CATALOG) >= 10
    assert len({e.slug for e in catalog.CATALOG}) == len(catalog.CATALOG)
    assert len({e.name for e in catalog.CATALOG}) == len(catalog.CATALOG)


def test_every_entry_compiles_and_trades_its_own_market():
    from backend_app.routers.strategies import _compile_payload, _market_identity

    for entry in catalog.CATALOG:
        payload = catalog.build_payload(entry)
        compiled = _compile_payload(payload)
        assert len(compiled.plan.action_nodes) == 2, entry.slug
        market = _market_identity(compiled.graph)
        assert market["symbol"] == entry.symbol, entry.slug
        assert market["timeframe"] == entry.timeframe, entry.slug


def test_every_entry_is_publishable_as_declared():
    from backend_app.routers.library import PublishStrategyRequest

    for entry in catalog.CATALOG:
        PublishStrategyRequest(
            strategy_id="00000000-0000-0000-0000-000000000001",
            description=entry.description,
            category=entry.category,
            difficulty=entry.difficulty,
            tags=list(entry.tags),
        )
        # the disclosures table's own CHECK vocabulary (077)
        assert entry.risk_classification in {"conservative", "moderate", "aggressive", "speculative"}
        assert entry.limitations
        assert "backtest results" in entry.description
        assert set(entry.risk) == {"position_size_pct", "stop_loss_pct", "take_profit_pct"}


def test_the_catalog_carries_no_performance_figures():
    fields = set(catalog.PlatformStrategy.__dataclass_fields__)
    assert not fields & {"total_return_pct", "sharpe_ratio", "win_rate", "max_drawdown", "price"}


_TECHNIQUE_WORDS = (
    "ema", "rsi", "macd", "bollinger", "band", "donchian", "channel", "supertrend", "stochastic",
    "adx", "keltner", "cci", "williams", "aroon", "ichimoku", "tenkan", "kijun", "sar", "hull",
    "crossover", "cross", "oversold", "overbought", "moving average",
)


def test_no_published_text_names_the_rules_a_strategy_trades_by():
    names = [e.name for e in catalog.CATALOG]
    assert len(set(names)) == len(names)
    for entry in catalog.CATALOG:
        public = " ".join((entry.name, entry.description, entry.limitations, *entry.tags)).lower()
        leaked = [w for w in _TECHNIQUE_WORDS if re.search(rf"\b{re.escape(w)}\b", public)]
        assert not leaked, (entry.slug, leaked)
        assert entry.technique, entry.slug


# ---------------------------------------------------------------------------
# The backtest plan meets the evidence rules it will be judged by
# ---------------------------------------------------------------------------


def test_the_evidence_windows_satisfy_the_validator():
    windows = catalog.evidence_windows(ANCHOR)
    assert len(windows) == catalog.EVIDENCE_WINDOW_COUNT >= ev.MIN_CONDITIONS
    for start, end in windows:
        assert (end - start).days + 1 >= ev.MIN_WINDOW_DAYS
    for (_, prev_end), (next_start, _) in zip(windows, windows[1:]):
        assert next_start == prev_end + timedelta(days=1)  # back to back, no overlap at all
    assert windows[-1][1] == ANCHOR


def test_every_headline_run_fits_the_backtester_bar_cap():
    from backend_app.backend.backtest_runtime import _BACKTEST_BAR_CAP

    minutes = {"15m": 15, "1h": 60, "4h": 240}
    for entry in catalog.CATALOG:
        start, end = catalog.headline_window(entry, ANCHOR)
        bars = ((end - start).days + 1) * 24 * 60 // minutes[entry.timeframe]
        assert bars <= _BACKTEST_BAR_CAP, entry.slug
        assert end == ANCHOR


def test_the_seeder_plan_changes_nothing_and_names_every_entry():
    out = subprocess.run(
        [sys.executable, "scripts/seed_platform_catalog.py", "--plan"],
        cwd=ROOT, capture_output=True, text=True, timeout=120,
        env={"PATH": "/usr/bin:/bin", "ENV": "testing", "REDIS_URL": "", "PYTHONPATH": str(ROOT)},
    )
    assert out.returncode == 0, out.stderr[-2000:]
    for entry in catalog.CATALOG:
        assert entry.slug in out.stdout


# ---------------------------------------------------------------------------
# The gate: the platform evaluation is granted by platform_accounts, never by the flag
# ---------------------------------------------------------------------------


class _Resp:
    def __init__(self, data):
        self.data = data


class _Query:
    def __init__(self, rows):
        self._rows = rows

    def select(self, *_a, **_k):
        return self

    def eq(self, *_a, **_k):
        return self

    def limit(self, *_a, **_k):
        return self

    def execute(self):
        return _Resp(self._rows)


class _Db:
    def __init__(self, platform_ids):
        self.platform_ids = platform_ids
        self.tables = []

    def table(self, name):
        self.tables.append(name)
        assert name == "platform_accounts", name
        return _Query([{"user_id": i} for i in self.platform_ids])


@pytest.fixture
def stubbed_gate(monkeypatch):
    live_reads = []
    monkeypatch.setattr(gate, "_read_strategy", lambda db, sid, cid: {"id": sid, "user_id": cid})
    monkeypatch.setattr(gate, "_read_versions", lambda db, sid: [])
    monkeypatch.setattr(gate, "_read_backtests", lambda db, ids, cid: [])
    monkeypatch.setattr(gate, "_read_open_state", lambda db, sid: ([], False))

    def _live(db, sid, cid):
        live_reads.append(cid)
        return []

    monkeypatch.setattr(gate, "_read_live_executions", _live)

    async def _audit(*_a, **_k):
        return None

    monkeypatch.setattr(gate, "_write_audit", _audit)
    return live_reads


def _codes(verdict):
    return {o.code for o in verdict.outcomes}


def test_a_platform_account_is_evaluated_without_live_history(stubbed_gate):
    db = _Db(["platform-user"])
    verdict = asyncio.run(
        gate.evaluate({"id": "platform-user"}, "s1", [], db, platform_listing=True)
    )
    assert gate.MP_LIVE_HISTORY not in _codes(verdict)
    assert verdict.evaluator_version == gate.PLATFORM_EVALUATOR_VERSION
    assert stubbed_gate == []  # the live-fill read was not even made
    # every other criterion still ran
    assert {gate.MP_OWNERSHIP, gate.MP_TENANT, gate.MP_VERSION_EXISTS, gate.MP_VERSION_VALID,
            gate.MP_EXECUTION_OK, gate.MP_METRICS_COMPLETE, gate.MP_SUBMISSION_OPEN} <= _codes(verdict)


def test_a_creator_asking_for_the_platform_evaluation_gets_the_full_gate(stubbed_gate):
    db = _Db([])  # the caller is not a platform account
    verdict = asyncio.run(gate.evaluate({"id": "creator"}, "s1", [], db, platform_listing=True))
    assert gate.MP_LIVE_HISTORY in _codes(verdict)
    assert verdict.evaluator_version == gate.EVALUATOR_VERSION
    assert stubbed_gate == ["creator"]


def test_without_the_flag_nothing_changes_even_for_a_platform_account(stubbed_gate):
    db = _Db(["platform-user"])
    verdict = asyncio.run(gate.evaluate({"id": "platform-user"}, "s1", [], db))
    assert gate.MP_LIVE_HISTORY in _codes(verdict)
    assert verdict.evaluator_version == gate.EVALUATOR_VERSION
    assert db.tables == []  # platform_accounts is not consulted at all


def test_the_submission_route_asks_for_the_platform_evaluation():
    source = (ROOT / "backend_app/routers/library.py").read_text()
    assert "caller, strategy_id, backtest_ids, svc, platform_listing=True" in source


# ---------------------------------------------------------------------------
# The label
# ---------------------------------------------------------------------------


def _row(**over):
    row = {
        "id": "11111111-1111-1111-1111-111111111111",
        "name": "x",
        "price_minor": 49900,
        "currency": "INR",
        "author_id": "a",
    }
    row.update(over)
    return row


def test_the_projection_labels_platform_listings():
    assert "listing_source" in projection.PUBLIC_LISTING_FIELDS
    assert "listing_source" in projection.LISTING_SELECT.split(",")
    assert projection.project_listing(_row(listing_source="platform"), None, "VyomQuant")["listing_source"] == "platform"
    assert projection.project_listing(_row(listing_source="creator"), None, "Someone")["listing_source"] == "creator"
    # a row that predates the column is a creator's
    assert projection.project_listing(_row(), None, "Someone")["listing_source"] == "creator"


def test_the_publish_route_decides_the_source_from_platform_accounts():
    source = (ROOT / "backend_app/routers/library.py").read_text()
    assert 'listing_source = "platform" if _is_platform_account(svc, user_id) else "creator"' in source
    assert '"listing_source": listing_source,' in source


class _OneOf:
    def __init__(self, vals):
        self.vals = set(vals)

    def __eq__(self, other):
        return other in self.vals


class _SeedQuery:
    def __init__(self, rows):
        self._rows = rows
        self._filters = []
        self._desc = False
        self._limit = None

    def select(self, *_a, **_k):
        return self

    def eq(self, col, val):
        self._filters.append((col, val))
        return self

    def order(self, _col, desc=False):
        self._desc = desc
        return self

    def in_(self, col, vals):
        self._filters.append((col, _OneOf(vals)))
        return self

    def limit(self, n):
        self._limit = n
        return self

    def execute(self):
        rows = [r for r in self._rows if all(v == r.get(c) for c, v in self._filters)]
        rows.sort(key=lambda r: r.get("submitted_at", ""), reverse=self._desc)
        kept = rows[: self._limit]

        class _R:
            data = kept

        return _R()


class _SeedSvc:
    def __init__(self, tables):
        self.tables = tables

    def table(self, name):
        return _SeedQuery(self.tables.get(name, []))


class _NoApi:
    def call(self, *a, **k):  # pragma: no cover - a resumed run must not get here
        raise AssertionError(f"resumed run must not call the API: {a}")


def _seeder(tables):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
    import seed_platform_catalog as seed

    return seed.Seeder(_NoApi(), _SeedSvc(tables), "platform-user", date(2026, 11, 30))


def test_a_resumed_run_finds_the_submitted_listing_even_though_it_is_inactive():
    """A submitted listing is inactive until published; the resume goes through the submission."""
    entry = catalog.CATALOG[0]
    tables = {
        "marketplace_submissions": [
            {"id": "sub-1", "listing_id": "lst-1", "source_strategy_id": "strat-1",
             "submission_state": "APPROVED", "submitted_at": "2026-12-16T20:35:29Z"},
        ],
        "library_strategies": [
            {"id": "lst-1", "source_strategy_id": "strat-1", "is_active": False},
        ],
    }
    s = _seeder(tables)
    assert s.listing(entry, "strat-1") == "lst-1"
    assert s.submission(entry, "strat-1", "lst-1", [])["id"] == "sub-1"


def test_a_rejected_submission_is_not_resumed():
    tables = {
        "marketplace_submissions": [
            {"id": "sub-1", "listing_id": "lst-1", "source_strategy_id": "strat-1",
             "submission_state": "REJECTED", "submitted_at": "2026-12-16T20:35:29Z"},
        ],
    }
    assert _seeder(tables)._open_submission("strat-1") is None


def test_retiring_unpublishes_only_published_listings_that_left_the_catalog(monkeypatch):
    from backend_app.backend.marketplace import submission_service as subs

    calls = []

    async def fake_action(admin, submission_id, action, reason=None, *, supabase):
        calls.append((submission_id, action, reason))
        return {}

    monkeypatch.setattr(subs, "apply_admin_action", fake_action)
    kept = catalog.CATALOG[0].name
    tables = {
        "library_strategies": [
            {"id": "keep", "name": kept, "listing_source": "platform", "author_id": "platform-user"},
            {"id": "old", "name": "Old strategy", "listing_source": "platform", "author_id": "platform-user"},
            {"id": "draft", "name": "Never published", "listing_source": "platform", "author_id": "platform-user"},
            {"id": "other", "name": "A creator's", "listing_source": "creator", "author_id": "someone"},
        ],
        "marketplace_submissions": [
            {"id": "s-keep", "listing_id": "keep", "submission_state": "PUBLISHED"},
            {"id": "s-old", "listing_id": "old", "submission_state": "PUBLISHED"},
            {"id": "s-draft", "listing_id": "draft", "submission_state": "APPROVED"},
            {"id": "s-other", "listing_id": "other", "submission_state": "PUBLISHED"},
        ],
    }
    retired = asyncio.run(_seeder(tables).retire_stale([kept]))
    assert retired == ["old"]
    assert [(c[0], c[1]) for c in calls] == [("s-old", subs.SubmissionAction.UNPUBLISH)]
    assert calls[0][2]
