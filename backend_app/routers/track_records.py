"""F3: verified track records for marketplace listings, and the leaderboard.

Read-only. Every figure is computed by ``backend/track_records.py`` from the fills the
platform's own bots recorded; nothing here accepts a performance number from a caller.
Only approved (or featured) active listings have a public record.
"""

from __future__ import annotations

import inspect
import logging
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from backend_app.backend import track_records as TR
from backend_app.core.dependencies import get_current_user, get_service_supabase_async
from backend_app.core.rate_limit import limiter

logger = logging.getLogger(__name__)

router = APIRouter()


async def _service_client():
    res = get_service_supabase_async()
    return await res if inspect.isawaitable(res) else res


@router.get("/leaderboard")
@limiter.limit("30/minute")
async def get_leaderboard(
    request: Request,
    environment: str = Query("paper", pattern="^(paper|testnet|live)$"),
    limit: int = Query(50, ge=1, le=100),
    user: dict = Depends(get_current_user),
):
    """Ranked marketplace listings in one environment, best realised return first."""
    try:
        rows = await TR.leaderboard(await _service_client(), environment, limit=limit)
    except Exception as exc:  # noqa: BLE001
        logger.error("[F3] leaderboard unreadable: %s", exc)
        raise HTTPException(503, {"error": "LEADERBOARD_UNAVAILABLE",
                                  "message": "The leaderboard could not be built right now."})
    return {
        "environment": environment,
        "items": rows,
        "min_closed_trades": TR.MIN_CLOSED_TRADES,
        "min_days_running": TR.MIN_DAYS_RUNNING,
    }


@router.get("/library/{library_id}")
@limiter.limit("60/minute")
async def get_listing_track_record(
    request: Request,
    library_id: UUID,
    user: dict = Depends(get_current_user),
):
    """One listing's record in every environment it has run in."""
    try:
        body = await TR.listing_record(await _service_client(), str(library_id))
    except Exception as exc:  # noqa: BLE001
        logger.error("[F3] track record for %s unreadable: %s", library_id, exc)
        raise HTTPException(503, {"error": "TRACK_RECORD_UNAVAILABLE",
                                  "message": "This strategy's track record could not be read right now."})
    if body is None:
        raise HTTPException(404, {"error": "LISTING_NOT_FOUND", "message": "No such published strategy."})
    return {**body, "min_closed_trades": TR.MIN_CLOSED_TRADES, "min_days_running": TR.MIN_DAYS_RUNNING}
