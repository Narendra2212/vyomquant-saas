# core/schemas.py

from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Optional, Union
from pydantic import BaseModel, Field


class SubscriptionTier(str, Enum):
    """Plan identifiers accepted on the wire.

    Mirrors ``core.subscription_engine.Plan`` plus every legacy provider alias, because
    ``CheckoutRequest.tier`` validates against this enum: a value missing here is a 422 before the
    request reaches the billing router. ``SCALE`` is present so the custom tier can be NAMED by a
    client (to be told it is sales-led) rather than rejected as an unknown plan.
    """

    # Canonical SaaS Plans (SubscriptionEngine single source of truth)
    FREE = "free"
    STARTER = "starter"        # displayed as "Trader"
    PRO = "pro"                # displayed as "Pro Quant"
    ENTERPRISE = "enterprise"  # displayed as "Business" — the historic ₹2,499 tier
    SCALE = "scale"            # displayed as "Enterprise" — custom, quoted not listed

    # Legacy Payment Provider Aliases (Backward Compatibility)
    PRO_999 = "pro_999"
    ELITE_1999 = "elite_1999"
    STARTER_499 = "starter_499"
    BASIC = "basic"
    ELITE = "elite"


class BillingInterval(str, Enum):
    """The billing cycle a checkout is for.

    ``month`` is the default so every existing client — which sends no ``interval`` at all —
    keeps producing exactly the monthly subscription it produced before.
    """

    MONTH = "month"
    YEAR = "year"


from pydantic import BaseModel, Field, field_validator


class CheckoutRequest(BaseModel):
    """What a client asks for when it wants to buy or trial a plan.

    ``start_trial`` (BILL-TRIAL-01) selects the RECURRING path: a Razorpay Subscription whose
    authentication transaction collects the gateway's minimum charge, whose billing cycle starts
    ten days later, and whose mandate then debits the full published price every period.
    ``False`` keeps the historic one-time ORDER path, which buys exactly one period and recurs
    never.

    IT DEFAULTS TO ``False``, WHICH IS NOT THE PRODUCT DEFAULT, AND THAT IS DELIBERATE.
    Two independent reasons:

    * **Every existing client sends no such field.** A default of ``True`` would silently
      convert each of them — the marketplace flow, any integration, the test suite — from
      buying one period to registering a standing debit instruction against the customer's
      card. An autopay mandate must be something the caller asked for in words, never
      something it inherited from a schema default it has never read.
    * **A trial is only available once per account.** The server, not the client, knows
      whether this account has already used it (``profiles.trial_consumed`` plus the
      ``uq_billing_subscriptions_one_trial_per_user`` index). A request asking for a trial that
      is not available is answered with the ordinary one-time checkout rather than refused, so
      this field is a REQUEST, not an instruction — see ``create_checkout_session``.

    The UI sends ``start_trial: true`` explicitly on the trial CTA and omits it everywhere
    else, so the wire makes the distinction visible.
    """

    tier: SubscriptionTier
    currency: str = "INR"
    is_addon: bool = False  # Set to true if buying the one-time ML strategy addon
    interval: BillingInterval = BillingInterval.MONTH
    start_trial: bool = False

    @field_validator("currency")
    @classmethod
    def validate_currency_code(cls, v: str) -> str:
        if not v or not isinstance(v, str):
            raise ValueError("Currency must be a valid 3-letter code")
        code = v.strip().upper()
        if len(code) != 3 or not code.isalpha():
            raise ValueError(f"Invalid currency code format: {v}")
        return code


class RazorpaySubscriptionVerificationRequest(BaseModel):
    """The three values Razorpay hands back after a SUBSCRIPTION authentication.

    BILL-TRIAL-01. A separate model from :class:`RazorpayVerificationRequest` because Razorpay
    signs a DIFFERENT STRING for a subscription than for an order:

        order        HMAC-SHA256 over  "<order_id>|<payment_id>"
        subscription HMAC-SHA256 over  "<payment_id>|<subscription_id>"

    Different fields, and the identifiers appear in the opposite order. One model with optional
    fields would make the concatenation depend on which of them happened to be populated, on a
    path whose whole job is to decide whether a callback is genuine — so the two shapes are kept
    apart and each handler builds exactly one string.

    Field names are Razorpay's own, so the browser forwards its callback without renaming
    anything. A missing or blank member is a 422 from this model rather than a signature
    computed over the string ``"None"``, which would fail comparison and be reported as a
    possible forgery when it is in fact a client bug.
    """

    razorpay_subscription_id: str = Field(..., min_length=1, max_length=64)
    razorpay_payment_id: str = Field(..., min_length=1, max_length=64)
    razorpay_signature: str = Field(..., min_length=1, max_length=256)

    @field_validator("razorpay_subscription_id", "razorpay_payment_id", "razorpay_signature")
    @classmethod
    def reject_blank(cls, v: str) -> str:
        text = (v or "").strip()
        if not text:
            raise ValueError("Razorpay subscription callback fields must not be blank")
        return text


