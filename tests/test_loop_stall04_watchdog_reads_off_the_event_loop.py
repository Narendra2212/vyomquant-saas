"""LOOP-STALL-04 -- the order watchdog's reads no longer block the event loop.

Sentry (2026-11-21 18:45-18:46, VYOMQUANT-API-PRODUCTION-3A / -3E): the event loop was held
for over 2 s at ``order_watchdog._find_stale_orders`` and ``_find_open_orders`` -- synchronous
SQLAlchemy reads run on the loop, so every request on the worker waited for the database.
On PostgreSQL they now run in a worker thread. Because the monitoring and reconciliation
loops share one session, each cycle (and each error reset) holds ``_db_lock``, so the session
is never used from two places at once.
"""
from __future__ import annotations

import asyncio
import threading
from unittest.mock import MagicMock, patch

from backend_app.backend import order_watchdog as ow


def _watchdog():
    w = ow.OrderWatchdog.__new__(ow.OrderWatchdog)
    w.db = MagicMock()
    return w


def test_on_postgres_the_stale_read_runs_off_the_event_loop_thread():
    w = _watchdog()
    seen = {}

    def _find():
        seen["thread"] = threading.get_ident()
        return []

    w._find_stale_orders = _find

    async def go():
        seen["loop_thread"] = threading.get_ident()
        await w._check_stale_orders()

    with patch.object(ow, "_watchdog_session_dialect", lambda _db: "postgresql"):
        asyncio.run(go())
    assert seen["thread"] != seen["loop_thread"]


def test_on_sqlite_the_read_stays_on_the_calling_thread():
    """A SQLite connection is bound to the thread that made it."""
    w = _watchdog()
    seen = {}

    def _find():
        seen["thread"] = threading.get_ident()
        return []

    w._find_open_orders = _find

    async def go():
        seen["loop_thread"] = threading.get_ident()
        await w._reconcile_open_orders()

    with patch.object(ow, "_watchdog_session_dialect", lambda _db: "sqlite"):
        asyncio.run(go())
    assert seen["thread"] == seen["loop_thread"]


def test_the_event_loop_keeps_running_while_a_slow_read_is_in_flight():
    w = _watchdog()
    gate = threading.Event()
    ticks = []
    released = {}

    def _slow_find():
        # True only if the event loop ran the ticker WHILE this read was blocked.
        released["by_loop"] = gate.wait(2)
        return []

    w._find_stale_orders = _slow_find

    async def ticker():
        for _ in range(5):
            ticks.append(1)
            await asyncio.sleep(0.01)
        gate.set()

    async def go():
        await asyncio.gather(w._check_stale_orders(), ticker())

    with patch.object(ow, "_watchdog_session_dialect", lambda _db: "postgresql"):
        asyncio.run(go())
    assert released["by_loop"] is True, "the event loop was blocked for the whole read"
    assert len(ticks) == 5


def test_both_loops_hold_the_same_lock_around_their_database_work():
    import inspect
    src = inspect.getsource(ow.OrderWatchdog)
    assert src.count("async with self._db_lock:") >= 4  # two cycles + two error resets
    w = _watchdog()
    assert w._db_lock is w._db_lock  # created lazily, once per instance
