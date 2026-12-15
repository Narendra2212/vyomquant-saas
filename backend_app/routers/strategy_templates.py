"""routers/strategy_templates.py - F1: starter strategy templates.

Read-only. ``GET /api/strategy-templates`` lists the catalog and
``GET /api/strategy-templates/{template_id}/graph`` returns a ready-to-save body for
``POST /api/strategies``. Nothing here writes, so the strategy a user makes from a
template goes through exactly the same compiler, quota, rate limit and version history
as one drawn by hand: this router only supplies the graph.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from backend_app.backend.strategy_templates import (
    TemplateError,
    build_strategy_payload,
    list_templates,
)
from backend_app.core.dependencies import get_current_user
from backend_app.core.rate_limit import limiter

logger = logging.getLogger(__name__)

router = APIRouter()


@router.get("")
@router.get("/")
@limiter.limit("60/minute")
async def list_strategy_templates(
    request: Request, user: dict = Depends(get_current_user)
) -> Dict[str, Any]:
    """The starter templates: what each one does, its default market and its risk."""
    return {"templates": list_templates()}


@router.get("/{template_id}/graph")
@limiter.limit("60/minute")
async def strategy_template_graph(
    request: Request,
    template_id: str,
    symbol: Optional[str] = Query(default=None, max_length=32),
    timeframe: Optional[str] = Query(default=None, max_length=8),
    name: Optional[str] = Query(default=None, max_length=120),
    user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    """A ``POST /api/strategies`` body built from one template, with fresh node ids.

    404 for an unknown template, 422 for a symbol or timeframe it cannot be built for.
    """
    try:
        return build_strategy_payload(template_id, symbol=symbol, timeframe=timeframe, name=name)
    except TemplateError as exc:
        status = 404 if exc.code == "TEMPLATE_NOT_FOUND" else 422
        raise HTTPException(status_code=status, detail={"error": exc.code, "message": str(exc)})
