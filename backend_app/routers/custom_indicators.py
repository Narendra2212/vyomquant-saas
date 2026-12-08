"""
routers/custom_indicators.py - CI-01: a user's saved custom indicators.

A custom indicator is a named group of builder blocks (see
``backend/strategy_dag/custom_indicators.py``). The builder saves a selection as one and
inserts a copy of its blocks into a strategy, so nothing outside this router reads these
rows when a strategy is validated, compiled or run.

Endpoints (all under ``/api/custom-indicators``, all owner-only):

    GET    ""        list the caller's custom indicators plus their plan usage
    POST   ""        create one (plan quota: ``custom_indicators``)
    PUT    "/{id}"   rename, re-describe or replace the blocks of one
    DELETE "/{id}"   delete one; strategies that used it keep their own copy

Every query runs with the caller's JWT, so row level security (migration 086) is the
isolation boundary and the explicit ``user_id`` filters are a second line, not the only one.
Every stored definition has passed :func:`normalise_definition`.
"""

from __future__ import annotations

import inspect
import logging
from typing import Any, Dict, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field

from backend_app.backend.strategy_dag.custom_indicators import (
    CustomIndicatorInvalid,
    normalise_definition,
)
from backend_app.core.dependencies import get_current_user, get_request_supabase
from backend_app.core.rate_limit import limiter
from backend_app.core.subscription_dependencies import enforce_quota, get_plan_context
from backend_app.core.subscription_engine import Resource, SubscriptionEngine

logger = logging.getLogger(__name__)

router = APIRouter()

_RESOURCE = Resource.CUSTOM_INDICATORS.value


class CustomIndicatorCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    description: str = Field("", max_length=500)
    definition: Dict[str, Any]


class CustomIndicatorUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=60)
    description: Optional[str] = Field(None, max_length=500)
    definition: Optional[Dict[str, Any]] = None


async def _execute(query: Any) -> Any:
    result = query.execute()
    if inspect.isawaitable(result):
        return await result
    return result


def _rows(response: Any) -> List[Dict[str, Any]]:
    data = getattr(response, "data", None)
    if isinstance(data, list):
        return [row for row in data if isinstance(row, dict)]
    if isinstance(data, dict):
        return [data]
    return []


def _clean_name(name: str) -> str:
    cleaned = " ".join(name.split())
    if not cleaned:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "error": "CUSTOM_INDICATOR_NAME_REQUIRED",
                "message": "Give the indicator a name.",
            },
        )
    return cleaned


def _normalise(definition: Dict[str, Any]) -> Dict[str, Any]:
    try:
        return normalise_definition(definition)
    except CustomIndicatorInvalid as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "error": "CUSTOM_INDICATOR_INVALID",
                "message": str(exc),
                "issues": exc.issues,
            },
        ) from exc


def _is_unique_violation(exc: Exception) -> bool:
    text = str(exc)
    return "23505" in text or "uq_custom_indicators_user_name" in text


def _duplicate_name(name: str) -> HTTPException:
    return HTTPException(
        status.HTTP_409_CONFLICT,
        detail={
            "error": "CUSTOM_INDICATOR_NAME_TAKEN",
            "message": f"You already have a custom indicator called '{name}'.",
        },
    )


def _not_found() -> HTTPException:
    return HTTPException(
        status.HTTP_404_NOT_FOUND,
        detail={
            "error": "CUSTOM_INDICATOR_NOT_FOUND",
            "message": "Custom indicator not found.",
        },
    )


def _storage_error(action: str, exc: Exception) -> HTTPException:
    logger.error("custom indicator %s failed: %s", action, exc)
    return HTTPException(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        detail={
            "error": "CUSTOM_INDICATOR_STORAGE_UNAVAILABLE",
            "message": "Custom indicators could not be saved right now. Please try again.",
        },
    )