class RazorpayVerificationRequest(BaseModel):
    """The three values Razorpay Standard Checkout hands to its success handler.

    The field names are Razorpay's own, so the browser forwards the checkout response
    without renaming anything — one fewer place a field can be dropped in transit.

    A missing or blank member is a 422 from this model rather than a signature computed over
    the string ``"None"``, which would fail comparison and be reported as a mismatch. The
    distinction matters: a mismatch is a possible forgery worth logging as such, a missing
    field is a client bug.
    """

    razorpay_order_id: str = Field(..., min_length=1, max_length=64)
    razorpay_payment_id: str = Field(..., min_length=1, max_length=64)
    razorpay_signature: str = Field(..., min_length=1, max_length=256)

    @field_validator("razorpay_order_id", "razorpay_payment_id", "razorpay_signature")
    @classmethod
    def reject_blank(cls, v: str) -> str:
        text = (v or "").strip()
        if not text:
            raise ValueError("must not be blank")
        return text


class UserLimits(BaseModel):
    tier: SubscriptionTier
    deployed_bots_count: int
    ml_strategies_built: int
    allowed_deployments: int
    allowed_ml_builds: int


class APIErrorResponse(BaseModel):
    """
    Standardized, uniform API error response schema for all endpoints.
    Strict superset of rich error formats across all routers.
    """
    error: str = Field(..., description="Short upper_snake_case error code (e.g. 'NOT_FOUND', 'INVALID_QUANTITY')")
    message: str = Field(..., description="Human-readable error message")
    detail: Any = Field(..., description="Backward-compatible detail field matching message or details payload")
    status_code: int = Field(..., description="HTTP status code (e.g. 400, 401, 403, 404, 429, 500)")
    timestamp: str = Field(..., description="ISO-8601 UTC timestamp")
    path: Optional[str] = Field(None, description="Request path")
    details: Optional[Any] = Field(None, description="Additional context or validation details")
    solution: Optional[str] = Field(None, description="Actionable advice for error resolution")


def _sanitize_validation_errors(errors: list) -> list:
    """
    Strip non-JSON-serializable objects from Pydantic error dicts.
    Pydantic v2 includes the raw exception object in ctx['error'], which
    cannot be serialized by JSONResponse.  Convert it to its string repr.
    """
    sanitized = []
    for err in errors:
        if not isinstance(err, dict):
            sanitized.append(str(err))
            continue
        clean = {}
        for k, v in err.items():
            if k == "ctx" and isinstance(v, dict):
                clean[k] = {
                    ck: str(cv) if isinstance(cv, Exception) else cv
                    for ck, cv in v.items()
                }
            elif isinstance(v, Exception):
                clean[k] = str(v)
            else:
                clean[k] = v
        sanitized.append(clean)
    return sanitized


def create_api_error_response(
    status_code: int,
    detail_or_msg: Any,
    path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Constructs a uniform error response dict matching APIErrorResponse schema.
    """
    now_iso = datetime.now(timezone.utc).isoformat()
    
    error_code = f"HTTP_{status_code}_ERROR"
    message = "An error occurred."
    details = None
    solution = None
    detail_field = detail_or_msg  # Separate variable for the detail field

    if isinstance(detail_or_msg, dict):
        error_code = detail_or_msg.get("error") or detail_or_msg.get("error_code") or f"HTTP_{status_code}_ERROR"
        message = detail_or_msg.get("message") or detail_or_msg.get("detail") or "An error occurred."
        solution = detail_or_msg.get("solution")
        reserved_keys = {"error", "error_code", "message", "detail", "solution", "status_code", "timestamp", "path"}
        extra = {k: v for k, v in detail_or_msg.items() if k not in reserved_keys}
        if extra:
            details = extra
        elif "details" in detail_or_msg:
            details = detail_or_msg["details"]
    elif isinstance(detail_or_msg, list):
        error_code = "VALIDATION_ERROR"
        message = "Input validation failed."
        sanitized = _sanitize_validation_errors(detail_or_msg)
        details = sanitized
        detail_field = sanitized  # Use sanitized version for detail field
    elif isinstance(detail_or_msg, str):
        message = detail_or_msg
        if status_code == 400:
            error_code = "BAD_REQUEST"
        elif status_code == 401:
            error_code = "UNAUTHORIZED"
        elif status_code == 403:
            error_code = "FORBIDDEN"
        elif status_code == 404:
            error_code = "NOT_FOUND"
        elif status_code == 422:
            error_code = "UNPROCESSABLE_ENTITY"
        elif status_code == 429:
            error_code = "RATE_LIMIT_EXCEEDED"
        elif status_code == 500:
            error_code = "INTERNAL_SERVER_ERROR"
        elif status_code == 503:
            error_code = "SERVICE_UNAVAILABLE"
    else:
        message = str(detail_or_msg)

    if not isinstance(message, str):
        message = str(message)

    return {
        "error": str(error_code),
        "message": message,
        "detail": detail_field,
        "status_code": status_code,
        "timestamp": now_iso,
        "path": path,
        "details": details,
        "solution": solution,
    }
