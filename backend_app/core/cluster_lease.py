"""DB-LOAD-01: run a cluster-wide sweep in ONE process per interval, not in every process.

Every backend process (several ECS tasks x gunicorn workers) starts every background loop
in ``main.py``'s lifespan. A sweep whose job is cluster-wide -- "which paper limit orders
need checking?", "which running deployments does nobody own?" -- was therefore run about
twelve times per interval, and each run is a database read. Measured on production
2026-11-24 (Supabase edge logs, 14:30-15:30 UTC): the 30-second paper limit-order sweep
reached the database every 2.5 s and the 60-second orphan sweep every 5 s. On the Free
plan's 0.5 GB instance that steady load is part of what froze the database at 15:30 UTC.

:func:`acquire_cycle` takes a Redis lease for one interval with ``SET key value NX EX``,
which is atomic: of all the processes that wake for the same cycle, exactly one gets it.

FAIL-OPEN, deliberately. If Redis is missing or errors, every process is told to run the
cycle, which is exactly the behaviour before this module existed. Losing Redis must never
mean the sweep stops: an unfilled limit order or an orphaned live bot is worse than the
extra reads this module exists to save. Every sweep it guards was already safe to run
concurrently, so a duplicate run is cost, not harm.
"""
from __future__ import annotations

import logging
import os
import socket
from typing import Optional

logger = logging.getLogger(__name__)

#: Redis key prefix, so leases are easy to find and cannot collide with cache keys.
KEY_PREFIX = "vq:lease:"

#: Identifies the holder in the lease value, for an operator reading Redis.
_HOLDER = f"{socket.gethostname()}:{os.getpid()}"


def lease_key(name: str) -> str:
    return f"{KEY_PREFIX}{name}"


async def _redis_client() -> Optional[object]:
    from backend_app.backend.redis_manager import get_redis_manager

    manager = await get_redis_manager()
    if manager is None:
        return None
    return getattr(manager, "cache", None)


async def acquire_cycle(name: str, ttl_seconds: float) -> bool:
    """Whether THIS process should run cycle ``name`` now.

    ``ttl_seconds`` should be a little under the sweep's interval, so the lease has
    expired by the time any process wakes for the next cycle and a crashed holder never
    blocks more than one cycle. Returns True when the lease was taken, False when another
    process holds it, and True (fail-open) when Redis cannot be asked.
    """
    ttl = max(1, int(ttl_seconds))
    try:
        client = await _redis_client()
        if client is None:
            return True
        taken = await client.set(lease_key(name), _HOLDER, nx=True, ex=ttl)
        return bool(taken)
    except Exception as exc:  # noqa: BLE001 - see FAIL-OPEN above
        logger.debug("cluster lease %s unavailable (%s); running the cycle here.", name, exc)
        return True