async def _usage(user: dict, supabase: Any, used: int) -> Dict[str, Any]:
    try:
        context = await get_plan_context(user["id"], supabase)
        limit = SubscriptionEngine.get_effective_quotas(
            context.plan, context.overrides
        ).get(_RESOURCE, 0)
        unlimited = SubscriptionEngine.is_unlimited(limit)
        return {
            "used": used,
            "limit": None if unlimited else limit,
            "unlimited": unlimited,
            "plan": context.plan,
        }
    except Exception as exc:  # usage is informative here; the write paths enforce it
        logger.warning("custom indicator plan usage unavailable: %s", exc)
        return {"used": used, "limit": None, "unlimited": False, "plan": None}


@router.get("")
@limiter.limit("60/minute")
async def list_custom_indicators(
    request: Request,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    try:
        response = await _execute(
            supabase.table("custom_indicators")
            .select(
                "id,name,description,definition,node_count,version,created_at,updated_at"
            )
            .eq("user_id", user["id"])
            .order("updated_at", desc=True)
        )
    except Exception as exc:
        raise _storage_error("list", exc) from exc
    items = _rows(response)
    return {"items": items, "usage": await _usage(user, supabase, len(items))}


@router.post("", status_code=status.HTTP_201_CREATED)
@limiter.limit("20/minute")
async def create_custom_indicator(
    request: Request,
    body: CustomIndicatorCreate,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    name = _clean_name(body.name)
    definition = _normalise(body.definition)
    # After validation, so a malformed request is refused without touching the quota read.
    await enforce_quota(_RESOURCE, user, supabase)
    try:
        response = await _execute(
            supabase.table("custom_indicators").insert(
                {
                    "user_id": user["id"],
                    "name": name,
                    "description": body.description.strip(),
                    "definition": definition,
                    "node_count": len(definition["nodes"]),
                }
            )
        )
    except Exception as exc:
        if _is_unique_violation(exc):
            raise _duplicate_name(name) from exc
        raise _storage_error("create", exc) from exc
    rows = _rows(response)
    if not rows:
        raise _storage_error("create", RuntimeError("insert returned no row"))
    return rows[0]


@router.put("/{indicator_id}")
@limiter.limit("30/minute")
async def update_custom_indicator(
    request: Request,
    indicator_id: UUID,
    body: CustomIndicatorUpdate,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    if body.name is None and body.description is None and body.definition is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "error": "CUSTOM_INDICATOR_NOTHING_TO_UPDATE",
                "message": "Nothing to change.",
            },
        )
    name = _clean_name(body.name) if body.name is not None else None
    definition = _normalise(body.definition) if body.definition is not None else None
    # Read the row first and write every column back, so the update payload is one literal
    # dict whose columns a static reader can check against the migration.
    try:
        current_rows = _rows(
            await _execute(
                supabase.table("custom_indicators")
                .select("id,name,description,definition,node_count")
                .eq("id", str(indicator_id))
                .eq("user_id", user["id"])
                .limit(1)
            )
        )
    except Exception as exc:
        raise _storage_error("update", exc) from exc
    if not current_rows:
        raise _not_found()
    current = current_rows[0]
    new_name = name if name is not None else current["name"]
    new_definition = definition if definition is not None else current["definition"]
    try:
        response = await _execute(
            supabase.table("custom_indicators")
            .update(
                {
                    "name": new_name,
                    "description": (
                        body.description.strip()
                        if body.description is not None
                        else current["description"]
                    ),
                    "definition": new_definition,
                    "node_count": len(new_definition["nodes"]),
                }
            )
            .eq("id", str(indicator_id))
            .eq("user_id", user["id"])
        )
    except Exception as exc:
        if _is_unique_violation(exc):
            raise _duplicate_name(new_name) from exc
        raise _storage_error("update", exc) from exc
    rows = _rows(response)
    if not rows:
        raise _not_found()
    return rows[0]


@router.delete("/{indicator_id}")
@limiter.limit("30/minute")
async def delete_custom_indicator(
    request: Request,
    indicator_id: UUID,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    try:
        response = await _execute(
            supabase.table("custom_indicators")
            .delete()
            .eq("id", str(indicator_id))
            .eq("user_id", user["id"])
        )
    except Exception as exc:
        raise _storage_error("delete", exc) from exc
    if not _rows(response):
        raise _not_found()
    return {"deleted": True, "id": str(indicator_id)}
