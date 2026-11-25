"""
routers/billing.py — Subscription management and the Razorpay webhook.

Razorpay is the ONLY payment gateway. Stripe was removed in full -- its webhook route,
its customer-portal route, its credential branch, its cancel path and its lifecycle
layer are all gone, not disabled. Notes below that described Stripe-only behaviour have
been dropped with the code they described; the ones that remain are history that
explains why the surviving code is shaped the way it is.

SPRINT 2 SECURITY FIXES:
  F-09: DEV_MODE checkout no longer grants paid tiers. Returns mock URL only.
  F-20: _apply_billing_entitlement writes ONLY to Supabase profiles table.
        SQLite SubscriptionModel / InvoiceModel storage is retired.
        Supabase is the single source of truth for billing state.

PREVIOUS FIXES:
  N2:     Razorpay webhook reads raw body FIRST (for signature verification),
          then parses as JSON — body stream cannot be read twice.
  N10:    Payment SDKs initialised lazily inside functions, not at import time.
  N4:     Cache invalidated immediately after successful payment.
"""

import asyncio
import hashlib
import hmac
import json
import logging
import os
import traceback
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, Optional, List
from uuid import UUID
import ipaddress

import inspect
from fastapi import (APIRouter, BackgroundTasks, Depends, Header,
                     HTTPException, Request, Query)
from backend_app.core.rate_limit import limiter
# F-20: Session retained ONLY for PaymentMethodModel display endpoints.
# Subscription tiers and invoice state are stored exclusively in Supabase.
from sqlalchemy.orm import Session

# TENANT-01: get_payment_methods / delete_payment_method use this, not core.database's
# get_db. get_db connects as the table owner (every DSN in this repo does), which is
# exempt from row security regardless of FORCE -- see
# backend_app/migrations/047_tenant01_restricted_payment_methods_role.sql for why a
# second, genuinely restricted connection was needed instead of a flag on this one.
from backend_app.core.restricted_db import get_payment_methods_db

# MARKETPLACE SETTLEMENT (task 19.2). ``settlement_service`` is the one Settlement_Record writer
# and the only path that may set ``library_subscriptions.status='active'``; ``money`` owns the
# 90/10 split and refuses an inexact amount. Both import only the standard library, so neither
# adds a FastAPI or Persistence_Layer dependency to this module's import cost.
from backend_app.backend.marketplace import money as marketplace_money
from backend_app.backend.marketplace import settlement_service
from backend_app.core.cache import redis_manager
from backend_app.core.dependencies import (create_request_supabase_async,
                                           get_current_user,
                                           get_request_supabase,
                                           invalidate_profile_cache,
                                           require_aal2)
from backend_app.core.webhook_idempotency import (
    acquire_webhook_processing,
    mark_webhook_completed,
    release_webhook_processing,
)
from backend_app.core.realtime_sync import RealtimeSync
from backend_app.core.models import AddPaymentMethodRequest, PaymentMethodModel
from backend_app.core.schemas import (
    CheckoutRequest,
    RazorpaySubscriptionVerificationRequest,
    RazorpayVerificationRequest,
)
# The fail-closed refusal from the entitlement layer, imported so this router can tell an
# unreadable subscription apart from a defect in its own handler. See `get_entitlements`.
from backend_app.core.subscription_dependencies import PlanVerificationUnavailable

router = APIRouter()
logger = logging.getLogger("BillingRouter")

def _correlation_id(request: Any) -> str:
    """The identifier that links a trader's screenshot to this server's log line.

    Delegates to ``marketplace.errors.current_request_id``, which is the platform's existing
    implementation: observability helper, then ``asgi_correlation_id``, then the inbound
    ``X-Request-ID``, then a fresh uuid4. Reused rather than reimplemented so a reference quoted
    from a billing error and one quoted from a marketplace error are the same kind of thing.

    The fallback exists because an unreadable identifier is cosmetic and must never be the reason
    a correct error response is replaced by a wrong one.
    """
    try:
        from backend_app.backend.marketplace.errors import current_request_id

        return current_request_id(request)
    except Exception:  # noqa: BLE001 - a missing correlation id cannot change an outcome
        from uuid import uuid4

        return str(uuid4())


def _validate_keys(provider: str) -> str:
    """The provider's key id, or a 500 naming WHICH condition failed.

    Live prefixes only, in every environment. There is no test-credential bypass: a
    ``sk_test_``/``rzp_test_`` credential collects no money, so honouring one on a path whose
    success grants a paid entitlement would hand out plans for free and book revenue that
    never arrived.

    THE THREE REFUSALS ARE WORDED SEPARATELY, AND THAT IS THE POINT
    ---------------------------------------------------------------
    They used to share one sentence — "missing, invalid, or test credentials are used in
    production path" — which named every possible cause and so identified none. That sentence
    reached a trader verbatim on the live billing page while the actual fault was that the ECS
    task definition injected no ``RAZORPAY_KEY_ID`` at all. "Missing" and "test key deployed"
    need opposite fixes: one is an absent secret, the other is the wrong secret. A single
    string cannot tell an operator which one they have.

    No credential VALUE is interpolated into any message here. The condition is named, and the
    required prefix is named; the value itself never enters a response body or a log line.

    RAZORPAY IS THE ONLY GATEWAY, and an unrecognised provider now RAISES. This used to be
    ``if provider == "stripe" / elif provider == "razorpay"`` with no ``else``, so any other
    name fell off the end and returned ``None`` -- a silent pass in the one function the
    whole system treats as the credential authority. It was unreachable because both callers
    iterate :data:`_SUPPORTED_PROVIDERS`, but "unreachable" was a property of those callers,
    not of this function.
    """
    if provider != "razorpay":
        raise HTTPException(
            500,
            f"Unsupported payment provider {provider!r}. Razorpay is the only gateway this "
            f"platform is wired for, so there is no credential to validate.",
        )
    key = os.environ.get("RAZORPAY_KEY_ID")
    secret = os.environ.get("RAZORPAY_KEY_SECRET")
    if not key:
        raise HTTPException(500, "Razorpay is not configured: RAZORPAY_KEY_ID is not set.")
    if key == "rzp_test_dummy":
        raise HTTPException(500, "Razorpay is configured with the placeholder key 'rzp_test_dummy'.")
    if key.startswith("rzp_test_"):
        raise HTTPException(500, "Razorpay is configured with a TEST key id. Live credentials are required: a test key collects no money.")
    if not key.startswith("rzp_live_"):
        raise HTTPException(500, "Razorpay key ID is invalid: it must begin with 'rzp_live_'.")
    if not secret:
        raise HTTPException(500, "Razorpay is not configured: RAZORPAY_KEY_SECRET is not set.")
    if secret == "dummy_secret":
        raise HTTPException(500, "Razorpay is configured with the placeholder key secret 'dummy_secret'.")
    return key


#: The providers this module can route money through. ONE: Razorpay.
#:
#: Stripe was removed in full rather than left configured-but-unused. A dormant second
#: gateway is worse than no second gateway: it keeps a webhook route, a credential branch,
#: a cancel path and a lifecycle layer alive that nobody exercises, and at the time of
#: removal every one of those carried a money defect -- a renewal that silently lost a
#: calendar-edge period, an upgrade that left the old subscription charging, a refund that
#: never downgraded the tier, and a cancellation that reported success while the card kept
#: being charged for an account with no email on record.
#:
#: Kept as a tuple rather than collapsed to a bare string so
#: :func:`_providers_with_live_credentials` keeps something to iterate, and so re-adding a
#: provider later is an edit here rather than a rewrite. If the one re-added RECURS, the
#: provider-first cancellation ordering removed from `cancel_subscription` has to come back
#: with it.
_SUPPORTED_PROVIDERS = ("razorpay",)


def _providers_with_live_credentials() -> List[str]:
    """Which of :data:`_SUPPORTED_PROVIDERS` this process actually holds LIVE credentials for.

    WHY THIS EXISTS RATHER THAN A SECOND CREDENTIAL CHECK
    ----------------------------------------------------
    ``_validate_keys`` is the single credential gate and it answers by RAISING - which is
    exactly right on a path whose next step is to charge somebody, and exactly wrong on a path
    that needs to ask "which provider is this deployment on?" before deciding what to do. So
    this probes through ``_validate_keys`` rather than re-reading the environment: the live-prefix
    rule, the placeholder rejections and the "a test key collects no money" refusal stay in one
    place, and a provider only counts as available here if it would have been allowed to take a
    payment there.

    ``HTTPException`` is caught deliberately and nothing else is: a raise from
    ``_validate_keys`` means "not configured for live money", which is the question being asked.
    No credential value is returned, logged or interpolated anywhere - only the provider names.

    The checkout path picks its charge CURRENCY rather than its provider, because there is
    only one provider left to pick (``FXService.resolve_checkout_provider_and_currency``: INR
    charges INR at Razorpay; every other currency is a DISPLAY currency and charges the INR
    base). A checkout has an amount and a currency to route. A request with no money attached
    has neither, so it can only ask what this deployment is wired for, which is this.
    """
    live: List[str] = []
    for provider in _SUPPORTED_PROVIDERS:
        try:
            _validate_keys(provider)
        except HTTPException:
            continue
        live.append(provider)
    return live


async def _sb(user: dict):
    token = user.get("access_token")
    if not token:
        raise HTTPException(401, "Missing authenticated Supabase token.")
    res = create_request_supabase_async(token)
    return await res if inspect.isawaitable(res) else res


def _background_sb():
    from supabase import create_client

    supabase_url = os.environ.get("SUPABASE_URL")
    supabase_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not supabase_url or not supabase_key:
        raise RuntimeError("Billing webhook Supabase service credentials are not configured.")
    return create_client(supabase_url, supabase_key)


def _is_duplicate_invoice(exc: Exception) -> bool:
    """Is this a unique-constraint violation on the invoice ledger?

    BILL-07. Migration 070 adds ``uq_billing_invoices_provider_payment``, so a
    redelivered capture collides instead of filing a second invoice for one
    charge. That collision is the index working: the row is already on file and
    the desired end state is reached, so the caller treats it as success rather
    than as a lost ledger row.

    Detection mirrors ``core/webhook_idempotency._is_unique_violation``: the
    supabase-py client surfaces a PostgREST error whose class varies by version,
    so the SQLSTATE and the message are both checked rather than the exception
    type. It is kept deliberately narrow -- anything that is not recognisably a
    uniqueness conflict is treated as a real failure, because the cost of
    misreading a genuine write error as "already recorded" is a payment missing
    from the ledger with nothing logged at CRITICAL.
    """
    code = getattr(exc, "code", None)
    if code == "23505":
        return True
    text = str(exc).lower()
    return "23505" in text or "duplicate key" in text or (
        "already exists" in text and "uq_billing_invoices" in text
    )


from backend_app.core.subscription_engine import (
    PRICE_BASE_CURRENCY,
    TRIAL_DAYS,
    Plan,
    SubscriptionEngine,
    trial_price_minor,
)

#: Every ``item_key`` ``_apply_billing_entitlement`` will write to ``profiles.subscription_tier``.
#:
#: Derived from the ``Plan`` enum rather than listed by hand: this set is the gate a PAID webhook
#: passes through, so a plan that exists in the catalogue but is missing here would take a
#: customer's money and then refuse to grant them anything (the handler raises 400 and the webhook
#: is retried into the same 400). Deriving it makes that failure mode unreachable.
#:
#: ``scale`` is included because an Enterprise agreement is applied by an operator through the same
#: entitlement path; what it cannot do is go through self-serve CHECKOUT, which
#: ``create_checkout_session`` refuses separately since the tier has no published price.
VALID_ITEM_KEYS = {plan.value for plan in Plan} | {"ml_addon"}


def _plan_display_name(item_key: str) -> str:
    """The plan's customer-facing name, for a gateway line item and a notification.

    The gateway's own description is what a trader reads on a bank statement and in a Razorpay
    receipt, so it must say "Business", not "ENTERPRISE" — the stored id and the display name
    diverge deliberately (see ``core.subscription_engine``) and ``item_key.upper()`` would print
    the wrong one of the two.
    """
    if item_key == "ml_addon":
        return "ML Add-on"
    config = SubscriptionEngine.get_plan_config(item_key)
    return config.name if config else item_key.upper()

# The item_key prefix that marks a marketplace Subscription payment, written once. The dispatch in
# _apply_billing_entitlement keeps its literal spelling deliberately: design.md and
# checkout_service both name that exact expression as THE one marketplace funnel.
_MARKETPLACE_ITEM_PREFIX = "marketplace_"


# BE-CRITICAL-006 FIX: Payment provider IP allowlist.
# Razorpay is the only gateway, so there is one list. The Stripe list was removed with the
# provider.
RAZORPAY_WEBHOOK_IPS = [
    # Razorpay webhook IPs (can be updated from Razorpay documentation)
    "13.232.22.250",
    "13.232.118.80",
    "52.66.201.93",
    "52.66.207.93",
]


def _configured_webhook_ips(provider: str, defaults: List[str]) -> List[str]:
    """The webhook source allowlist for ``provider``, overridable by environment.

    WHY THIS IS CONFIGURABLE, AND WHY IT MATTERS MORE THAN IT LOOKS
    ---------------------------------------------------------------
    The lists above are four and six exact addresses, hardcoded, transcribed by hand from
    provider documentation at some past date. ``_validate_webhook_ip`` forces enforcement on
    whenever ``ENV=production`` with no override, so a provider egress address outside those
    literals is refused with a 403.

    That is the most expensive failure this module can have. The 403 happens AFTER the customer
    has been charged: the payment is captured at the gateway, the webhook is rejected at the
    door, ``_process_razorpay_entitlement`` never runs, and so no ``billing_invoices`` row, no
    Subscription_Period, no referral commission and no marketplace Settlement_Record is ever
    written. The provider retries, collects more 403s, and gives up. Money in, nothing
    delivered, no error anywhere the customer or the operator would see.

    Razorpay's own documentation (razorpay.com/docs/security/whitelists) publishes its egress
    IPs and then recommends validating the webhook SIGNATURE regardless of whether those IPs
    are allowlisted, precisely because the set changes. The signature check in
    :func:`_validate_webhook_signature` is the authoritative control here - it is cryptographic
    and keyed on a shared secret. The IP allowlist is defence in depth layered on top of it,
    and defence in depth should not be able to cause a silent charge-without-delivery when it
    falls out of date.

    So the list becomes operational configuration rather than a source literal:
    ``RAZORPAY_WEBHOOK_IPS``, comma-separated, accepting individual addresses and CIDR blocks.
    The lookup below is still built from ``provider`` rather than hardcoding that one name, so
    it needs no change if a second gateway is ever added. Unset, the hardcoded defaults above apply unchanged, so no
    deployment's behaviour changes until an operator sets one.
    """
    raw = os.environ.get(f"{provider.upper()}_WEBHOOK_IPS", "")
    entries = [item.strip() for item in raw.split(",") if item.strip()]
    if not entries:
        return defaults
    return entries

# Razorpay refuses an order below 100 paise (₹1.00). Checked here rather than left to the
# gateway so an under-minimum amount is a 400 naming the cause, not an opaque 500 from the
# `except Exception` that wraps the provider call.
RAZORPAY_MIN_AMOUNT_MINOR = 100


def _is_allowed_ip(client_ip: str, allowed_ips: List[str]) -> bool:
    """
    BE-CRITICAL-006 FIX: Check if client IP is in allowlist.
    
    Returns True if IP is in the allowed list, False otherwise.

    Each entry may be a single address (``52.66.201.93``) or a CIDR block
    (``52.66.201.0/24``). Providers publish egress RANGES rather than individual addresses, and
    the previous exact-equality comparison could not express one: a range had to be expanded by
    hand into every address it contains, or it silently matched nothing.

    A malformed entry is skipped and logged rather than aborting the scan. Previously one
    unparseable value raised out of the loop and returned False for everything after it, so a
    single typo in the list rejected every webhook the provider sent — with the
    charge-without-delivery consequence described on :func:`_configured_webhook_ips`.
    """
    try:
        ip_obj = ipaddress.ip_address(client_ip)
    except Exception as e:
        logger.error(f"IP validation error: unparseable client address {client_ip!r}: {e}")
        return False

    for allowed in allowed_ips:
        entry = str(allowed).strip()
        if not entry:
            continue
        try:
            if "/" in entry:
                if ip_obj in ipaddress.ip_network(entry, strict=False):
                    return True
            elif ip_obj == ipaddress.ip_address(entry):
                return True
        except Exception as e:
            logger.error(f"IP validation error: skipping malformed allowlist entry {entry!r}: {e}")
            continue
    return False


#: How many proxies in front of this process append to ``X-Forwarded-For``. With ALB alone the
#: answer is 1; with CloudFront in front of ALB it is 2. Configurable because the answer is a
#: property of the deployment topology, not of this code.
_TRUSTED_PROXY_HOPS_DEFAULT = 1


def _client_ip_behind_proxies(request: Request) -> str:
    """The caller's address as attested by a TRUSTED proxy, not as claimed by the caller.

    THIS FUNCTION EXISTS BECAUSE THE IP ALLOWLIST WAS BYPASSABLE WITH ONE HEADER
    ---------------------------------------------------------------------------
    The previous read was ``request.headers["X-Forwarded-For"].split(",")[0]`` — the LEFTMOST
    entry. ``X-Forwarded-For`` is built left to right as a request traverses proxies, each one
    APPENDING the address it received the connection from. The leftmost entry is therefore
    whatever the original client put there, which for a direct caller is an arbitrary string of
    their choosing. Sending ``X-Forwarded-For: 13.232.22.250`` was sufficient to satisfy
    :func:`_validate_webhook_ip` from any address on the internet.

    Demonstrated against production: a bare POST to ``/api/billing/webhook/razorpay`` answered
    403 (refused by the allowlist); the identical POST carrying that one header answered 500,
    having passed the allowlist and failed later on absent credentials.

    That mattered because the allowlist is the outer gate on the entitlement path. Behind it,
    a request bearing a valid signature reaches ``_process_razorpay_entitlement``, which grants
    a plan, writes a ``billing_invoices`` row and triggers ``process_referral_commission``. With
    the allowlist bypassable, the webhook SECRET was the only remaining control on free access
    to every paid tier — so that secret must be random, and this gate must actually hold.

    The fix reads from the RIGHT. The rightmost entry was appended by the nearest proxy and is
    the only one an external caller cannot author; each further step left is one more hop back
    and one more degree of trust required. ``TRUSTED_PROXY_HOPS`` says how many appending
    proxies sit in front of this process, so the entry ``hops`` from the right is the first
    address a trusted component vouched for.

    A chain shorter than the configured hop count answers ``"unknown"`` rather than falling back
    to a position the caller controls: a request that cannot be attributed is refused by the
    allowlist, which is the safe direction. ``"unknown"`` is never parseable as an address, so
    :func:`_is_allowed_ip` rejects it.
    """
    try:
        hops = int(os.environ.get("TRUSTED_PROXY_HOPS", _TRUSTED_PROXY_HOPS_DEFAULT))
    except (TypeError, ValueError):
        logger.error(
            "TRUSTED_PROXY_HOPS is not an integer; falling back to %d.",
            _TRUSTED_PROXY_HOPS_DEFAULT,
        )
        hops = _TRUSTED_PROXY_HOPS_DEFAULT
    if hops < 1:
        hops = 1

    direct_ip = request.client.host if request.client else "unknown"
    forwarded_for = request.headers.get("X-Forwarded-For")
    if not forwarded_for:
        # No proxy header at all: the socket peer is the caller.
        return direct_ip

    entries = [part.strip() for part in forwarded_for.split(",") if part.strip()]
    if not entries:
        return direct_ip

    index = len(entries) - hops
    if index < 0:
        logger.error(
            "X-Forwarded-For carries %d entr%s but TRUSTED_PROXY_HOPS is %d, so no entry is "
            "attributable to a trusted proxy. Refusing to attribute this request.",
            len(entries), "y" if len(entries) == 1 else "ies", hops,
        )
        return "unknown"
    return entries[index]


def _validate_webhook_ip(request: Request, provider: str) -> None:
    """
    BE-CRITICAL-006 FIX: Validate webhook request comes from allowed payment provider IP.

    Raises HTTPException if IP is not in allowlist.
    Can be disabled in development mode via ENABLE_WEBHOOK_IP_VALIDATION env var.

    The address is resolved by :func:`_client_ip_behind_proxies`, which reads
    ``X-Forwarded-For`` from the right. Reading it from the left made this entire check
    bypassable by sending one header — see that function.
    """
    # SECURITY: Always require IP validation in production
    env = os.environ.get("ENV", "development").lower()
    if env == "production":
        enable_ip_validation = True
    else:
        enable_ip_validation = os.getenv("ENABLE_WEBHOOK_IP_VALIDATION", "true").lower() == "true"
    
    if not enable_ip_validation:
        logger.warning("Webhook IP validation disabled - development mode")
        return
    
    client_ip = _client_ip_behind_proxies(request)
    
    # Select appropriate allowlist based on provider. Read through
    # `_configured_webhook_ips` so an operator can supply the provider's CURRENT egress list
    # (addresses and/or CIDR blocks) without a code change and a redeploy — see that function
    # for why a stale list here is the most expensive failure in this module.
    if provider == "razorpay":
        allowed_ips = _configured_webhook_ips("razorpay", RAZORPAY_WEBHOOK_IPS)
    else:
        raise HTTPException(500, f"Unknown payment provider: {provider}")

    # Check if IP is allowed
    if not _is_allowed_ip(client_ip, allowed_ips):
        # Logged at ERROR, not WARNING. This rejection happens after the customer's money has
        # already moved at the gateway, so it is a delivery failure rather than a suspicious
        # request, and it needs to be visible in whatever surfaces production errors. The
        # allowlist size is included because "0 entries" and "the provider changed its egress
        # range" are the two causes and they are indistinguishable from the address alone.
        #
        # BILL-02. The raw ``X-Forwarded-For`` and ``TRUSTED_PROXY_HOPS`` are now logged too.
        # A THIRD cause this rejection can have is a proxy-hop miscount: if this deployment's
        # real chain has one more hop than ``TRUSTED_PROXY_HOPS`` accounts for (a CDN in front
        # of the load balancer that this code was not told about), ``_client_ip_behind_proxies``
        # resolves to the nearer proxy's OWN address, not the provider's - and that address is
        # never in ``allowed_ips`` no matter how current the list is, so EVERY genuine webhook
        # is rejected and the previous message's advice ("update the IP list") sends an operator
        # the wrong direction. The resolved address and the raw header, read together, are what
        # distinguish the two: a `client_ip` that is not shaped like a public provider address,
        # or that recurs across many distinct source requests, points at the hop count rather
        # than a stale allowlist. Fixing the actual count requires knowing this deployment's real
        # proxy topology (how many hops sit in front of this process in production), which this
        # code cannot determine from inside the request it is handling.
        hops_configured = os.environ.get("TRUSTED_PROXY_HOPS", str(_TRUSTED_PROXY_HOPS_DEFAULT))
        logger.error(
            "Webhook REJECTED by IP allowlist: provider=%s client_ip=%s allowlist_entries=%d "
            "x_forwarded_for=%r trusted_proxy_hops=%s. The payment may already be captured; no "
            "entitlement will be granted for it. If client_ip does not look like one of the "
            "provider's own published addresses, TRUSTED_PROXY_HOPS likely does not match this "
            "deployment's real proxy chain (see _client_ip_behind_proxies) - check that before "
            "assuming %s_WEBHOOK_IPS is merely stale.",
            provider,
            client_ip,
            len(allowed_ips),
            request.headers.get("X-Forwarded-For"),
            hops_configured,
            provider.upper(),
        )
        raise HTTPException(403, "Webhook request from unauthorized IP address")


def _validate_webhook_signature(request: Request, provider: str, body: bytes) -> None:
    """
    WEBHOOK SECURITY: Validate webhook signature to prevent message tampering.
    
    Args:
        request: FastAPI request object
        provider: Payment provider (only ``"razorpay"``)
        body: Raw request body bytes

    Raises HTTPException if the signature is missing, unverifiable or invalid.

    AN HTTPException RAISED IN HERE IS NO LONGER SWALLOWED AND RE-DESCRIBED. The mismatch
    refusal used to sit inside the ``try``, whose ``except Exception`` caught it and raised
    its own 403 -- same status, so the behaviour was right by accident, but it also meant a
    genuine internal fault (a non-ASCII secret, a malformed header) was reported to the
    operator as "Invalid Razorpay signature", which points at the sender rather than at the
    deployment. The comparison is now outside the ``try`` and ``HTTPException`` is re-raised
    untouched.
    """
    if provider != "razorpay":
        raise HTTPException(500, f"Unknown payment provider: {provider}")

    signature = request.headers.get("x-razorpay-signature")
    if not signature:
        raise HTTPException(403, "Missing Razorpay signature")

    razorpay_secret = os.environ.get("RAZORPAY_WEBHOOK_SECRET")
    if not razorpay_secret:
        raise HTTPException(500, "Razorpay webhook secret not configured")

    try:
        expected_signature = hmac.new(
            razorpay_secret.encode(),
            body,
            hashlib.sha256,
        ).hexdigest()
    except Exception as e:  # noqa: BLE001 - a computation fault, not a bad signature
        logger.error(f"Razorpay signature could not be computed: {e}")
        raise HTTPException(500, "Razorpay signature could not be computed")

    if not hmac.compare_digest(expected_signature, signature):
        logger.error("Razorpay signature validation failed")
        raise HTTPException(403, "Invalid Razorpay signature")

    logger.info("Razorpay webhook signature validated successfully")


# ══════════════════════════════════════════════════════════════════════════════════════
#  THERE IS NO TIMESTAMP REPLAY WINDOW, AND PRETENDING OTHERWISE WAS WORSE THAN SAYING SO
# ══════════════════════════════════════════════════════════════════════════════════════
#
# `_validate_webhook_timestamp` was deleted rather than fixed. Its docstring claimed it
# "rejects webhooks older than 5 minutes to prevent replay attacks" and it could not reject
# anything, for three independent reasons at once:
#
#   1. For Razorpay it read `x-razorpay-timestamp` -- a header Razorpay does not send. A
#      missing header took the `return  # Allow but log warning` path, so every webhook
#      passed.
#   2. For Stripe it read the `stripe-signature` header, a string shaped like
#      `t=1700000000,v1=abc...`, and called `int()` on the whole thing. That raises
#      `ValueError` on every single request.
#   3. Its own `raise HTTPException(403, ...)` sat INSIDE the `try`, so even on a
#      hypothetical successful parse the blanket `except Exception` caught the refusal and
#      downgraded it to `logger.warning`.
#
# A guard that cannot refuse is not a weak guard, it is a false claim in the code that the
# next reader will rely on. Razorpay publishes no timestamp on its webhooks, so a
# timestamp-based window is not available for this gateway at all.
#
# WHAT ACTUALLY PROTECTS AGAINST REPLAY HERE, so the removal does not read as a regression:
# the two-layer idempotency in `razorpay_webhook` -- the Redis `webhook:{provider}:{id}`
# claim and the durable `public.webhook_events` row with its `UNIQUE (provider, event_id)`
# -- which rejects a redelivered event by IDENTITY rather than by age, and keeps doing so
# for days rather than for five minutes. That is the stronger control of the two, and it is
# the one that was always doing the work. The event-id derivation it depends on is fixed
# by `_razorpay_event_id` below, because a refund event used to derive `None` and so
# bypassed both layers.


#: Razorpay entity containers an event id can be recovered from, most specific first.
#:
#: The old derivation was ``payload.get("event_id") or payload["payload"]["payment"]
#: ["entity"]["id"]`` -- it knew about exactly one container. A ``refund.processed`` event
#: carries no ``payment`` entity, so for the one event class whose handler REVERSES money
#: the lookup produced ``None`` and both idempotency layers were skipped.
_RAZORPAY_ENTITY_CONTAINERS = ("payment", "refund", "order", "subscription", "invoice")


def _razorpay_event_id(request: Request, payload: dict) -> Optional[str]:
    """The identity a Razorpay delivery is deduplicated on, or ``None`` if there is none.

    Three sources, in order of authority:

    1. ``x-razorpay-event-id``. Razorpay's own per-DELIVERY identifier, sent as a header on
       every webhook. This is the correct key and the previous implementation never looked
       at it -- it is stable across the redeliveries of one event, which is exactly the
       property deduplication needs.
    2. ``event_id`` in the body, for completeness.
    3. The id of whichever known entity the payload carries. This is a fallback on the
       ENTITY rather than the event, so it is weaker: two different events about the same
       payment (``payment.captured`` then ``refund.processed``) would collide on it. The
       event name is therefore folded in, so the key distinguishes them.

    Returns ``None`` only when none of the three yields anything, which the caller treats
    as a refusal rather than as permission to run unguarded.
    """
    header_id = request.headers.get("x-razorpay-event-id")
    if header_id and str(header_id).strip():
        return str(header_id).strip()

    body_id = payload.get("event_id")
    if body_id and str(body_id).strip():
        return str(body_id).strip()

    container = payload.get("payload") or {}
    event_name = str(payload.get("event") or "unknown").strip()
    for name in _RAZORPAY_ENTITY_CONTAINERS:
        entity = (container.get(name) or {}).get("entity") or {}
        entity_id = entity.get("id")
        if entity_id and str(entity_id).strip():
            # Qualified by the event name, because the same entity id legitimately appears
            # on several different events and they must not deduplicate against each other.
            return f"{event_name}:{str(entity_id).strip()}"
    return None


def _validate_uuid(value: str, field_name: str) -> str:
    """
    Validate that a string is a valid UUID.
    Raises HTTPException(400) if invalid.
    """
    try:
        UUID(value)
        return value
    except (ValueError, AttributeError, TypeError) as e:
        logger.error(f"Invalid {field_name} format: {value}")
        raise HTTPException(
            status_code=400,
            detail=f"Invalid {field_name} format: must be a valid UUID"
        )


def _exact_minor_units(value: Any) -> Optional[int]:
    """``value`` as an exact integer number of Minor_Units, or ``None``.

    MARKETPLACE SETTLEMENT (task 19.2), Requirement 10.3: money is integer Minor_Units and nothing
    else on this path. A provider sends the amount as an integer (Stripe's ``amount_total`` in
    cents, Razorpay's ``amount`` in paise) and a JSON decoder may hand it back as text; both of
    those read exactly. A ``float`` returns ``None`` rather than being truncated or rounded, so an
    inexact value is a refusal to settle instead of a silently laundered ledger row - the same
    reading ``settlement_service._amount_matches`` applies to the stored side of the comparison.
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


#: MC-04: every currency plan checkout can charge in (all ISO 4217 exponent 2).
from backend_app.core.fx_service import DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES as _CHECKOUT_CCYS  # noqa: E402
_BILLING_TWO_DECIMAL_CURRENCIES = frozenset(_CHECKOUT_CCYS)


def _provider_major_amount(value: Any, currency: str) -> Optional[Decimal]:
    """A provider's minor-unit amount as an exact major-unit ``Decimal``, or ``None``.

    MONEY-02. The three webhook branches below used to do this instead::

        payment_amount = session.get("amount_total", 0) / 100.0   # cents -> USD
        renewal_amount = invoice_obj.get("amount_paid", 0) / 100.0
        payment_amount = payment.get("amount", 0) / 100.0         # paise -> INR

    Binary float division on a money amount, feeding ``billing_invoices.amount_usd`` /
    ``amount_inr`` and — worse — the referral commission base passed to
    ``process_referral_commission``. For typical cent amounts IEEE-754 division by
    ``100.0`` usually lands on the right value, so this was not visibly corrupting most
    invoices; it was nonetheless the wrong type for money and it was inconsistent with
    the discipline the rest of this codebase already enforces
    (``marketplace/money.py`` refuses a ``float`` outright, ``paper_accounting.py``
    raises on one, ``fee_engine.py`` quantizes with ``ROUND_HALF_EVEN``).

    Composed from the two primitives that already exist rather than a fourth
    representation of money:

    * :func:`_exact_minor_units` reads the provider's integer exactly and returns
      ``None`` for a ``float`` rather than truncating it — the refusal this module
      already applies on the settlement path;
    * :func:`money.to_major` converts Minor_Units to a ``Decimal`` quantized to the
      currency's own ISO 4217 exponent, which is the repository's single
      presentation-boundary converter.

    Returns ``None`` — never a guess and never ``0`` — when the amount is inexact, out
    of range, or denominated in a currency with no persisted exponent. A ``None`` here
    means "do not record an amount", which the callers treat as "do not credit", because
    a wrong number in a money column is worse than an absent one.
    """
    minor = _exact_minor_units(value)
    if minor is None:
        return None
    code = str(currency or "").strip().upper()
    # MC-04: plan checkout charges in every currency of DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES,
    # all of which have ISO 4217 exponent 2. marketplace/money.py's table is the
    # MARKETPLACE's (USD/INR, tied to its listing rules), so billing carries the extra codes
    # here rather than widening the marketplace's set.
    if code in _BILLING_TWO_DECIMAL_CURRENCIES and code not in marketplace_money.SUPPORTED_CURRENCIES:
        if minor < 0 or minor > marketplace_money.MAX_AMOUNT_MINOR:
            logger.error("[BILLING] MONEY-02: refusing an out-of-range %s amount %r", code, value)
            return None
        return (Decimal(minor) / Decimal(100)).quantize(Decimal("0.01"))
    try:
        return marketplace_money.to_major(minor, currency)
    except (marketplace_money.InvalidAmount, marketplace_money.UnsupportedCurrency) as exc:
        logger.error(
            "[BILLING] MONEY-02: refusing an inexact or unsupported provider amount "
            "(%r %s): %s",
            value,
            currency,
            exc,
        )
        return None


#: Every currency this platform can denominate a payment in, as a FACT about the
#: converter rather than a second list that can drift from it.
#:
#: MONEY-07. ``marketplace/money.py``'s ``MINOR_UNIT_EXPONENT`` is the only place a
#: currency's minor-unit exponent is persisted, and ``to_major`` raises
#: ``UnsupportedCurrency`` for anything absent from it. Deriving this set from that
#: mapping means a currency can never be accepted by the validation below and then
#: refused by the conversion two lines later.
_SUPPORTED_PROVIDER_CURRENCIES = frozenset(marketplace_money.SUPPORTED_CURRENCIES) | _BILLING_TWO_DECIMAL_CURRENCIES


class ProviderCurrencyMismatch(Exception):
    """The provider's own currency field is absent, malformed, or not what this handler
    denominates in.

    MONEY-07. WHAT WAS MEASURED, AND WHY THIS IS NOT A COSMETIC FIX
    ---------------------------------------------------------------
    Three call sites convert a provider amount, and every one of them pairs the amount
    with a HARDCODED currency literal::

        payment_amount = _provider_major_amount(session.get("amount_total"), "USD")
        renewal_amount = _provider_major_amount(invoice_obj.get("amount_paid"), "USD")
        payment_amount = _provider_major_amount(payment.get("amount"), "INR")

    The provider sends the denomination in the same object as the amount. Razorpay's
    payment entity carries ``currency``; Stripe's session and invoice carry ``currency``.
    Measured: ``payment.get("currency")`` is read exactly ONCE in the whole module, at
    ``_razorpay_settlement_metadata``, which early-returns for anything that is not a
    marketplace item -- so on the plan-purchase path the payload's own currency is
    available and ignored. The amount is therefore treated as INR *because the code path
    expects INR*, not because the payment was in INR.

    That is benign only while the gateway is single-currency in practice. A Razorpay account
    CAN be enabled for international currencies, and if this one ever is, the amount would be
    recorded against the wrong unit and become the base for a 20% referral commission. That
    is why ``PROVIDER_FOR_CURRENCY`` was narrowed to INR alone rather than repointed at
    Razorpay for USD: the capability is unmeasured for this account.

    WHY THIS VALIDATES RATHER THAN SUBSTITUTING
    -------------------------------------------
    The obvious fix -- ``_provider_major_amount(payment.get("amount"),
    payment.get("currency"))`` -- is wrong in two ways.

    First, it makes each handler silently accept whatever the payload declares, while
    ``money.py`` knows only USD and INR: a EUR payment would return ``None`` and become
    indistinguishable from a malformed amount, so a real payment in an unsupported
    currency would be filed as "unreadable" rather than as "we cannot denominate this".

    Second, each handler writes a FIXED column (``amount_usd`` or ``amount_inr``) and a
    fixed ``"currency"`` value into ``billing_invoices``. A variable currency reaching a
    fixed column is a new defect, not a fix.

    So the denomination each handler accepts stays a visible literal, and the provider's
    declaration is checked AGAINST it. A mismatch is refused loudly and -- where money is
    owed -- recorded as an obligation, rather than being converted or assumed.
    """

    def __init__(self, code: str, detail: str) -> None:
        self.code = code
        self.detail = detail
        super().__init__(f"{code}: {detail}")


def _require_provider_currency(
    declared: Any,
    expected: str,
    *,
    provider: str,
    payment_id: Any,
) -> str:
    """The provider's declared currency, normalised, or raise.

    Args:
        declared: the value read from the provider's own payload field.
        expected: the single denomination this handler can record.

    Returns:
        The normalised (upper, stripped) currency code, which always equals ``expected``
        on success.

    Raises:
        ProviderCurrencyMismatch: ``CURRENCY_MISSING``, ``CURRENCY_MALFORMED``,
            ``CURRENCY_UNSUPPORTED`` or ``CURRENCY_MISMATCH``.

    Normalisation is case-insensitive because providers are inconsistent about it --
    Stripe sends lowercase ISO codes (``"usd"``), Razorpay sends uppercase (``"INR"``) --
    and ``money.minor_unit_exponent`` is case-SENSITIVE, so an unnormalised Stripe value
    would be refused as unsupported. Normalising the CASE is not the same as substituting
    a currency: ``"usd"`` and ``"USD"`` are the same declaration, whereas ``"EUR"`` and
    ``"USD"`` are not and the mismatch branch below refuses that.
    """
    raw = "" if declared is None else str(declared).strip()
    if not raw:
        raise ProviderCurrencyMismatch(
            "CURRENCY_MISSING",
            f"{provider} payment {payment_id} carries no currency field, so its amount "
            f"has no declared unit. Refusing to assume {expected}.",
        )

    normalised = raw.upper()
    if len(normalised) != 3 or not normalised.isalpha():
        raise ProviderCurrencyMismatch(
            "CURRENCY_MALFORMED",
            f"{provider} payment {payment_id} declares currency {raw!r}, which is not a "
            f"three-letter ISO code.",
        )

    if normalised not in _SUPPORTED_PROVIDER_CURRENCIES:
        raise ProviderCurrencyMismatch(
            "CURRENCY_UNSUPPORTED",
            f"{provider} payment {payment_id} is denominated in {normalised}, which this "
            f"platform has no persisted minor-unit exponent for (supported: "
            f"{', '.join(sorted(_SUPPORTED_PROVIDER_CURRENCIES))}). Recording an amount "
            f"whose scale is unknown would be a guess.",
        )

    if normalised != expected:
        raise ProviderCurrencyMismatch(
            "CURRENCY_MISMATCH",
            f"{provider} payment {payment_id} is denominated in {normalised}, but this "
            f"handler records {expected} only -- it writes a fixed amount column and a "
            f"fixed currency value. Converting here would bake an unreviewed FX rule "
            f"into the ledger.",
        )

    return normalised


def _amount_in_declared_currency(minor: Any, declared: str) -> Optional[Decimal]:
    """Convert a provider amount using the currency the PROVIDER declared.

    Used only on the mismatch path: the handler could not record the payment because it
    is denominated in something other than the handler's own currency, but the amount is
    still owed and must be stated in the unit it was actually charged in.

    WHY THIS IS A SEPARATE FUNCTION AND NOT AN INLINE CALL. The conversion is identical to
    ``_provider_major_amount``; what differs is that the currency is a VARIABLE. Each
    webhook handler is single-currency by construction -- it writes a fixed amount column
    and a fixed ``currency`` value -- and
    ``tests/test_money02_billing_amount_precision.py::
    test_each_webhook_converts_amounts_in_its_own_currency`` pins exactly that, reading
    the literal from the AST of the INNERMOST enclosing function. A variable-currency
    conversion written inline in ``razorpay_webhook`` would make that handler's
    conversion set ``{"INR", None}`` and break an invariant that is correct and worth
    keeping. Putting it here attributes it to this helper instead, which is also the
    honest description: this is the one place that converts in whatever the provider said.
    """
    return _provider_major_amount(minor, declared)


async def _record_referral_obligation(
    *,
    provider: str,
    payment_id: Any,
    user_id: Any,
    amount: Any,
    currency: str,
    subscription_tier: Any,
    reason_code: str,
    detail: Optional[dict] = None,
) -> Optional[str]:
    """Record that a referral commission is OWED but was not credited. Never raises.

    MONEY-06. Before this, an owed commission that could not be credited left only a log
    line -- in the Razorpay case a single ``logger.error``, and in two Stripe cases
    nothing an operator could query at all. The obligation is now a row in
    ``public.referral_obligations`` with an explicit amount, an explicit currency, the
    resolved referrer and a machine-readable reason.

    ONE ``.rpc()`` CALL, AND THAT IS STRUCTURAL. Every PostgREST ``.execute()`` is a
    separate HTTP request that commits in its own server-side transaction before
    responding, so nothing a handler does can span two of them. Attribution, the
    commission decision and the insert therefore all live inside
    ``public.record_referral_obligation``, which is one function body and so one
    transaction.

    NEVER RAISES, for the same reason the safety-audit writer does not: the entitlement
    has already been granted by the time this is called, and failing the webhook here
    would make the provider redeliver an event whose paid-for effect already happened.
    A failure is logged at CRITICAL with every fact needed to reconstruct the row by
    hand, so the log line remains a recoverable copy -- which is strictly more than the
    previous behaviour, where there was no row to lose.
    """
    try:
        sb = _background_sb()
        resp = sb.rpc("record_referral_obligation", {
            "p_provider": provider,
            "p_provider_payment_id": str(payment_id or ""),
            "p_referred_id": user_id,
            # A decimal STRING, so the exact value reaches the numeric column. Passing a
            # Decimal through float at the transport boundary would reintroduce MONEY-02.
            "p_payment_amount": str(amount),
            "p_currency": currency,
            "p_subscription_tier": subscription_tier,
            "p_reason_code": reason_code,
            "p_detail": detail or {},
        }).execute()
        obligation_id = getattr(resp, "data", None)
        if obligation_id:
            # REF-CCY-01: the obligation row is the accrual record. When the payer was
            # referred, the commission was credited to the referrer's wallet in
            # `currency` in the same transaction; when not, the row is 'refused'.
            logger.info(
                "[BILLING] REF-CCY-01: referral accrual recorded for %s payment %s "
                "(%s %s, user %s) as obligation %s, reason %s.",
                provider, payment_id, amount, currency, user_id, obligation_id,
                reason_code,
            )
        else:
            # The function returns NULL on replay, which is the idempotent no-op path.
            logger.info(
                "[BILLING] MONEY-06: obligation for %s payment %s already recorded; no "
                "second row created.", provider, payment_id,
            )
        return obligation_id
    except Exception as exc:  # noqa: BLE001 - see the docstring
        logger.critical(
            "[BILLING] MONEY-06: FAILED to record a referral obligation (%s: %s). The "
            "commission is still owed and is now recorded NOWHERE but this line. "
            "Reconstruct from: provider=%s payment_id=%s user=%s amount=%s currency=%s "
            "tier=%s reason=%s",
            exc.__class__.__name__, exc,
            provider, payment_id, user_id, amount, currency, subscription_tier,
            reason_code,
        )
        return None


async def _reverse_referral_obligation(
    *, provider: str, payment_id: Any, reason: str
) -> None:
    """Mark a recorded obligation reversed because the payment was refunded.

    Separate from ``reverse_referral_commission``, which operates on
    ``referral_commissions`` and -- for a Razorpay payment -- finds no row to reverse,
    the "structurally dead" path the audit recorded. Never raises: a refund that cannot
    be reflected must not fail the webhook, because the provider would redeliver it.
    """
    if not payment_id:
        return
    try:
        sb = _background_sb()
        resp = sb.rpc("reverse_referral_obligation", {
            "p_provider": provider,
            "p_provider_payment_id": str(payment_id),
            "p_reason": reason,
        }).execute()
        if getattr(resp, "data", None):
            logger.info(
                "[BILLING] MONEY-06: obligation for %s payment %s marked reversed (%s)",
                provider, payment_id, reason,
            )
    except Exception as exc:  # noqa: BLE001
        logger.error(
            "[BILLING] MONEY-06: could not reverse the obligation for %s payment %s "
            "(%s: %s). It remains outstanding and must be reconciled by hand.",
            provider, payment_id, exc.__class__.__name__, exc,
        )


def _epoch_instant(value: Any) -> Optional[datetime]:
    """A provider's whole-second epoch timestamp as a UTC datetime, or ``None``.

    Used for the payment confirmation instant the Subscription_Period is computed from
    (Requirements 11.4, 11.5). Taking it from the provider's own event rather than from a clock
    read here makes the period reproducible: a redelivery an hour later derives the same two
    boundaries, so the arithmetic is verifiable after the fact.
    """
    seconds = _exact_minor_units(value)
    if seconds is None or seconds <= 0:
        return None
    try:
        return datetime.fromtimestamp(seconds, tz=timezone.utc)
    except (OverflowError, OSError, ValueError):
        return None


def _razorpay_settlement_metadata(notes: Optional[dict], payment: Any) -> dict:
    """The Razorpay ``notes`` plus the provider facts a Settlement_Record needs.

    Once the Razorpay half of a pair (``_stripe_settlement_metadata`` was the other, and went
    with the provider); now the only one. The contract is unchanged:
    ``notes["item"]`` is this provider's spelling of ``item_key`` (``checkout_service`` writes
    both halves), ``payment["amount"]`` is already in paise - the Minor_Unit - and
    ``payment["id"]`` is the reference the ``refund.processed`` event carries as ``payment_id``.
    """
    enriched = dict(notes or {})
    item_key = str(enriched.get("item") or enriched.get("item_key") or "")
    if not item_key.startswith(_MARKETPLACE_ITEM_PREFIX):
        return enriched
    enriched["provider"] = "razorpay"
    enriched["provider_reference"] = payment.get("id")
    enriched["amount_minor"] = payment.get("amount")
    enriched["currency"] = payment.get("currency") or enriched.get("currency")
    enriched["confirmed_at_epoch"] = payment.get("created_at")
    return enriched


async def _apply_marketplace_entitlement(
    user_id: str,
    library_id: str,
    subscription_id: str = None,
    *,
    provider: Optional[str] = None,
    provider_reference: Optional[str] = None,
    amount_minor: Any = None,
    currency: Optional[str] = None,
    confirmation_instant: Optional[datetime] = None,
) -> None:
    """
    Record a confirmed marketplace payment and activate the Subscription it paid for.

    Called from the Razorpay webhook when item_key format is 'marketplace_{library_id}' — the
    ONE branch it funnels into via ``_apply_billing_entitlement``'s
    ``item_key.startswith("marketplace_")`` test. There is no second webhook route, no second
    signature path and no second entitlement funnel; ``_validate_webhook_signature``,
    ``_validate_webhook_ip``, the durable ``webhook_events`` claim and the two-phase Redis
    idempotency lock are untouched (Requirements 9.1, 9.9, 22.5, 22.6, 25.2).

    WHY THE STATUS UPDATE THAT USED TO BE HERE IS GONE (Requirements 9.5, 10.4, 11.6, 11.14)
    ----------------------------------------------------------------------------------------
    This function used to flip ``library_subscriptions.status`` from ``pending`` to ``active``
    itself, set no period expiry and record no settlement. Three things were wrong with that, and
    one call replaces all three: the payment left no Settlement_Record, so no owner earning existed
    and the 90/10 split was never computed (Requirements 10.4, 10.5); the row became ``active``
    with a null expiry, which ``check_deployment_permission`` read as perpetual access; and it was a
    second writer of ``status='active'``, which ``trg_subscription_transition_guard`` now refuses
    outright because no matching ``marketplace_settlements`` row exists at that point.

    ``settlement_service.settle`` is the one Settlement_Record writer and the only path that may
    set ``status='active'``. It performs the amount/currency match (Requirement 9.14), the exact
    integer split (Requirements 10.1, 10.2), the ledger insert under
    ``uq_settlement_reference_reversal`` (Requirements 9.6, 9.7, 10.10), the Subscription_State
    transition, the Subscription_Period write (Requirements 11.4, 11.5), the history row
    (Requirement 11.12) and the entitlement grant carrying the period expiry - in that order, with
    the money recorded before anything is granted, and audits every outcome (Requirements 10.9,
    10.11).

    Outcomes and the HTTP answer each one produces:

    * ``RECORDED`` / ``DUPLICATE_IGNORED`` - success. A redelivery is a no-op by construction, so
      the webhook is idempotent whether or not the Redis lock survived (Requirement 9.6).
    * ``UNMATCHED`` / ``MISMATCHED`` - Requirement 9.14: nothing is written, the Audit_Log entry
      **is** the response, and the webhook returns success because there is nothing for the
      provider to retry. A confirmation for an amount nobody agreed to must not become an earning.
    * ``SettlementPersistFailed`` - Requirement 10.11's budget is exhausted. This raises 500 so the
      provider redelivers; the ledger is unchanged and the audit line carries the provider
      reference for reconciliation. Silence here would be a payment that vanished.
    """
    # Validate UUID format for library_id and subscription_id if provided
    _validate_uuid(library_id, "library_id")
    if subscription_id:
        _validate_uuid(subscription_id, "subscription_id")

    confirmed_amount = _exact_minor_units(amount_minor)
    missing = [
        name
        for name, value in (
            ("subscription_id", subscription_id),
            ("provider", provider),
            ("provider_reference", provider_reference),
            ("amount_minor", confirmed_amount),
            ("currency", currency),
        )
        if not value and value != 0
    ]
    if missing:
        # No settlement context means no Settlement_Record can be written, and Requirement 11.6
        # admits no activation without one. Activating anyway is precisely the defect this task
        # removes, so this refuses instead — loudly, because it can only be an integration fault.
        logger.error(
            f"Marketplace payment confirmation cannot be settled: missing {', '.join(missing)} "
            f"(user={user_id} library={library_id})"
        )
        raise HTTPException(
            status_code=400,
            detail="Marketplace payment confirmation is missing its settlement context",
        )

    try:
        result = await settlement_service.settle(
            provider_reference=str(provider_reference),
            provider=str(provider),
            amount_minor=confirmed_amount,
            currency=str(currency),
            subscription_id=str(subscription_id),
            confirmation_instant=confirmation_instant or datetime.now(timezone.utc),
            supabase=_background_sb(),
        )
    except settlement_service.SettlementPersistFailed as persist_error:
        logger.error(
            f"Marketplace settlement did not persist for provider reference "
            f"{provider_reference}: {persist_error}"
        )
        raise HTTPException(
            status_code=500,
            detail="Failed to activate marketplace subscription"
        )
    except marketplace_money.InvalidAmount as amount_error:
        # The confirmed amount is not an admissible integer number of Minor_Units. Refused before
        # any statement, so nothing is recorded; a redelivery would carry the same amount.
        logger.error(
            f"Marketplace payment confirmation carried an inadmissible amount "
            f"({provider_reference}): {amount_error}"
        )
        raise HTTPException(
            status_code=400,
            detail="Marketplace payment confirmation carried an unusable amount",
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to activate marketplace subscription: {e}")
        raise HTTPException(
            status_code=500,
            detail="Failed to activate marketplace subscription"
        )

    if result.outcome in (
        settlement_service.SettlementOutcome.UNMATCHED,
        settlement_service.SettlementOutcome.MISMATCHED,
    ):
        # Requirement 9.14: no transition, no record, no entitlement — and the audit entry
        # settle() already wrote is the response. Nothing for the provider to retry.
        logger.error(
            f"Marketplace payment confirmation {result.outcome.value}: "
            f"reference={provider_reference} subscription={subscription_id}"
        )
        return

    logger.info(
        f"Marketplace settlement {result.outcome.value}: user={user_id} library={library_id} "
        f"subscription={subscription_id} status={result.from_status}->{result.to_status} "
        f"expiry={result.period_expiry}"
    )


async def _settle_marketplace_reversal(
    *,
    provider: str,
    payment_reference: Optional[str],
    event_metadata: Optional[dict],
    amount_minor: Any,
    currency: Optional[str],
    event_name: str,
) -> None:
    """Record a refund of a marketplace payment as a reversal Settlement_Record.

    MARKETPLACE SETTLEMENT (task 19.2), Requirements 10.4, 10.8. Called from the refund branch
    the webhook already has — Razorpay's ``refund.processed`` — which already reverses the
    referral commission. This adds the ledger half: one
    ``settle(..., is_reversal=True)`` call, taken **only** when the refunded payment's ``item_key``
    began with ``marketplace_``, so a plan refund passes through untouched.

    Requirement 10.8 is why this is a second row rather than an edit: a persisted
    Settlement_Record is never updated or deleted, and the reversal references the original
    provider transaction reference through ``reverses_reference`` (which defaults to the payment's
    own reference — the value both providers' refund events carry). ``uq_settlement_reference_
    reversal`` is on ``(provider_reference, is_reversal)``, so the payment row and its reversal
    coexist and a redelivered refund is still a no-op.

    A refund we cannot correlate to a Subscription writes nothing and is logged at error level for
    operator reconciliation: inventing the Subscription a refund belongs to would move an
    entitlement on a guess.

    WHERE THE CORRELATION COMES FROM (task 19.16, Requirements 10.4, 10.8)
    ---------------------------------------------------------------------
    From the ledger, not from the event's metadata. This function used to read
    ``metadata["subscription_id"]`` off the refund event, and **neither provider carries it
    there** by default: Stripe copies Checkout Session metadata onto the PaymentIntent/Charge only
    when the session was created with ``payment_intent_data.metadata``, and a Razorpay refund
    entity does not reliably carry the payment's ``notes``. The consequence in production was that
    most marketplace refunds took the "cannot be correlated" branch and wrote no reversal at all -
    the owner kept an earning for returned money and the refunded subscriber kept the entitlement.

    ``settlement_service.find_settled_payment`` reads the payment's own Settlement_Record back by
    the reference the refund event carries - Stripe's ``payment_intent``, Razorpay's
    ``payment_id``, which is exactly what ``settle`` recorded as ``provider_reference``. The
    Subscription, the currency and the original amount therefore come from a row this system wrote
    itself: authoritative, and nothing is fabricated. ``checkout_service`` also now sets
    ``payment_intent_data.metadata`` (and the matching Razorpay ``notes``) so the provider carries
    the same facts, but that is belt and braces - correlation no longer depends on it.

    Three refusals, all of which write nothing:

    * the ledger read did not complete - 500, so the provider redelivers. A broken read is not
      "no such payment";
    * no Settlement_Record exists for that reference - audited as
      ``MARKETPLACE_SETTLEMENT_UNMATCHED`` and logged at error for reconciliation;
    * the refunded amount is not an exact integer number of Minor_Units - refused, never
      truncated or rounded (Requirement 10.3).

    A PARTIAL refund is passed through with the amount the provider actually returned, so
    ``settle``'s Requirement 9.14 guard sees that it is not the amount the Subscription recorded
    and answers ``MISMATCHED``: nothing is written and the audit names both figures. Requirement
    10.8 contemplates a reversal "equal to the refunded portion", which this does not yet record -
    an open requirements decision, reported rather than silently invented, because a partial
    reversal also has to decide what happens to the entitlement.
    """
    metadata = dict(event_metadata or {})
    item_key = str(metadata.get("item_key") or metadata.get("item") or "")
    if item_key and not item_key.startswith(_MARKETPLACE_ITEM_PREFIX):
        # Positively identified as a plan refund: the marketplace ledger has nothing to say about
        # it, so it passes through untouched and without a ledger read. An ABSENT item_key is NOT
        # treated this way — that is the ordinary shape of both providers' refund events, and
        # treating it as "not marketplace" is the defect this function no longer has.
        return

    if not payment_reference:
        logger.error(
            f"Marketplace refund {event_name} carried no payment reference, so no Settlement_"
            f"Record can be correlated to it and nothing was recorded"
        )
        return

    reference = str(payment_reference)
    try:
        payment = settlement_service.find_settled_payment(
            _background_sb(), provider_reference=reference
        )
    except settlement_service.SettlementPersistenceError as read_error:
        # A read that did not complete is not an answer. Treating it as "no such payment" would
        # discard a real reversal and keep paying an owner for money that went back.
        logger.error(
            f"Marketplace refund {event_name} could not read the settlement ledger for payment "
            f"{reference}: {read_error}"
        )
        raise HTTPException(
            status_code=500,
            detail="Failed to record marketplace refund"
        )

    subscription_id = payment.get("subscription_id") if payment else None
    if not payment or not subscription_id:
        # Requirement 9.14, and the reason this is not a guess: no payment was settled under this
        # reference, so there is no Subscription to reverse. Plan refunds reach here too when the
        # event carried no item_key at all, which is why the audit line names the reference rather
        # than asserting a marketplace intent.
        logger.error(
            f"Marketplace refund {event_name} cannot be correlated: no settlement record exists "
            f"for payment {reference}, so no reversal was written (operator reconciliation)"
        )
        await settlement_service.audit_uncorrelated_refund(
            provider_reference=reference,
            provider=provider,
            amount_minor=_exact_minor_units(amount_minor),
            currency=currency,
            event_name=event_name,
        )
        return

    ledger_currency = str(payment.get("currency") or "")
    original_amount = _exact_minor_units(payment.get("amount_minor"))
    refunded_amount = _exact_minor_units(amount_minor)
    if refunded_amount is None:
        # Requirement 10.3: a float refund amount is refused, not truncated and not rounded.
        logger.error(
            f"Marketplace refund {event_name} carried no exact integer amount in Minor_Units "
            f"({amount_minor!r} for payment {reference}), so no reversal was written"
        )
        return

    event_currency = str(currency or "").strip().upper()
    if event_currency and event_currency != ledger_currency.strip().upper():
        # A refund denominated in a currency the payment did not settle in is not a refund of this
        # payment. Nothing is written, and the ledger's own currency is never overwritten.
        logger.error(
            f"Marketplace refund {event_name} for payment {reference} reported {event_currency} "
            f"against a ledger row settled in {ledger_currency}, so no reversal was written"
        )
        return

    if original_amount is not None and refunded_amount != original_amount:
        # Reported, then passed to settle(), whose Requirement 9.14 guard writes nothing and
        # audits MISMATCHED. Requirement 10.8's "equal to the refunded portion" is an open
        # decision (see the docstring), so a partial reversal is not invented here.
        logger.error(
            f"Marketplace refund {event_name} for payment {reference} is not a full refund: "
            f"{refunded_amount} of {original_amount} {ledger_currency}. No reversal row is "
            f"written for a partial refund; it is recorded as a mismatch for reconciliation"
        )

    try:
        result = await settlement_service.settle(
            provider_reference=reference,
            provider=provider,
            amount_minor=refunded_amount,
            currency=ledger_currency,
            subscription_id=str(subscription_id),
            confirmation_instant=datetime.now(timezone.utc),
            supabase=_background_sb(),
            is_reversal=True,
            reverses_reference=reference,
        )
    except settlement_service.SettlementPersistFailed as persist_error:
        # Requirement 10.11: raise so the provider redelivers. A refund that silently did not
        # reach the ledger keeps paying an owner for money that came back.
        logger.error(
            f"Marketplace reversal did not persist for payment {reference}: {persist_error}"
        )
        raise HTTPException(
            status_code=500,
            detail="Failed to record marketplace refund"
        )
    except marketplace_money.InvalidAmount as amount_error:
        logger.error(
            f"Marketplace refund {event_name} carried an inadmissible amount "
            f"({reference}): {amount_error}"
        )
        return

    if result.outcome in (
        settlement_service.SettlementOutcome.UNMATCHED,
        settlement_service.SettlementOutcome.MISMATCHED,
    ):
        # Requirement 9.14: nothing written, and settle()'s audit line is the response. Logged at
        # error because a refund that recorded no reversal leaves an owner credited with money the
        # purchaser got back, which an operator has to reconcile by hand.
        logger.error(
            f"Marketplace reversal {result.outcome.value} for payment {reference}: "
            f"subscription={subscription_id} refunded={refunded_amount} "
            f"settled={original_amount} {ledger_currency}"
        )
        return

    logger.info(
        f"Marketplace reversal {result.outcome.value} for payment {reference}: "
        f"subscription={subscription_id} status={result.from_status}->{result.to_status}"
    )


def _record_plan_period(sb: Any, user_id: str, item_key: str, previous_plan: Optional[str],
                        billing_interval: Optional[str], provider: Optional[str]) -> None:
    """BILL-01: record WHEN a purchased plan ends, so it can actually end.

    Razorpay plan purchases are one-time orders. The grant wrote only ``subscription_tier``,
    so a month's payment bought the plan forever. For Razorpay the end of the paid period
    (now + 1 month/year, extended from the current end when the same plan is renewed early) is
    stored in ``next_billing_date``; ``get_plan_context`` stops honouring the tier after it
    and ``core.plan_expiry`` persists the downgrade.

    This used to accept ``provider in ("razorpay", "stripe")`` and, for Stripe, took an
    ``else`` branch that recorded ONLY ``payment_provider`` and no period, because Stripe
    subscriptions recurred and the gateway owned the period. Both are gone. The sole caller
    is ``_apply_billing_entitlement``, reached only from ``_process_razorpay_entitlement``,
    which passes the literal ``"razorpay"``; nothing in the system can produce any other
    value. Leaving the pair in would keep alive a branch whose only effect is to write a
    ``payment_provider`` that ``SUPPORTED_PROVIDERS`` and the cancel/resume paths would then
    refuse to act on.

    (Narrowing this guard is a different question from the ``chk_settlement_provider`` CHECK
    constraint, which still admits ``'stripe'`` on purpose: that constraint governs what the
    COLUMN may hold, including rows written before the removal, whereas this guard governs
    what the handler may produce now.)

    Best effort by design: the tier is already granted and the customer already charged, so a
    deploy that has not applied migration 037 must not turn a captured payment into a failed
    webhook. The gap is logged CRITICAL because without the column the plan does not expire.
    """
    if provider != "razorpay" or item_key in ("free", "ml_addon"):
        return
    from backend_app.core.billing_lifecycle import BillingLifecycle

    # Literal payloads (not a mutated dict) so tests/test_schema_table_reference_drift.py can
    # check every column against the declared schema.
    try:
        now = datetime.now(timezone.utc)
        start = now
        if previous_plan == item_key:
            try:
                row = sb.table("profiles").select("next_billing_date").eq("id", user_id).execute().data or []
                current_end = (row[0].get("next_billing_date") if row else None)
                if current_end:
                    parsed = datetime.fromisoformat(str(current_end).replace("Z", "+00:00"))
                    if parsed.tzinfo is None:
                        parsed = parsed.replace(tzinfo=timezone.utc)
                    start = max(now, parsed)
            except Exception:  # noqa: BLE001 - extend from now; never grant LESS time than paid for
                start = now
        period_end = BillingLifecycle.add_billing_period(start, billing_interval).isoformat()
        sb.table("profiles").update({
            "payment_provider": provider,
            "next_billing_date": period_end,
            "subscription_status": "active",
            "cancel_at_period_end": False,
        }).eq("id", user_id).execute()
    except Exception as exc:  # noqa: BLE001
        logger.critical(
            "[BILLING] BILL-01: plan granted to %s but its period/provider could not be recorded "
            "(%s). Apply migration 037_profiles_billing_period_columns.sql; until then this "
            "plan will NOT expire.", user_id, type(exc).__name__,
        )


async def _apply_billing_entitlement(user_id: str, item_key: str, discount_applied: bool = False, metadata: Optional[dict] = None, provider: Optional[str] = None) -> None:
    """
    F-20: Writes billing state ONLY to Supabase profiles table.
    SQLite SubscriptionModel / InvoiceModel storage is retired.
    Supabase is the single source of truth for subscription_tier.
    
    Marketplace subscriptions (item_key format: marketplace_{library_id}) are handled
    separately - they update library_subscriptions table, not profiles.subscription_tier.
    """
    # Handle marketplace subscriptions separately
    if item_key.startswith("marketplace_"):
        library_id = item_key.replace("marketplace_", "")
        # Extract subscription_id from metadata if available for additional safety
        subscription_id = None
        # The settlement context the webhook puts on the metadata via
        # _razorpay_settlement_metadata (task 19.2). This is the ONE marketplace funnel — the
        # provider facts travel through it rather than through a second webhook path.
        provider = None
        provider_reference = None
        amount_minor = None
        currency = None
        confirmation_instant = None
        if isinstance(metadata, dict):
            subscription_id = metadata.get("subscription_id")
            provider = metadata.get("provider")
            provider_reference = metadata.get("provider_reference")
            amount_minor = metadata.get("amount_minor")
            currency = metadata.get("currency")
            confirmation_instant = _epoch_instant(metadata.get("confirmed_at_epoch"))
        await _apply_marketplace_entitlement(
            user_id,
            library_id,
            subscription_id,
            provider=provider,
            provider_reference=provider_reference,
            amount_minor=amount_minor,
            currency=currency,
            confirmation_instant=confirmation_instant,
        )
        return
    
    if item_key not in VALID_ITEM_KEYS:
        logger.error(f"Invalid billing entitlement requested: user={user_id} tier={item_key}")
        raise HTTPException(
            status_code=400,
            detail=f"Invalid billing item key: {item_key}"
        )
    
    # Get previous plan for notification
    previous_plan = None
    try:
        sb = _background_sb()
        resp = sb.table("profiles").select("subscription_tier").eq("id", user_id).execute()
        if resp.data:
            previous_plan = resp.data[0].get("subscription_tier")
    except Exception as e:
        logger.warning(f"Failed to get previous plan for user {user_id}: {e}")
    
    # The billing cycle the payment was for, as recorded on the gateway metadata by
    # `create_checkout_session`. Absent on every payment made before annual billing existed, and
    # absent is NOT the same as monthly — so the column is only written when the metadata actually
    # carries a value, leaving historic rows untouched rather than asserting a cycle for them.
    billing_interval = None
    if isinstance(metadata, dict):
        candidate = metadata.get("interval")
        if isinstance(candidate, str) and candidate.strip().lower() in ("month", "year"):
            billing_interval = candidate.strip().lower()

    try:
        sb = _background_sb()
        if item_key == "ml_addon":
            sb.rpc("increment_ml_addon", {"target_user_id": user_id}).execute()
            logger.info(f"ML addon applied atomically for user {user_id}")
        else:
            # THE TIER IS WRITTEN EVEN IF THE INTERVAL COLUMN DOES NOT EXIST YET.
            #
            # This is the most expensive write in the module: it runs AFTER the customer has been
            # charged, and if it raises, the webhook is retried into the same failure — money
            # captured, entitlement never granted. `billing_interval` arrives with migration
            # 017_plan_entitlements.sql, so a deploy that reaches a database which has not run it
            # would fail this UPDATE on an undefined column and take the tier down with it.
            #
            # So the interval is written on a best-effort basis and the TIER is not allowed to
            # depend on it: on failure the update is retried with the tier alone. A subscriber whose
            # cycle could not be recorded still gets the plan they paid for, and the skew is logged
            # with the migration named.
            update: dict = {"subscription_tier": item_key}
            if billing_interval:
                update["billing_interval"] = billing_interval
            try:
                sb.table("profiles").update(update).eq("id", user_id).execute()
            except Exception as interval_err:
                if "billing_interval" not in update:
                    raise
                logger.warning(
                    "Profile update carrying billing_interval failed for %s (%s); retrying with "
                    "the subscription tier alone. Apply migration "
                    "017_plan_entitlements.sql to record the billing cycle.",
                    user_id,
                    interval_err,
                )
                billing_interval = None
                sb.table("profiles").update(
                    {"subscription_tier": item_key}
                ).eq("id", user_id).execute()
            logger.info(
                f"Subscription tier updated for user {user_id}: tier={item_key} "
                f"interval={billing_interval or 'unchanged'}"
            )
            _record_plan_period(sb, user_id, item_key, previous_plan, billing_interval, provider)

    except Exception as e:
        logger.error(f"Failed to update Supabase profile for user {user_id}: {e}")
        raise

    # BILL-06. `available_discounts` was read and applied to the charge at checkout but
    # never decremented anywhere - a one-time discount, once granted, applied to every
    # future checkout forever. Decremented HERE, on confirmed payment (never at checkout
    # session creation, where a customer who abandons the session would burn it for
    # nothing), through the atomic RPC migration 041 added - `UPDATE ... WHERE
    # available_discounts > 0` in one statement, so two concurrent webhook deliveries for
    # the same user cannot both decrement past zero. A failure here (including "nothing
    # was available to decrement") is logged and swallowed rather than raised: the
    # customer has already paid and the entitlement above is already granted, so refusing
    # the whole request over an accounting side-effect would be the worse outcome by far.
    if discount_applied:
        try:
            sb.rpc("decrement_available_discount", {"target_user_id": user_id}).execute()
        except Exception as discount_err:
            logger.warning(
                "Could not decrement available_discounts for user %s after a discounted "
                "checkout (%s); the entitlement was still granted.",
                user_id,
                discount_err,
            )

    # Invalidate profile cache so the new tier takes effect immediately (FIX N4)
    await invalidate_profile_cache(user_id)

    # And the entitlement layer's own short-lived plan cache, for the same reason. Without this a
    # paid upgrade could be invisible to the gates for up to `_PLAN_CACHE_TTL` seconds — the trader
    # pays, the page shows the new plan, and the next create-strategy request is still refused
    # against the old limit. Both caches are dropped here because they are read by different
    # layers and neither can invalidate the other.
    try:
        from backend_app.core.subscription_dependencies import invalidate_plan_cache
        await invalidate_plan_cache(user_id)
        from backend_app.core.cache.redis_manager import redis_manager as _rm
        await _rm.delete(f"billing:entitlements:{user_id}")
    except Exception as cache_err:
        logger.debug(f"[BILLING] Entitlement cache invalidation error: {cache_err}")
    
    # Realtime sync: broadcast to WebSocket
    await RealtimeSync.sync_subscription_change(
        user_id,
        "subscription_updated",
        {
            "item_key": item_key,
            "previous_plan": previous_plan,
            "new_plan": item_key if item_key != "ml_addon" else previous_plan,
            "discount_applied": discount_applied,
        }
    )

    try:
        from backend_app.core.notification_dispatcher import dispatch_user_notification
        await dispatch_user_notification(
            user_id=user_id,
            event_type="subscription_updated",
            category="billing",
            severity="info",
            title=f"Plan Updated: {item_key.upper()}",
            message=f"Your subscription plan has been upgraded to {item_key.upper()}.",
            metadata={"item_key": item_key, "previous_plan": previous_plan, "idempotency_key": f"billing_plan:{user_id}:{item_key}"},
        )
    except Exception as notif_err:
        logger.debug(f"[BILLING] Notification dispatch error: {notif_err}")


class RazorpayOrderMismatch(Exception):
    """The captured payment does not match the server-created order it claims to pay for."""


async def _fetch_razorpay_order(order_id: str) -> dict:
    """Fetch an order from Razorpay with the server's API credentials (patchable seam)."""
    import asyncio

    import razorpay

    rzp = razorpay.Client(
        auth=(os.environ["RAZORPAY_KEY_ID"], os.environ["RAZORPAY_KEY_SECRET"])
    )
    return await asyncio.to_thread(rzp.order.fetch, order_id)


async def _fetch_razorpay_payment(payment_id: str) -> dict:
    """Fetch a payment from Razorpay with the server's API credentials (patchable seam)."""
    import razorpay

    rzp = razorpay.Client(
        auth=(os.environ["RAZORPAY_KEY_ID"], os.environ["RAZORPAY_KEY_SECRET"])
    )
    return await asyncio.to_thread(rzp.payment.fetch, payment_id)


async def _revoke_plan_for_refunded_razorpay_payment(payment_id: str) -> bool:
    """BILL-01: a FULLY refunded plan purchase no longer entitles the buyer.

    The purchase is found through the invoice row the capture wrote (not through refund-event
    metadata, which Razorpay does not reliably carry), the refund is confirmed against the
    gateway (status ``refunded`` / ``amount_refunded >= amount`` - a partial refund keeps the
    plan), and the downgrade is conditional on the buyer still being on the plan that payment
    bought, so a later upgrade is never undone by an old refund. Marketplace payments are
    handled by the settlement ledger and skipped here. Returns True when a plan was revoked.
    A gateway fetch failure propagates so the webhook is redelivered.
    """
    sb = _background_sb()
    rows = (sb.table("billing_invoices").select("user_id,plan")
            .eq("provider", "razorpay").eq("provider_payment_id", payment_id)
            .limit(1).execute().data or [])
    if not rows:
        return False
    user_id, plan = rows[0].get("user_id"), rows[0].get("plan")
    if not user_id or not plan or str(plan).startswith("marketplace_") or plan in ("free", "ml_addon"):
        return False
    payment = await _fetch_razorpay_payment(payment_id)
    amount, refunded = int(payment.get("amount") or 0), int(payment.get("amount_refunded") or 0)
    if not (payment.get("status") == "refunded" or (amount > 0 and refunded >= amount)):
        logger.info("[BILLING] BILL-01: refund of %s is partial (%s of %s); plan kept", payment_id, refunded, amount)
        return False
    res = (sb.table("profiles")
           .update({"subscription_tier": "free", "subscription_status": "expired", "cancel_at_period_end": False})
           .eq("id", user_id).eq("subscription_tier", plan).execute())
    if not res.data:
        return False
    await invalidate_profile_cache(user_id)
    try:
        from backend_app.core.subscription_dependencies import invalidate_plan_cache
        await invalidate_plan_cache(user_id)
    except Exception:  # noqa: BLE001
        pass
    logger.warning("[BILLING] BILL-01: plan %s revoked for user %s after full refund of %s", plan, user_id, payment_id)
    return True


async def _reconcile_razorpay_payment_with_order(payment: dict, claimed_notes: dict) -> dict:
    """SEC-02: take authorisation facts from the SERVER-CREATED order, never from payment notes.

    Standard Checkout lets the browser add or override ``notes`` on a payment, so
    ``payment.notes`` (user, item) is attacker-influenced. The order, by contrast, was created
    by ``create_checkout_session`` with the server's credentials. This returns the ORDER's notes
    after checking that the payment is for that order, in the same amount and currency, and that
    any notes the payment claims agree with the order's. Raises :class:`RazorpayOrderMismatch`
    when they do not (grant nothing). A failure to FETCH the order propagates so the webhook
    is retried rather than granting on unverified data.
    """
    order_id = payment.get("order_id")
    if not order_id:
        raise RazorpayOrderMismatch("payment carries no order_id")
    order = await _fetch_razorpay_order(str(order_id))
    if str(order.get("id") or order_id) != str(order_id):
        raise RazorpayOrderMismatch("fetched order id differs from the payment's order_id")
    if int(order.get("amount") or -1) != int(payment.get("amount") or -2):
        raise RazorpayOrderMismatch(
            f"payment amount {payment.get('amount')} != order amount {order.get('amount')}"
        )
    if str(order.get("currency") or "").upper() != str(payment.get("currency") or "").upper():
        raise RazorpayOrderMismatch("payment currency differs from the order's")
    order_notes = dict(order.get("notes") or {})
    order_user = order_notes.get("user_id")
    order_item = order_notes.get("item") or order_notes.get("item_key")
    if not order_user or not order_item:
        raise RazorpayOrderMismatch("order carries no user_id/item to authorise against")
    claimed_item = (claimed_notes or {}).get("item") or (claimed_notes or {}).get("item_key")
    if str((claimed_notes or {}).get("user_id")) != str(order_user) or str(claimed_item) != str(order_item):
        raise RazorpayOrderMismatch("payment notes disagree with the server-created order")
    return order_notes


async def _process_razorpay_entitlement(user_id: str, item_key: str, discount_applied: bool = False, metadata: dict = None) -> None:
    await _apply_billing_entitlement(user_id, item_key, discount_applied, metadata or {}, provider="razorpay")
    logger.info(f"Razorpay: Processed '{item_key}' for user {user_id} (Discount: {discount_applied})")


# ══════════════════════════════════════════════════════════════════════════════════════
# THE TRIAL AND THE RECURRING MANDATE (BILL-TRIAL-01)
# ══════════════════════════════════════════════════════════════════════════════════════
#
# The one-time ORDER path above and the SUBSCRIPTION path below both end at
# `_apply_billing_entitlement`, which stays the single writer of `profiles.subscription_tier`.
# What differs is who owns the PERIOD:
#
#   one-time order  ->  this platform owns it: `profiles.next_billing_date`, swept hourly by
#                       `core.plan_expiry`.
#   subscription    ->  the GATEWAY owns it: Razorpay holds the schedule and emits
#                       `subscription.charged` each cycle. `profiles.next_billing_date` is
#                       still written, as a DISCLOSURE of when the next debit falls due, but it
#                       is not what lapses the plan -- `core.plan_expiry` and
#                       `subscription_dependencies._one_time_period_has_lapsed` both skip rows
#                       carrying a `gateway_subscription_id`, because a subscription whose
#                       webhook is a few hours late must not be downgraded out from under a
#                       customer whose card was charged on time.
#
# This is why `gateway_subscription_id` is denormalised onto `profiles` rather than being read
# from `billing_subscriptions`: the decision above is made on EVERY gated request, and it has to
# be answerable from the single profile row that read already fetches.


#: Trial refusal codes. Stable strings -- the frontend branches on these to choose between
#: "Start your 10-day trial" and the plain upgrade CTA, so they are part of the API contract.
TRIAL_INELIGIBLE_ALREADY_USED = "TRIAL_ALREADY_USED"
TRIAL_INELIGIBLE_SUBSCRIPTION_LIVE = "SUBSCRIPTION_ALREADY_ACTIVE"
TRIAL_INELIGIBLE_PLAN = "PLAN_NOT_TRIAL_ELIGIBLE"
TRIAL_INELIGIBLE_UNREADABLE = "TRIAL_ELIGIBILITY_UNREADABLE"


async def _trial_eligibility(sb: Any, user_id: str) -> Dict[str, Any]:
    """Whether this account may take a trial, and if not, WHY in a code a client can branch on.

    FAILS CLOSED, AND THE REASON IS NOT SYMMETRIC WITH THE REST OF THE ENTITLEMENT LAYER.
    ``get_plan_context`` fails closed because defaulting to Free would strip a paying customer.
    Here the unreadable case denies a TRIAL, which costs the customer nothing they had: they can
    still buy the plan outright through the one-time path, which is the fallback
    ``create_checkout_session`` takes. Granting a trial on an unreadable eligibility is the
    expensive direction -- it is how one account registers a second mandate, or takes a second
    discounted trial, neither of which is reversible once the gateway has the instruction.

    This is a PRE-CHECK, not the guarantee. Two concurrent checkouts both read "eligible" and
    both proceed; ``uq_billing_subscriptions_one_trial_per_user`` and
    ``uq_billing_subscriptions_one_live_per_user`` (migration 083) are what actually stop the
    second one, inside the database, before the gateway is called. See
    ``razorpay_subscriptions.create_trial_subscription``, which treats an insert failure there as
    exactly that rule firing.
    """
    try:
        query = (
            sb.table("profiles")
            .select("trial_consumed,gateway_subscription_id,subscription_tier,subscription_status")
            .eq("id", user_id)
            .limit(1)
            .execute()
        )
        resp = await query if inspect.isawaitable(query) else query
        rows = getattr(resp, "data", None) or []
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "[TRIAL] Eligibility unreadable for %s (%s); denying the trial and leaving the "
            "ordinary checkout available.", user_id, exc,
        )
        return {
            "eligible": False,
            "reason": TRIAL_INELIGIBLE_UNREADABLE,
            "message": (
                "Your trial eligibility could not be checked just now. You can still subscribe "
                "directly, or try again in a moment."
            ),
        }

    row = rows[0] if rows else {}
    if bool(row.get("trial_consumed")):
        return {
            "eligible": False,
            "reason": TRIAL_INELIGIBLE_ALREADY_USED,
            "message": (
                f"This account has already used its {TRIAL_DAYS}-day trial. One trial per "
                f"account."
            ),
        }
    if row.get("gateway_subscription_id"):
        return {
            "eligible": False,
            "reason": TRIAL_INELIGIBLE_SUBSCRIPTION_LIVE,
            "message": (
                "There is already an active subscription on this account. Cancel it before "
                "starting a new one."
            ),
        }
    return {"eligible": True, "reason": None, "message": None}


def _subscription_row(sb: Any, subscription_id: str) -> Optional[Dict[str, Any]]:
    """The local ledger row for a gateway subscription id, or ``None``.

    THIS IS THE AUTHORISATION LOOKUP FOR EVERY RECURRING WEBHOOK, and it is the recurring
    counterpart of ``_reconcile_razorpay_payment_with_order``. On the one-time path the
    authorisation facts come from the SERVER-CREATED order, fetched from Razorpay, because a
    Standard Checkout payment's ``notes`` are attacker-influenced. Here they come from the row
    this server wrote when it created the subscription, which is strictly stronger: it needs no
    round trip, and a subscription id this platform never created has no row at all.

    ``None`` therefore means "refuse", and the caller must treat it that way. It is not an
    error to log and continue past: granting a tier from a subscription id we cannot place would
    let anyone who can forge a webhook body name their own plan.
    """
    try:
        rows = (
            sb.table("billing_subscriptions")
            .select(
                "id,user_id,plan_key,billing_interval,currency,renewal_amount_minor,"
                "is_trial,trial_amount_minor,trial_end,state,gateway_subscription_id,"
                "gateway_plan_id"
            )
            .eq("gateway", "razorpay")
            .eq("gateway_subscription_id", subscription_id)
            .limit(1)
            .execute()
        ).data or []
    except Exception as exc:  # noqa: BLE001
        # Returning None makes the caller refuse, so Razorpay retries and nothing is granted on
        # an unreadable authorisation record.
        logger.critical(
            "[TRIAL] billing_subscriptions is unreadable while resolving Razorpay subscription "
            "%s (%s: %s). The event is REFUSED rather than applied -- apply migration "
            "083_bill_trial01_trial_autopay_subscriptions.sql if the table is absent. Until "
            "this read works, recurring charges are collected with no entitlement granted.",
            subscription_id, type(exc).__name__, exc,
        )
        return None
    return rows[0] if rows else None


def _update_subscription_row(sb: Any, subscription_id: str, patch: Dict[str, Any]) -> None:
    """Advance the local subscription ledger. Best effort, logged loudly on failure.

    Best effort because every caller has already done the thing that matters -- granted the
    entitlement the customer paid for, or withdrawn the mandate. Raising here would make the
    webhook non-2xx, Razorpay would redeliver, and the grant would run again. On the trial path
    that is the difference between a stale ``state`` column and a second trial charge.
    """
    try:
        patch = {**patch, "updated_at": datetime.now(timezone.utc).isoformat()}
        (
            sb.table("billing_subscriptions")
            .update(patch)
            .eq("gateway", "razorpay")
            .eq("gateway_subscription_id", subscription_id)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        logger.error(
            "[TRIAL] Could not update billing_subscriptions for %s with %r (%s: %s). The "
            "entitlement side of this event already applied; only the ledger state is stale.",
            subscription_id, sorted(patch), type(exc).__name__, exc,
        )


async def _apply_subscription_entitlement(
    sb: Any,
    row: Dict[str, Any],
    subscription_id: str,
    *,
    status: str,
    period_end: Optional[datetime],
    autopay_state: str,
    trial_end: Optional[datetime] = None,
) -> None:
    """Grant the plan a gateway subscription entitles, and record the mandate state.

    Routes the tier write through ``_apply_billing_entitlement`` -- the single writer -- so the
    cache invalidation, the realtime broadcast and the notification all happen exactly as they
    do for a one-time purchase, and there is still only one function in this module that can
    change a plan.

    THE SECOND UPDATE EXISTS BECAUSE ``_record_plan_period`` IS THE ONE-TIME MODEL.
    That helper writes ``next_billing_date = now + 1 period`` and ``subscription_status =
    'active'``, which is right for an order that bought one period and wrong here in two ways:
    the period belongs to the gateway, and during a trial the status is ``trialing``, not
    ``active``. So the subscription columns are written AFTER it, deliberately overwriting those
    two fields with the gateway's own facts. The alternative -- teaching ``_record_plan_period``
    about subscriptions -- would put a branch on provider shape inside the function whose
    docstring explains at length why its last such branch was removed.
    """
    user_id = str(row["user_id"])
    plan_key = str(row["plan_key"])

    await _apply_billing_entitlement(
        user_id,
        plan_key,
        discount_applied=False,
        metadata={"interval": row.get("billing_interval"), "subscription_id": subscription_id},
        provider="razorpay",
    )

    patch: Dict[str, Any] = {
        "payment_provider": "razorpay",
        "subscription_status": status,
        "cancel_at_period_end": False,
        "gateway_subscription_id": subscription_id,
        "autopay_state": autopay_state,
    }
    if period_end is not None:
        patch["next_billing_date"] = period_end.isoformat()
    if trial_end is not None:
        patch["trial_end_date"] = trial_end.isoformat()
        patch["trial_started_at"] = datetime.now(timezone.utc).isoformat()
        # Set at the moment the trial is GRANTED, not at checkout. A checkout that was never
        # authenticated must not burn the account's one trial -- the customer got nothing, and
        # charging them an opportunity cost for a payment page they closed would be indefensible.
        patch["trial_consumed"] = True

    try:
        sb.table("profiles").update(patch).eq("id", user_id).execute()
    except Exception as exc:  # noqa: BLE001
        # CRITICAL and NOT raised, for the reason `_record_plan_period` gives: the tier is
        # already granted and the customer already charged, so turning this into a failed
        # webhook would have Razorpay redeliver into a second grant. What is lost is the
        # DISCLOSURE columns -- the trial end date and the next debit date the billing page
        # shows -- so the customer may not see when they will be charged. Everything needed to
        # repair the row is in this line.
        logger.critical(
            "[TRIAL] Plan %s granted to %s from subscription %s, but the subscription columns "
            "could not be recorded (%s: %s). status=%s autopay=%s next_billing=%s trial_end=%s. "
            "The customer may not be shown their next debit date. Apply migration 083 if these "
            "columns are absent.",
            plan_key, user_id, subscription_id, type(exc).__name__, exc, status, autopay_state,
            period_end.isoformat() if period_end else None,
            trial_end.isoformat() if trial_end else None,
        )

    await invalidate_profile_cache(user_id)
    try:
        from backend_app.core.subscription_dependencies import invalidate_plan_cache

        await invalidate_plan_cache(user_id)
        await redis_manager.delete(f"billing:entitlements:{user_id}")
    except Exception as cache_err:  # noqa: BLE001
        logger.debug("[TRIAL] cache invalidation error: %s", cache_err)


def rzp_subs_map_state(gateway_status: Any) -> Optional[str]:
    """Razorpay's subscription status -> this platform's state. Thin re-export.

    Named rather than imported inline so the webhook handler reads as one flow. The mapping and
    the reasoning behind it live in ``core.razorpay_subscriptions._STATE_MAP``; duplicating the
    table here is exactly the kind of second catalogue this codebase keeps refusing to create.
    """
    from backend_app.core.razorpay_subscriptions import map_state

    return map_state(gateway_status)


def _format_minor(amount_minor: Any, currency: Any) -> str:
    """``(99900, "INR")`` -> ``"₹999.00"``, for a sentence a customer reads.

    Used in the trial notification, which must state the exact figure that will be debited.
    Falls back to ``"<code> <major>"`` when no symbol is known, and to a plain description when
    the amount cannot be read at all -- "your plan price" is honest, while a fabricated figure in
    a pre-debit notice would be worse than no figure.

    Every chargeable currency is two-decimal (``fx_service.DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES``
    excludes the others precisely so arithmetic like this is safe), so the divisor is 100 rather
    than a per-currency exponent lookup.
    """
    try:
        minor = int(amount_minor)
    except (TypeError, ValueError):
        return "your plan price"
    if minor <= 0:
        return "your plan price"
    code = str(currency or PRICE_BASE_CURRENCY).strip().upper()
    major = Decimal(minor) / Decimal(100)
    try:
        from backend_app.core.fx_service import FXService

        symbol = FXService.get_currency_symbol(code)
    except Exception:  # noqa: BLE001 - a missing symbol must not break a notification
        symbol = ""
    return f"{symbol}{major:.2f}" if symbol else f"{code} {major:.2f}"


async def _record_subscription_invoice(
    user_id: str,
    subscription_id: str,
    plan_key: str,
    payment_id: Optional[str],
    amount_minor: Any,
    currency: str,
    kind: str,
) -> None:
    """File a ``billing_invoices`` row for a subscription charge.

    SAME FAILURE POLICY AS THE ONE-TIME INVOICE WRITE, and for the same reasons (BILL-07):

    * A unique violation is SUCCESS. ``uq_billing_invoices_provider_payment`` means a previous
      delivery of this event already filed the row; the desired end state is reached.
    * Any other failure is CRITICAL and is NOT raised. Raising would return non-2xx, Razorpay
      would redeliver, and ``_apply_subscription_entitlement`` would run again -- which on the
      charge path extends the paid period a second time for one payment. A lost ledger row is
      recoverable from this log line; a doubled entitlement is not.

    ``provider_payment_id`` is NULL rather than ``""`` when the event carries no payment id, for
    the reason migration 070 records: the empty string is a real value that identifies nothing,
    satisfies the unique index, and so would let the first id-less charge block every later one.
    """
    code = str(currency or PRICE_BASE_CURRENCY).strip().upper()
    amount = _amount_in_declared_currency(amount_minor, code)
    try:
        sb_inv = _background_sb()
        sb_inv.table("billing_invoices").insert(
            {
                "user_id": user_id,
                "provider": "razorpay",
                "provider_payment_id": payment_id or None,
                "gateway_subscription_id": subscription_id,
                "kind": kind,
                "amount": str(amount) if amount is not None else None,
                # MC-04's rule, unchanged: the per-currency columns are set only when they
                # describe this charge. Zero USD is a true statement about a non-USD capture.
                "amount_usd": str(amount) if code == "USD" and amount is not None else 0,
                "amount_inr": str(amount) if code == "INR" and amount is not None else None,
                "currency": code,
                "status": "paid",
                "plan": plan_key,
                "created_at": datetime.now(timezone.utc).isoformat(),
            }
        ).execute()
    except Exception as inv_err:  # noqa: BLE001
        if _is_duplicate_invoice(inv_err):
            logger.info(
                "[TRIAL] BILL-07: invoice for razorpay payment %s (subscription %s) already on "
                "file; redelivery de-duplicated.", payment_id, subscription_id,
            )
            return
        logger.critical(
            "[TRIAL] BILL-07: invoice NOT recorded for razorpay subscription %s "
            "(user=%s plan=%s kind=%s payment=%s amount=%s currency=%s status=paid): %s: %s. "
            "The charge and the entitlement both stand. Reconcile by inserting this row "
            "manually; every field needed is in this line. If the failure names `kind` or "
            "`gateway_subscription_id`, apply migration 083.",
            subscription_id, user_id, plan_key, kind, payment_id,
            amount if amount is not None else "unreadable", code,
            type(inv_err).__name__, inv_err,
        )


# ── Pricing table ────────────────────────────────────────────────────────
# Pricing now managed by SubscriptionEngine
# Deprecated PRICES dict removed - all pricing now comes from SubscriptionEngine.get_plan_config().pricing


# ── GET /api/billing/plans ───────────────────────────────────────────────
@router.get("/plans")
async def get_plans(
    request: Request,
    currency: Optional[str] = Query(None, description="Optional manual currency code override (e.g. USD, INR, EUR, GBP, JPY)")
):
    """
    Get all available plans with server-authoritative country detection and FX-localized pricing.
    No rate limiting - public endpoint.
    """
    from backend_app.core.pricing_service import PricingService
    
    pricing_context = await PricingService.determine_pricing_context(
        user_id=None,
        supabase=None,
        request=request,
        currency_override=currency,
    )
    
    return await PricingService.get_localized_plans(pricing_context)

# ── GET /api/billing/entitlements ───────────────────────────────────────────
@router.get("/entitlements")
@limiter.limit("60/minute")
async def get_entitlements(
  request: Request,
  user: dict = Depends(get_current_user),
  supabase: Any = Depends(get_request_supabase),
):
    """Get user's current entitlements."""
    try:
        cache_key = f"billing:entitlements:{user['id']}"
        try:
            from backend_app.core.cache.redis_manager import redis_manager
            cached = await redis_manager.get(cache_key)
            if cached:
                import json
                return json.loads(cached)
        except Exception as cache_err:
            logger.debug(f"Billing entitlements cache read error: {cache_err}")

        from backend_app.core.subscription_dependencies import get_user_entitlements
        
        entitlements = await get_user_entitlements(user, supabase)
        
        # ── Fetch real subscription lifecycle state from Supabase profiles ──
        subscription_status = "active"
        renewal_date = None
        cancel_at_period_end = False
        billing_interval = None
        # Widest column set first, then the set that predates migration 017. `billing_interval`
        # arrives with that migration, and PostgREST fails the WHOLE select on an undefined column
        # — so asking for it against an un-migrated database would lose the subscription status,
        # the renewal date and the cancellation flag along with it, and this page would report
        # defaults for all three. Degrading by column keeps the three real fields readable.
        # BILL-TRIAL-01 adds the trial/mandate columns to the WIDEST set only. They arrive with
        # migration 083, and the existing degrade-by-column ladder is exactly the mechanism that
        # keeps this endpoint working against a database that has not run it: the widest select
        # fails on the undefined column, the next one down omits them, and the page renders
        # without a trial panel instead of 500ing. That is why they go at the top of the ladder
        # rather than being appended to every row.
        trial_end_date = None
        autopay_state = None
        gateway_subscription_id = None
        trial_consumed = False
        for _columns in (
            "subscription_status,next_billing_date,cancel_at_period_end,billing_interval,"
            "trial_end_date,autopay_state,gateway_subscription_id,trial_consumed",
            "subscription_status,next_billing_date,cancel_at_period_end,billing_interval",
            "subscription_status,next_billing_date,cancel_at_period_end",
        ):
            try:
                if not supabase:
                    break
                profile_res = supabase.table("profiles").select(_columns).eq(
                    "id", user["id"]
                ).execute()
                profile_resp = await profile_res if inspect.isawaitable(profile_res) else profile_res
                if profile_resp and profile_resp.data:
                    row = profile_resp.data[0]
                    subscription_status = row.get("subscription_status") or "active"
                    renewal_date = row.get("next_billing_date")
                    cancel_at_period_end = bool(row.get("cancel_at_period_end", False))
                    billing_interval = row.get("billing_interval")
                    trial_end_date = row.get("trial_end_date")
                    autopay_state = row.get("autopay_state")
                    gateway_subscription_id = row.get("gateway_subscription_id")
                    trial_consumed = bool(row.get("trial_consumed", False))
                break
            except Exception as _profile_err:
                logger.debug(
                    f"Could not read lifecycle profile fields for {user['id']} "
                    f"with columns {_columns!r}: {_profile_err}"
                )

        from backend_app.core.subscription_engine import (
            CREATOR_REVENUE_SHARE_PERCENT,
            METERED_RESOURCES,
            SubscriptionEngine as _SE,
            usage_period,
        )
        from backend_app.core.subscription_dependencies import (
            GATEABLE_FEATURES,
            build_feature_refusal,
            build_quota_refusal,
        )
        plan_config = _SE.get_plan_config(entitlements.plan)

        # ── The refusal copy for everything this account cannot currently do ──
        #
        # WHY THE COPY TRAVELS WITH THE ENTITLEMENTS RATHER THAN BEING COMPOSED IN THE BROWSER
        # -----------------------------------------------------------------------------------
        # A locked feature panel and an at-capacity prompt need three sentences each: what is
        # locked, what unlocks it, and what the button says. Composed in the frontend, those
        # sentences need a local copy of the plan ladder AND of the price list to compose them
        # from — and a bundle built before a price changed would then quote the old figure in an
        # upgrade button that charges the new one.
        #
        # So the server sends the same `EntitlementRefusal` payloads its 403s carry. The UI renders
        # them. One price list, and it is the one that takes the payment.
        #
        # Both blocks are pure computation over data already in hand (the plan, and the usage
        # figures collected above), so this costs no extra read.
        locked_features = {
            feature: build_feature_refusal(feature, entitlements.plan).as_detail()
            for feature in GATEABLE_FEATURES
            if feature not in entitlements.features
        }

        # Only resources whose MEASURED usage has reached the limit. A resource whose figure could
        # not be read is absent rather than assumed exhausted — showing an upgrade prompt for
        # capacity a trader still has would be fabricated scarcity.
        limit_refusals = {}
        for _resource, _limit in entitlements.quotas.items():
            if _SE.is_unlimited(_limit):
                continue
            _used = entitlements.usage.get(_resource)
            if isinstance(_used, int) and _used >= _limit:
                limit_refusals[_resource] = build_quota_refusal(
                    _resource, entitlements.plan, _used, _limit
                ).as_detail()

        # ── BILL-TRIAL-01: what the mandate will actually debit, and when ──
        #
        # Read from `billing_subscriptions.renewal_amount_minor`, recorded when the subscription
        # was created, rather than recomputed from the catalogue. Three reasons, the third
        # being the one that matters:
        #
        #   * The catalogue price can CHANGE after a customer subscribes. Their mandate still
        #     debits the figure their gateway plan was created with (a Razorpay Plan amount is
        #     immutable), so quoting today's catalogue price would show an amount they will not
        #     be charged.
        #   * For a currency the catalogue does not publish, the figure is an FX conversion made
        #     at checkout time. Re-converting now would produce a different number.
        #   * It is the number the customer is about to be debited, and the one place it is
        #     authoritative is the row the charge will be taken against.
        #
        # Only read when there IS a gateway subscription, so this costs nothing for the
        # one-time-order and free populations. Failure is null, not a guess: `resolveTrialState`
        # renders no trial panel at all without an amount, which is the correct refusal -- a
        # trial must never be described without the charge that follows it.
        next_charge_amount_minor = None
        next_charge_currency = None
        if gateway_subscription_id and supabase:
            try:
                sub_res = (
                    supabase.table("billing_subscriptions")
                    .select("renewal_amount_minor,currency")
                    .eq("gateway_subscription_id", gateway_subscription_id)
                    .limit(1)
                    .execute()
                )
                sub_resp = await sub_res if inspect.isawaitable(sub_res) else sub_res
                if sub_resp and sub_resp.data:
                    next_charge_amount_minor = sub_resp.data[0].get("renewal_amount_minor")
                    next_charge_currency = sub_resp.data[0].get("currency")
            except Exception as sub_err:  # noqa: BLE001
                logger.warning(
                    "[TRIAL] Could not read the renewal amount for %s (subscription %s): %s. "
                    "The billing page will not show a trial panel, which is correct: it must "
                    "not describe a trial without the charge that follows it.",
                    user["id"], gateway_subscription_id, sub_err,
                )

        # ── BILL-TRIAL-01: the trial countdown, computed on the SERVER's clock ──
        #
        # `trial_days_remaining` IS COMPUTED HERE AND NOT IN THE BROWSER. A countdown derived in
        # the client is derived against the client's clock, which a trader can set -- and the
        # number it produces is the one telling them how long they have to cancel before being
        # charged. It also has to agree with the date the gateway will actually debit on. One
        # clock, the server's, so the two cannot disagree.
        from backend_app.core.billing_lifecycle import BillingLifecycle as _BL

        is_trialing = _BL.is_in_trial(subscription_status, trial_end_date)
        trial_days_remaining = None
        if trial_end_date:
            try:
                _end = datetime.fromisoformat(str(trial_end_date).replace("Z", "+00:00"))
                if _end.tzinfo is None:
                    _end = _end.replace(tzinfo=timezone.utc)
                _seconds = int((_end - datetime.now(timezone.utc)).total_seconds())
                # CEILING, not floor: with 18 hours left a trader has "1 day", not "0 days".
                # Rounding down would tell someone their last day is already over while they
                # can still cancel -- the one direction this number must never err in, because
                # the number is what they decide against. `-(-a // b)` is integer ceiling.
                trial_days_remaining = max(0, -(-_seconds // 86400))
            except ValueError:
                # Null rather than a guess. The UI renders the absence; a fabricated countdown
                # on a page about an imminent charge would be worse than no countdown.
                trial_days_remaining = None

        res_data = {
            "plan": entitlements.plan,
            "features": entitlements.features,
            "quotas": entitlements.quotas,
            "usage": entitlements.usage,
            "subscription_status": subscription_status,
            "renewal_date": renewal_date,
            "cancel_at_period_end": cancel_at_period_end,
            # ── The trial and the mandate (BILL-TRIAL-01) ──
            #
            # `is_trialing` and `next_charge_amount_minor` travel together on purpose: a surface
            # that renders the trial badge without the amount is the dark pattern this feature
            # is shaped against. See `SubscriptionEngine.trial_terms` and `lib/trialState.js`.
            "is_trialing": is_trialing,
            "trial_end_date": trial_end_date,
            "trial_days_remaining": trial_days_remaining,
            "trial_consumed": trial_consumed,
            "next_charge_amount_minor": next_charge_amount_minor,
            "next_charge_currency": next_charge_currency,
            # Whether a standing debit instruction exists at the gateway. Distinct from
            # `subscription_status`: a subscription can be `active` with a `halted` mandate
            # after repeated debit failures, and the customer has to be told which.
            "autopay_state": autopay_state,
            "autopay_active": bool(gateway_subscription_id) and autopay_state not in (
                "cancelled", "completed", None,
            ),
            # Lets the UI tell a gateway subscriber (whose period Razorpay owns, and whose
            # cancellation is terminal) from a one-time-order subscriber. Deliberately a
            # BOOLEAN, not the id: the id is a gateway handle with no use in the browser, and
            # shipping it would put a payment-system identifier in a page the customer can
            # screenshot into a support ticket.
            "has_gateway_subscription": bool(gateway_subscription_id),
            # ── The ladder, so no client has to hold a plan table of its own ──
            "tier": entitlements.tier,
            "display_name": entitlements.display_name,
            "billing_interval": billing_interval,
            "upgrade_to": plan_config.upgrade_to if plan_config else None,
            "is_custom_priced": bool(plan_config.is_custom_priced) if plan_config else False,
            "creator_revenue_share_percent": (
                plan_config.creator_revenue_share_percent if plan_config else 0
            ),
            "platform_revenue_share_percent": (
                (100 - CREATOR_REVENUE_SHARE_PERCENT)
                if plan_config and plan_config.creator_revenue_share_percent
                else 0
            ),
            # Which figures are a monthly allowance rather than a live count, so a client can
            # label "342 / 500 this month" correctly instead of implying a lifetime total.
            "metered_resources": list(METERED_RESOURCES),
            "usage_period": usage_period(),
            # Resources whose figure could NOT be read, each with the reason. A client renders the
            # reason; it must not substitute a zero, because `0 / 10` is a claim and an unread
            # figure is not one.
            "usage_unavailable": entitlements.usage_unavailable,
            # After a downgrade an account can hold more than its plan allows. The data is
            # preserved and this is how the UI is told to say so.
            "over_capacity": entitlements.over_capacity,
            # The server's own refusal copy for every capability this plan lacks, and for every
            # allowance it has exhausted. Same payloads the 403s carry, so a locked panel and the
            # eventual refusal say the same words.
            "locked_features": locked_features,
            "limit_refusals": limit_refusals,
        }

        try:
            from backend_app.core.cache.redis_manager import redis_manager
            import json
            await redis_manager.set(cache_key, json.dumps(res_data), ex=10)
        except Exception as cache_write_err:
            logger.debug(f"Billing entitlements cache write error: {cache_write_err}")

        return res_data
    # ── A DEPENDENCY DID NOT ANSWER. That is not the same thing as a defect. ──
    #
    # `get_plan_context` fails CLOSED in production: when the `profiles` read does not answer it
    # refuses rather than assuming Free, because assuming Free would silently strip a paying
    # customer of the capacity they bought. Correct — but it used to fall into the generic handler
    # below and leave the page saying `BILLING_ENTITLEMENTS_FAILED`, the same code a genuine bug
    # in this handler produces. A trader reporting that screenshot, and whoever picked up the
    # ticket, could not tell "we could not read your plan just now, try again" from "this endpoint
    # is broken" without reading the server log.
    #
    # So it answers 503 with its own code and a `Retry-After`. 503 rather than 500 because nothing
    # here is wrong: an upstream read was unavailable, the condition is transient, and the client's
    # own retry classification (`apiClient.ApiError.isRetryable`) is then telling the truth.
    #
    # Ordered BEFORE the catch-all because `except` clauses are tried in order and
    # `PlanVerificationUnavailable` is a `RuntimeError`, so the generic arm would otherwise swallow
    # it exactly as it did before.
    except PlanVerificationUnavailable as plan_unreadable:
        request_id = _correlation_id(request)
        logger.error(
            "[BILLING_ENTITLEMENTS_ENDPOINT] Plan verification unavailable: "
            "request_id=%s, user_id_truncated=%s, reason=%s",
            request_id,
            (user.get("id") or "missing")[:8],
            plan_unreadable,
        )
        raise HTTPException(
            status_code=503,
            detail={
                "error": "BILLING_PLAN_UNVERIFIABLE",
                "message": (
                    "Your subscription could not be read, so no entitlement was assumed. "
                    "Nothing about your plan has changed."
                ),
                "request_id": request_id,
            },
            # `Retry-After` only. The `X-Request-ID` RESPONSE header belongs to
            # `CorrelationIdMiddleware`, which sets it on every response; setting it here too
            # appended a second value and the client read back `id, id`.
            headers={"Retry-After": "5"},
        )
    except Exception as e:
        import traceback

        # Safe diagnostic logging - no sensitive data
        exc_type = type(e).__name__
        exc_module = type(e).__module__
        exc_message = str(e)

        # Get caller info
        frame = inspect.currentframe()
        caller_filename = frame.f_back.f_code.co_filename if frame.f_back else "unknown"
        caller_lineno = frame.f_back.f_lineno if frame.f_back else 0

        # THE REFERENCE ON THE TRADER'S SCREEN, IN THE LOG LINE THAT EXPLAINS IT.
        #
        # `apiClient` mints `req_<uuid4>` per request and sends it as `X-Request-ID`, and
        # `design/errorCopy.readSupportRef` prints it as the support reference. These log lines
        # did not record it, so the one identifier a trader can quote matched nothing on the
        # server and a report had to be correlated by guesswork over timestamps. `_correlation_id`
        # prefers that inbound header, so the value logged here IS the value on screen.
        request_id = _correlation_id(request)

        # Log comprehensive diagnostic info
        logger.error(
            f"[BILLING_ENTITLEMENTS_ENDPOINT] Exception details: "
            f"endpoint=/api/billing/entitlements, "
            f"request_id={request_id}, "
            f"exception_type={exc_type}, "
            f"exception_module={exc_module}, "
            f"exception_message={exc_message}, "
            f"caller_file={caller_filename}, "
            f"caller_line={caller_lineno}, "
            f"user_id_truncated={user['id'][:8] if user.get('id') else 'missing'}..."
        )

        # Log full traceback for debugging
        logger.error(
            f"[BILLING_ENTITLEMENTS_ENDPOINT] Full traceback (request_id={request_id}):\n"
            f"{traceback.format_exc()}"
        )

        raise HTTPException(
            status_code=500,
            detail={
                "error": "BILLING_ENTITLEMENTS_FAILED",
                "message": "Failed to fetch billing entitlements",
                "request_id": request_id,
            },
        )


# ── GET /api/billing/trial-eligibility ──────────────────────────────────
@router.get("/trial-eligibility")
@limiter.limit("30/minute")
async def get_trial_eligibility(
    request: Request,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    """Whether this account may still take the trial, and the terms if so.

    WHY A SEPARATE ENDPOINT WHEN `/entitlements` ALREADY CARRIES `trial_consumed`
    ----------------------------------------------------------------------------
    `/entitlements` is cached (deliberately -- it is read on every page) and answers "what can
    this account do". This answers "what is this account offered", which changes at a different
    moment: the instant a trial is authenticated. A stale cached `trial_consumed` would leave a
    trial CTA on screen for a customer who just used it, and pressing it would produce an
    ordinary charge where they expected the trial price.

    So this read is uncached and narrow. The pricing page uses `/plans` (which carries the
    per-plan `trial` terms, for an anonymous visitor who has no eligibility yet); the billing
    page and the upgrade prompts use this.

    `eligible_plans` is the CATALOGUE's answer, not a per-account one: it lists which plans can
    be trialled at all. Intersecting it with eligibility would conflate two different facts and
    leave a client unable to say "you have used your trial" about a plan that does offer one.
    """
    eligibility = await _trial_eligibility(supabase, user["id"])
    currency = (
        await _resolve_checkout_currency(supabase, user, request)
    ) or PRICE_BASE_CURRENCY
    return {
        **eligibility,
        "trial_days": TRIAL_DAYS,
        "eligible_plans": SubscriptionEngine.trial_eligible_plans(),
        # The floor charge in the currency this caller would be CHARGED in, so a CTA can quote
        # the figure the gateway will actually take. Resolved through the same path a checkout
        # takes, so the two cannot disagree.
        "trial_amount_minor": trial_price_minor(currency),
        "trial_currency": currency,
    }


async def _resolve_checkout_currency(
    supabase: Any, user: dict, request: Optional[Request] = None
) -> Optional[str]:
    """The currency this caller would be CHARGED in, or ``None`` when it cannot be resolved.

    Delegates to the same two services a checkout uses -- ``PricingService`` for the caller's
    display currency and ``FXService`` for which currency the gateway can actually take it in --
    so the figure quoted in a trial CTA is resolved by the same path that will charge it. A
    second, simpler rule here (such as "always INR") is how a customer gets quoted one rupee and
    debited one dollar.

    ``None`` on any failure rather than a default, so the caller substitutes the base currency
    explicitly and visibly instead of inheriting a guess from this function.
    """
    try:
        from backend_app.core.fx_service import FXService
        from backend_app.core.pricing_service import PricingService

        context = await PricingService.determine_pricing_context(
            user_id=user.get("id"), supabase=supabase, request=request
        )
        _, checkout_currency = FXService.resolve_checkout_provider_and_currency(
            context.get("currency") or PRICE_BASE_CURRENCY
        )
        return checkout_currency
    except Exception as exc:  # noqa: BLE001
        logger.debug("[TRIAL] Could not resolve the checkout currency: %s", exc)
        return None


# ── GET /api/billing/plan ────────────────────────────────────────────────
@router.get("/plan")
@limiter.limit("60/minute")
async def get_current_plan(
    request: Request,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    """Get user's current billing plan (alias for /api/billing/entitlements)."""
    return await get_entitlements(request, user, supabase)


# ── GET /api/billing/currency ────────────────────────────────────────────
@router.get("/currency")
@limiter.limit("60/minute")
async def get_currency(
  request: Request,
  user: dict = Depends(get_current_user),
  supabase: Any = Depends(get_request_supabase),
):
    """Get user's complete currency & country context (auto-detected from trusted IP or saved preference)."""
    cache_key = f"billing:currency_ctx:{user.get('id', '')}"
    try:
        from backend_app.core.cache.redis_manager import redis_manager
        cached = await redis_manager.get(cache_key)
        if cached:
            import json
            return json.loads(cached)
    except Exception:
        pass

    try:
        from backend_app.core.pricing_service import PricingService
        ctx = await PricingService.determine_pricing_context(user.get("id", ""), supabase, request)
        res = {
            "country": ctx["country"],
            "country_name": ctx["country_name"],
            "currency": ctx["currency"],
            "currency_symbol": ctx["currency_symbol"],
            "currency_source": ctx["currency_source"],
            "checkout_currency": ctx["checkout_currency"],
            "checkout_currency_symbol": ctx["checkout_currency_symbol"],
            "checkout_provider": ctx["checkout_provider"],
            "is_direct_checkout": ctx["is_direct_checkout"],
            "fx_rate": ctx["fx_rate"],
            "fx_rate_timestamp": ctx["fx_rate_timestamp"],
            "is_fallback": ctx["is_fallback"],
            "supported_currencies": PricingService.get_localized_plans.__globals__["FXService"].get_supported_display_currencies(),
        }
        try:
            from backend_app.core.cache.redis_manager import redis_manager
            import json
            await redis_manager.set(cache_key, json.dumps(res), ex=10)
        except Exception:
            pass
        return res
    except Exception as e:
        logger.warning(f"Failed to determine currency context for user {user.get('id')}: {e}")
        from datetime import datetime, timezone

        # The checkout half of this fallback is DERIVED, not restated. It used to hardcode
        # checkout_provider="stripe", checkout_currency="USD", is_direct_checkout=True, and
        # once Razorpay became the only gateway all three contradicted the live resolver:
        # resolve_checkout_provider_and_currency("USD") answers ("razorpay", "INR"), so a USD
        # viewer is charged in INR and the checkout is NOT direct.
        #
        # is_direct_checkout is the field Billing.jsx branches on to show the "you will be
        # charged in <currency>" conversion notice (showsCheckoutConversion tests
        # `is_direct_checkout === false`). Reporting True here suppressed that notice on the
        # one path where it was most needed: the buyer saw a USD figure and was never told
        # the charge lands in a different currency. This fallback fires on any failure in the
        # geo/FX/Redis context lookup, which is ordinary operation rather than a freak case.
        #
        # fx_service imports nothing but the standard library, so this import cannot fail for
        # any reason that could have produced the exception being handled, and both calls are
        # pure lookups over module constants.
        from backend_app.core.fx_service import FXService

        fallback_display_currency = "USD"
        checkout_provider, checkout_currency = FXService.resolve_checkout_provider_and_currency(
            fallback_display_currency
        )
        return {
            "country": "US",
            "country_name": "United States",
            "currency": fallback_display_currency,
            "currency_symbol": "$",
            "currency_source": "fallback",
            "checkout_currency": checkout_currency,
            "checkout_currency_symbol": FXService.get_currency_symbol(checkout_currency),
            "checkout_provider": checkout_provider,
            "is_direct_checkout": checkout_currency == fallback_display_currency,
            "fx_rate": 1.0,
            "fx_rate_timestamp": datetime.now(timezone.utc).isoformat(),
            "is_fallback": True,
            "supported_currencies": [],
        }


# ── POST /api/billing/currency ──────────────────────────────────────────────
@router.post("/currency")
@limiter.limit("10/minute")
async def set_currency(
  request: Request,
  body: Dict[str, str],
  user: dict = Depends(get_current_user),
  supabase: Any = Depends(get_request_supabase),
):
    """Set user's manual currency preference."""
    try:
        from backend_app.core.pricing_service import PricingService
        currency = body.get("currency", "USD")
        success = await PricingService.set_user_currency_preference(user["id"], currency, supabase)
        try:
            from backend_app.core.cache.redis_manager import redis_manager
            await redis_manager.delete(f"billing:currency_ctx:{user['id']}")
            await redis_manager.delete(f"billing:currency:{user['id']}")
        except Exception:
            pass
        if not success:
            return {"status": "ok", "currency": "USD", "warning": "Failed to persist preference"}
        return {"status": "ok", "currency": currency}
    except Exception as e:
        logger.warning(f"Failed to set currency preference: {e}")
        return {"status": "ok", "currency": "USD"}
    
    return {"status": "success", "currency": currency}


# ── GET /api/billing/invoices ───────────────────────────────────────────────
@router.get("/invoices")
@limiter.limit("60/minute")
async def get_invoices(
    request: Request,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    """Get invoice history from Supabase."""
    cache_key = f"billing:invoices:{user['id']}"
    try:
        from backend_app.core.cache.redis_manager import redis_manager
        cached = await redis_manager.get(cache_key)
        if cached:
            import json
            return json.loads(cached)
    except Exception:
        pass

    if not supabase:
        return []

    try:
        # BILL-HIST-01: `provider` and `provider_payment_id` were already being
        # SELECTed (via "*") and then dropped on the floor by the projection
        # below. They are the only provider metadata this schema persists on the
        # plan path, and they are what lets a user reconcile a charge against
        # their Razorpay statement or quote it to support. Projecting them costs
        # nothing -- the rows were already fetched.
        #
        # A row limit is applied because there was none: the endpoint returned a
        # user's entire billing history on every call, and `_revoke_plan_for_
        # refunded_razorpay_payment` shows these rows accumulate one per
        # payment. 200 is generous for a billing page and bounds the response.
        res = (
            supabase.table("billing_invoices")
            .select("*")
            .eq("user_id", user["id"])
            .order("created_at", desc=True)
            .limit(200)
            .execute()
        )
        resp = await res if inspect.isawaitable(res) else res
        invoices = []
        rows = resp.data if resp and hasattr(resp, "data") and resp.data else []
        for inv in rows:
            invoices.append({
                "id": inv.get("id"),
                "date": inv.get("created_at"),
                "amtUSD": inv.get("amount_usd", 0),
                "amtINR": inv.get("amount_inr", 0),
                # MC-05: the charge in the row's own `currency`, for every currency (the two
                # columns above only describe USD and INR rows). Null on a row written before
                # multi-currency, which then falls back to the column its currency selects.
                "amount": inv.get("amount") if inv.get("amount") not in (None, 0, "0", "0.00") else None,
                "status": inv.get("status", "unknown"),
                "currency": inv.get("currency", "USD"),
                # Provider metadata. Nullable on purpose: rows predating the
                # Razorpay migration carry neither, and a null is honest where
                # a fabricated "razorpay" would not be.
                "provider": inv.get("provider"),
                "providerPaymentId": inv.get("provider_payment_id"),
                "plan": inv.get("plan"),
            })
        try:
            from backend_app.core.cache.redis_manager import redis_manager
            import json
            await redis_manager.set(cache_key, json.dumps(invoices), ex=10)
        except Exception:
            pass
        return invoices
    except Exception as e:
        # Deliberately still not raising: a billing page that renders empty is
        # less harmful than one that 500s. But the previous version logged at
        # WARNING and was indistinguishable from "this user has no invoices",
        # so a read failure could hide indefinitely. ERROR + the exception type
        # makes it findable in CloudWatch.
        logger.error(
            "[BILLING] invoice history read FAILED for user %s: %s: %s",
            user["id"], type(e).__name__, e,
        )
        return []


@router.get("/payment-methods")
@limiter.limit("60/minute")
async def get_payment_methods(
    request: Request,
    user: dict = Depends(get_current_user),
    db: Session = Depends(get_payment_methods_db),
):
    cache_key = f"billing:payment_methods:{user['id']}"
    try:
        from backend_app.core.cache.redis_manager import redis_manager
        cached = await redis_manager.get(cache_key)
        if cached:
            import json
            return json.loads(cached)
    except Exception:
        pass

    methods = db.query(PaymentMethodModel).filter(PaymentMethodModel.user_id == user["id"]).all()
    res = []
    for m in methods:
        res.append({
            "id": m.id,
            "type": "card",
            "brand": m.brand,
            "last4": m.last4,
            "expiry_month": m.expiry_month,
            "expiry_year": m.expiry_year,
            "is_default": m.is_default
        })
    try:
        from backend_app.core.cache.redis_manager import redis_manager
        import json
        await redis_manager.set(cache_key, json.dumps(res), ex=10)
    except Exception:
        pass
    return res

@router.post("/checkout")
@limiter.limit("10/minute")
async def create_checkout_session(
  request: Request,
  body: CheckoutRequest,
  background_tasks: BackgroundTasks,
  user: dict = Depends(get_current_user),
  supabase: Any = Depends(get_request_supabase),
):
    """
    Generates a server-authoritative payment link with FX conversion.
    Server calculates the exact minor units and validates gateway capability.

    Razorpay is the only gateway, so there is no routing decision left — only a CHARGE
    CURRENCY decision. INR is charged directly. Every other supported currency (USD, EUR,
    GBP, JPY, CAD, …) is a DISPLAY currency: the quote is localised for presentation and the
    charge is taken in the INR base, which is why the response carries both
    ``checkout_currency`` and ``is_direct_checkout=False`` for those buyers.
    """
    from backend_app.core.fx_service import FXService
    from backend_app.core.pricing_service import PricingService

    item_key = "ml_addon" if body.is_addon else body.tier.value
    # Normalise a legacy alias (`pro_999`, `basic`, …) to the canonical plan id BEFORE anything
    # else, so the amount, the gateway metadata and the tier eventually written to
    # `profiles.subscription_tier` are all the same string. A legacy alias reaching the webhook as
    # the item_key is how a paid upgrade used to land on a plan whose price was never quoted.
    if not body.is_addon:
        item_key = SubscriptionEngine.migrate_plan_key(item_key)

    interval = body.interval.value if hasattr(body.interval, "value") else str(body.interval)
    is_annual = interval == "year"

    # Step 1: Resolve currency from body or user context
    requested_currency = (body.currency or "USD").strip().upper()

    # Step 2: Resolve the published price for the requested plan and interval.
    base_currency = PRICE_BASE_CURRENCY
    if body.is_addon:
        # The ML addon's own published price, in the same base currency as the plan list. It was
        # $3.00 against a USD base; ₹299 is that value point in the currency the catalogue now
        # publishes, and it converts for every other currency through the same path as a plan.
        from backend_app.core.subscription_engine import ML_ADDON_PRICE_MINOR
        published = dict(ML_ADDON_PRICE_MINOR)
        if is_annual:
            # The addon is a one-off purchase, not a subscription, so there is no annual form of
            # it. Refused rather than silently billed as monthly.
            raise HTTPException(400, "The ML addon is a one-time purchase and has no annual price.")
    else:
        plan_config = SubscriptionEngine.get_plan_config(item_key)
        if not plan_config:
            raise HTTPException(400, f"Invalid subscription tier: {item_key}")

        if plan_config.is_custom_priced:
            # The custom tier is quoted, not listed. Refusing here with its own message beats
            # falling through to "Cannot checkout for free tier", which names the wrong reason.
            raise HTTPException(
                400,
                {
                    "error": "PLAN_REQUIRES_SALES_CONTACT",
                    "message": (
                        f"{plan_config.name} is priced per agreement and cannot be purchased "
                        f"self-serve. Contact sales to arrange it."
                    ),
                },
            )

        published = dict(plan_config.pricing_annual if is_annual else plan_config.pricing)

    # Free plan cannot be checked out. Tested on the PUBLISHED base figure rather than on a USD
    # conversion of it: a zero price is zero in every currency, and consulting an exchange rate to
    # discover that is both pointless and a way for a rate failure to make the free tier
    # purchasable.
    if published.get(base_currency, 0) <= 0 and not body.is_addon:
        raise HTTPException(400, "Cannot checkout for free tier.")

    # Step 3: Server-Authoritative price resolution & minor-unit calculation.
    #
    # `localize_plan_price` charges the PUBLISHED figure for a currency the catalogue publishes
    # (₹499 is charged as 49900 paise, not as an FX conversion of $5) and converts only for a
    # currency it does not. Before this, the rupee amount the gateway was asked for was an
    # exchange-rate conversion of the dollar price and so disagreed with the published price list
    # — a trader saw ₹999 advertised and a different number in Razorpay Checkout.
    localized = await FXService.localize_plan_price(published, requested_currency, base_currency)
    checkout_currency = localized.checkout_currency
    provider = localized.checkout_provider
    amount = localized.checkout_amount_minor

    # Step 4: Check and apply discounts
    discount_applied = False
    try:
        if supabase:
            query_res = supabase.table("profiles").select("available_discounts").eq("id", user["id"]).execute()
            profile_res = await query_res if inspect.isawaitable(query_res) else query_res
            if profile_res.data and profile_res.data[0].get("available_discounts", 0) > 0:
                discount_applied = True
                amount = int(round(amount * 0.9))
    except Exception as e:
        logger.warning(f"Could not fetch available discounts for {user['id']}: {e}")

    if amount <= 0:
        raise HTTPException(400, "Calculated checkout amount must be greater than zero.")

    # ══════════════════════════════════════════════════════════════════════════════════
    # STEP 4b: THE TRIAL PATH (BILL-TRIAL-01)
    # ══════════════════════════════════════════════════════════════════════════════════
    #
    # A Razorpay SUBSCRIPTION rather than a one-time order: the gateway's minimum charge now,
    # the mandate armed now, and `amount` above debited every period from day TRIAL_DAYS.
    #
    # WHY INELIGIBILITY FALLS THROUGH TO THE ORDINARY CHECKOUT INSTEAD OF REFUSING
    # ----------------------------------------------------------------------------
    # The client asks for a trial; the server decides whether one is available. A customer who
    # has used their trial and presses a stale "Start trial" button wants the plan -- refusing
    # would make them hunt for a second button to buy the thing they just asked for. So the
    # request degrades to the one-time purchase it is a variant of, and the response says which
    # happened (`is_trial`) and why (`trial_unavailable_reason`) so the UI can explain the
    # charge it is about to show. The one thing that must never happen is the reverse: a
    # checkout that silently becomes a trial, or a mandate registered for a caller that did not
    # ask for one -- which is why `CheckoutRequest.start_trial` defaults to False.
    trial_requested = bool(getattr(body, "start_trial", False)) and not body.is_addon
    trial_unavailable_reason: Optional[str] = None
    trial_unavailable_message: Optional[str] = None

    if trial_requested:
        _trial_plan = SubscriptionEngine.get_plan_config(item_key)
        if not _trial_plan or not _trial_plan.trial_eligible:
            # Free and the sales-led tier. Both are already refused above ("Cannot checkout for
            # free tier" / PLAN_REQUIRES_SALES_CONTACT), so this is unreachable today. It is
            # kept because this path registers a STANDING DEBIT INSTRUCTION, and the cost of
            # those two earlier refusals being reordered or relaxed is a mandate against a plan
            # with no published price.
            trial_requested = False
            trial_unavailable_reason = TRIAL_INELIGIBLE_PLAN
            trial_unavailable_message = (
                f"{_trial_plan.name if _trial_plan else item_key} is not available as a trial."
            )
        else:
            eligibility = await _trial_eligibility(supabase, user["id"])
            if not eligibility["eligible"]:
                trial_requested = False
                trial_unavailable_reason = eligibility["reason"]
                trial_unavailable_message = eligibility["message"]

    if trial_requested:
        # THE DISCOUNT IS NOT APPLIED TO A TRIAL. `discount_applied` above reduced `amount` by
        # 10%, and on this path `amount` is what the mandate debits EVERY PERIOD FOREVER -- so
        # leaving it discounted would turn a one-time discount into a permanent price cut.
        # Burning the discount against a floor-priced authentication charge would also save the
        # customer about ten paise and consume it, which is worse for them than not using it. So
        # it is restored to the undiscounted figure and the flag cleared before `amount` is used.
        if discount_applied:
            logger.info(
                "[TRIAL] User %s has an available discount; it is NOT consumed by the trial "
                "authentication charge and remains available for a later purchase.", user["id"],
            )
            amount = localized.checkout_amount_minor
            discount_applied = False

        if amount < RAZORPAY_MIN_AMOUNT_MINOR:
            raise HTTPException(
                400,
                f"Razorpay requires at least {RAZORPAY_MIN_AMOUNT_MINOR} minor units of "
                f"{checkout_currency}; the recurring amount for this plan computed {amount}.",
            )

        _validate_keys("razorpay")
        from backend_app.core import razorpay_subscriptions as rzp_subs

        try:
            subscription = await rzp_subs.create_trial_subscription(
                sb=_background_sb(),
                user_id=user["id"],
                user_email=user.get("email"),
                plan_key=item_key,
                billing_interval=interval,
                currency=checkout_currency,
                renewal_amount_minor=amount,
                notes={
                    "fx_rate": str(localized.fx_rate),
                    "price_source": localized.price_source,
                },
            )
        except rzp_subs.SubscriptionsNotEnabled as exc:
            # An operator fault with a dashboard fix, and its own status for that reason: the
            # customer did nothing wrong and retrying cannot help, but the platform is not
            # broken either -- one product is not switched on. 503 rather than 500 so it reads
            # as "temporarily unavailable" to anything watching, and the message tells the
            # customer the plan is still buyable the ordinary way.
            logger.critical("[TRIAL] %s", exc)
            raise HTTPException(
                503,
                {
                    "error": "TRIAL_UNAVAILABLE_GATEWAY_NOT_CONFIGURED",
                    "message": (
                        "The trial option is temporarily unavailable. You can still subscribe "
                        "to this plan directly."
                    ),
                },
            ) from exc
        except rzp_subs.RazorpaySubscriptionError as exc:
            logger.error("[TRIAL] Subscription creation failed for %s: %s", user["id"], exc)
            raise HTTPException(
                502,
                {
                    "error": "TRIAL_SETUP_FAILED",
                    "message": (
                        "Your trial could not be set up and you have not been charged. "
                        "Please try again, or subscribe directly."
                    ),
                },
            ) from exc

        trial_amount = subscription.trial_amount_minor or trial_price_minor(checkout_currency)
        return {
            # Razorpay's hosted authentication page for the mandate. Unlike the order path
            # there is no Standard Checkout fallback assembled from an id alone: a subscription
            # authentication needs `subscription_id` in `options`, which the client has below,
            # so the modal remains available when this is null.
            "checkoutUrl": subscription.short_url,
            "checkout_url": subscription.short_url,
            "subscription_id": subscription.subscription_id,
            "key_id": os.environ["RAZORPAY_KEY_ID"],
            "razorpay_key": os.environ["RAZORPAY_KEY_ID"],
            "provider": "razorpay",
            "currency": checkout_currency,
            # WHAT IS CHARGED NOW. Named `amount` to match the order path's response, because
            # the client renders "you will be charged <amount> <currency>" from this field and a
            # trial that reported the RECURRING figure here would tell the customer they are
            # about to be debited the full plan price.
            "amount": trial_amount,
            "interval": interval,
            "price_source": localized.price_source,
            # ── The trial disclosure. These travel together; see `trial_terms`. ──
            "is_trial": True,
            "trial_days": TRIAL_DAYS,
            "trial_amount": trial_amount,
            "trial_price_source": "gateway_minimum",
            "renewal_amount": amount,
            "renewal_currency": checkout_currency,
            "trial_end": subscription.trial_end.isoformat() if subscription.trial_end else None,
            "autopay": True,
        }

    try:
        if provider == "razorpay":
            if amount < RAZORPAY_MIN_AMOUNT_MINOR:
                # Raised before the client is constructed so the gateway is never asked for an
                # order it is guaranteed to refuse. Outside the try/except below it would be
                # reported as "Failed to initialize payment gateway."; see the re-raise there.
                raise HTTPException(
                    400,
                    f"Razorpay requires at least {RAZORPAY_MIN_AMOUNT_MINOR} minor units "
                    f"of {checkout_currency}; this checkout computed {amount}.",
                )
            rzp_key = _validate_keys("razorpay")
            import razorpay
            rzp = razorpay.Client(
                auth=(
                    rzp_key,
                    os.environ["RAZORPAY_KEY_SECRET"],
                )
            )
            # MC-03: the order is created IN THE CHARGE CURRENCY (multi-currency is enabled
            # on the Razorpay account). Its `notes.currency` is what the webhook verifies the
            # captured payment against -- SEC-02 reads the notes from this server-created
            # order, never from the payment -- so the denomination is server-authoritative.
            order = rzp.order.create(
                {
                    "amount": amount,
                    "currency": checkout_currency,
                    "receipt": f"receipt_{user['id'][:8]}",
                    "notes": {
                        "user_id": user["id"], 
                        "item": item_key,
                        "currency": checkout_currency,
                        "fx_rate": str(localized.fx_rate),
                        "price_source": localized.price_source,
                        "interval": interval,
                        "discount_applied": "true" if discount_applied else "false"
                    },
                }
            )
            try:
                link = rzp.payment_link.create({
                    "amount": amount,
                    "currency": checkout_currency,
                    "reference_id": order["id"],
                    "description": (
                        f"VyomQuant - {_plan_display_name(item_key)}"
                        f" ({'Annual' if is_annual else 'Monthly'})"
                    ),
                    "customer": {
                        # Fallback only reached when the user record carries no email. Razorpay
                        # requires a syntactically valid address; this one is on a domain we own.
                        "email": user.get("email", "no-reply@vyomquant.in")
                    },
                    "notes": {
                        "user_id": user["id"], 
                        "item": item_key,
                        "currency": checkout_currency,
                        "fx_rate": str(localized.fx_rate),
                        "price_source": localized.price_source,
                        "interval": interval,
                        "discount_applied": "true" if discount_applied else "false"
                    },
                    "callback_url": f"{os.getenv('FRONTEND_URL', 'http://localhost:5173')}/app/billing?payment=success",
                    "callback_method": "get"
                })
                checkout_url = link["short_url"]
            except Exception as le:
                # Previously this fell back to `/app/billing?payment=success` — a URL that tells
                # the trader the payment succeeded when no payment was attempted, on a path
                # reached precisely when the gateway call FAILED. The order itself was created
                # successfully above, so the honest fallback is no URL at all: the browser opens
                # Standard Checkout with `order_id` + `key_id` instead, and a client that cannot
                # do that reports a failure rather than a fabricated success.
                logger.warning(
                    "Failed to create Razorpay hosted payment link: %s. "
                    "Returning order for Standard Checkout without a hosted URL.", le,
                )
                checkout_url = None

            return {
                # `None` when the hosted link could not be created. The browser prefers
                # Standard Checkout (`order_id` + `key_id`) and only follows this if present.
                "checkoutUrl": checkout_url,
                "checkout_url": checkout_url,
                "order_id": order["id"],
                # The PUBLISHABLE half of the credential pair, which is what Standard Checkout
                # needs in `options.key`. `_validate_keys` returns the key id, never the secret,
                # and the secret is read only inside this process. Both spellings are sent:
                # `key_id` for this endpoint and `razorpay_key` to match the shape
                # `checkout_service.ProviderSession.extra` already puts on the marketplace
                # response, so one frontend helper reads either without a per-endpoint branch.
                "key_id": rzp_key,
                "razorpay_key": rzp_key,
                "provider": "razorpay",
                "currency": checkout_currency,
                "amount": amount,
                "interval": interval,
                "price_source": localized.price_source,
                # BILL-TRIAL-01. Always present and always false on this path, so a client
                # reads one field rather than inferring from the absence of `subscription_id`.
                # One period, no mandate, nothing recurs.
                "is_trial": False,
                "autopay": False,
                # Populated only when a trial WAS asked for and was not available, so the UI
                # can say why the customer is being shown a full charge after pressing a trial
                # button. Null on an ordinary purchase that never asked.
                "trial_unavailable_reason": trial_unavailable_reason,
                "trial_unavailable_message": trial_unavailable_message,
            }
        else:
            raise HTTPException(500, f"Unsupported payment provider for currency: {checkout_currency}")

    except HTTPException:
        # A refusal this handler already shaped: the Razorpay amount floor above, the credential
        # gate inside `_validate_keys`, the unsupported-provider branch. Re-raised unchanged so
        # its status and its cause both survive. Collapsing these into the generic 500 below is
        # what previously made an under-minimum amount, a missing key and an unroutable currency
        # indistinguishable to the caller and to the logs.
        raise
    except Exception as e:
        logger.error(f"Checkout creation failed for {user['id']}: {e}")
        raise HTTPException(500, "Failed to initialize payment gateway.")


# ── POST /api/billing/verify-payment ──────────────────────────────────────────
@router.post("/verify-payment")
@limiter.limit("20/minute")
async def verify_razorpay_payment(
    request: Request,
    body: RazorpayVerificationRequest,
    user: dict = Depends(get_current_user),
):
    """Confirm that a Razorpay Standard Checkout callback is authentic.

    THIS ENDPOINT GRANTS NO ENTITLEMENT, AND MUST NOT BE CHANGED TO
    ---------------------------------------------------------------
    A valid checkout signature proves one thing: whoever produced it holds
    ``RAZORPAY_KEY_SECRET``, so the callback came from Razorpay and its ``order_id`` and
    ``payment_id`` were not edited in the browser. It does **not** prove the payment was
    captured, that it was not subsequently refunded, or that the amount matches what the
    order asked for. Razorpay signs the callback at authorisation; capture is a separate,
    later fact.

    Entitlement therefore stays where it already is — ``payment.captured`` in
    :func:`razorpay_webhook`, which is the only path that holds the pieces that must move
    together: the ``billing_invoices`` row, the referral commission RPC, the marketplace
    Settlement_Record via ``_apply_marketplace_entitlement``, and the two-phase Redis lock on
    ``webhook:razorpay:{event_id}`` that makes a redelivery idempotent. Granting access here
    as well would mean two writers with no shared lock: the trader who calls this endpoint
    twice, or calls it while the webhook is in flight, would extend one Subscription_Period
    twice and credit the owner's 90% share twice. That is the concrete double-grant the
    single-funnel design in the marketplace spec exists to prevent.

    So this endpoint answers exactly one question — *is this callback genuine?* — and the UI
    uses the answer to decide between "payment received, activating shortly" and "that did not
    verify". ``entitlement_pending`` is returned to make that division explicit to the client.

    Failure modes, all of which leave no trace of a payment:
      * missing or blank field  → 422 from :class:`RazorpayVerificationRequest`
      * signature mismatch      → 400, logged as a possible forgery, nothing marked paid
      * secret not configured   → 500, logged; never treated as a pass
    """
    secret = os.environ.get("RAZORPAY_KEY_SECRET")
    if not secret or secret == "dummy_secret":
        # A 500 rather than a 400: the caller did nothing wrong and retrying the same request
        # cannot help. Never falls through to a comparison against a placeholder secret, which
        # would make every signature "invalid" and read as widespread fraud.
        logger.error(
            "[BILLING] Razorpay verification requested but RAZORPAY_KEY_SECRET is not configured."
        )
        raise HTTPException(500, "Payment verification is not configured.")

    # Razorpay's documented Standard Checkout payload: HMAC-SHA256 over
    # "<order_id>|<payment_id>" keyed with the API key SECRET. Deliberately NOT
    # RAZORPAY_WEBHOOK_SECRET — that one signs the raw webhook body and is a different
    # credential; using it here would reject every genuine callback.
    expected_signature = hmac.new(
        secret.encode(),
        f"{body.razorpay_order_id}|{body.razorpay_payment_id}".encode(),
        hashlib.sha256,
    ).hexdigest()

    # Both sides encoded to bytes: `compare_digest` raises TypeError on a `str` containing any
    # non-ASCII character, and the signature arrives from the network. Constant-time, so a
    # caller cannot recover the expected digest byte by byte from response timing.
    if not hmac.compare_digest(expected_signature.encode(), body.razorpay_signature.encode()):
        logger.warning(
            "[BILLING] Razorpay signature mismatch for order %s payment %s (user %s). "
            "Nothing recorded as paid.",
            body.razorpay_order_id,
            body.razorpay_payment_id,
            user["id"],
        )
        raise HTTPException(
            400,
            "Payment signature verification failed. This payment has not been recorded — "
            "do not retry; contact support if you were charged.",
        )

    logger.info(
        "[BILLING] Razorpay signature verified for order %s payment %s (user %s). "
        "Entitlement awaits the payment.captured webhook.",
        body.razorpay_order_id,
        body.razorpay_payment_id,
        user["id"],
    )
    return {
        "status": "ok",
        "verified": True,
        "order_id": body.razorpay_order_id,
        "payment_id": body.razorpay_payment_id,
        # The client must not read `verified` as "access granted" — see the docstring. The
        # webhook is what moves the plan.
        "entitlement_pending": True,
        "detail": (
            "Payment verified. Your plan will activate once the payment is confirmed by the "
            "gateway, usually within a few seconds."
        ),
    }


# ── POST /api/billing/verify-subscription ─────────────────────────────────────
@router.post("/verify-subscription")
@limiter.limit("20/minute")
async def verify_razorpay_subscription(
    request: Request,
    body: RazorpaySubscriptionVerificationRequest,
    user: dict = Depends(get_current_user),
):
    """Confirm that a Razorpay SUBSCRIPTION authentication callback is authentic.

    BILL-TRIAL-01. The recurring counterpart of :func:`verify_razorpay_payment`, and separate
    from it for one concrete reason: Razorpay signs a subscription callback over
    ``"<payment_id>|<subscription_id>"`` -- the opposite field order from an order's
    ``"<order_id>|<payment_id>"``. Reusing the order verifier would compute a mismatch on every
    genuine mandate authorisation and log each one as a possible forgery.

    THIS ENDPOINT GRANTS NO ENTITLEMENT, FOR THE REASONS THE ORDER VERIFIER GIVES AT LENGTH.
    A valid signature proves the callback came from Razorpay and was not edited in the browser.
    It does not prove the mandate was registered, that the upfront amount was captured, or that
    the subscription is in a state that entitles anything. The trial is granted by
    ``subscription.authenticated`` in :func:`razorpay_webhook`, which is the only path holding
    the pieces that must move together -- the ``billing_subscriptions`` state transition, the
    ``billing_invoices`` row, the ``profiles`` write and the two-phase idempotency lock that
    makes a redelivery safe. Granting here as well would be two writers with no shared lock.

    So this answers one question -- *is this callback genuine?* -- and the UI uses the answer to
    choose between "mandate authorised, activating shortly" and "that did not verify".
    """
    secret = os.environ.get("RAZORPAY_KEY_SECRET")
    if not secret or secret == "dummy_secret":
        logger.error(
            "[BILLING] Razorpay subscription verification requested but RAZORPAY_KEY_SECRET is "
            "not configured."
        )
        raise HTTPException(500, "Payment verification is not configured.")

    # Razorpay's documented subscription payload: HMAC-SHA256 over
    # "<payment_id>|<subscription_id>", keyed with the API key SECRET. Note the order --
    # payment first -- which is NOT the order-callback order. Deliberately not
    # RAZORPAY_WEBHOOK_SECRET; that one signs the raw webhook body and is a different
    # credential.
    expected_signature = hmac.new(
        secret.encode(),
        f"{body.razorpay_payment_id}|{body.razorpay_subscription_id}".encode(),
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_signature.encode(), body.razorpay_signature.encode()):
        logger.warning(
            "[BILLING] Razorpay subscription signature mismatch for subscription %s payment %s "
            "(user %s). Nothing recorded as paid.",
            body.razorpay_subscription_id,
            body.razorpay_payment_id,
            user["id"],
        )
        raise HTTPException(
            400,
            "Subscription signature verification failed. Nothing has been recorded -- do not "
            "retry; contact support if you were charged.",
        )

    logger.info(
        "[BILLING] Razorpay subscription signature verified for %s payment %s (user %s). "
        "Entitlement awaits the subscription.authenticated webhook.",
        body.razorpay_subscription_id,
        body.razorpay_payment_id,
        user["id"],
    )
    return {
        "status": "ok",
        "verified": True,
        "subscription_id": body.razorpay_subscription_id,
        "payment_id": body.razorpay_payment_id,
        "entitlement_pending": True,
        "detail": (
            f"Mandate authorised. Your {TRIAL_DAYS}-day trial activates once the gateway "
            f"confirms it, usually within a few seconds."
        ),
    }


# ── POST /api/billing/webhook/razorpay ──────────────────────────────────
@router.post("/webhook/razorpay")
async def razorpay_webhook(
    background_tasks: BackgroundTasks,
    request: Request,
    x_razorpay_signature: str = Header(None),
):
    # WEBHOOK SECURITY: Validate webhook IP before processing
    _validate_webhook_ip(request, "razorpay")
    
    _validate_keys("razorpay")
    webhook_secret = os.environ.get("RAZORPAY_WEBHOOK_SECRET")
    if not webhook_secret or webhook_secret == "dummy_webhook_secret":
        raise HTTPException(500, "Razorpay production webhook secret is missing or invalid.")

    raw_body = await request.body()
    
    # WEBHOOK SECURITY: Validate webhook signature
    _validate_webhook_signature(request, "razorpay", raw_body)
    
    # There is no timestamp window for Razorpay; see the block above _razorpay_event_id for
    # why the function that claimed to provide one was deleted rather than repaired.

    try:
        payload = json.loads(raw_body)
    except Exception as e:
        logger.error(f"Razorpay webhook body is not JSON: {e}")
        raise HTTPException(400, "Malformed webhook body")

    event_id = _razorpay_event_id(request, payload)
    if not event_id:
        # REFUSE RATHER THAN PROCEED UNGUARDED. This used to fall through with
        # `idempotency_key = None`, which skipped BOTH idempotency layers and ran the
        # handler with no deduplication at all. On a refund that means the referral
        # commission reversal, the obligation reversal, the marketplace settlement reversal
        # and the plan revocation ALL re-execute on every redelivery -- and Razorpay
        # redelivers for days. Money damage, invisible.
        #
        # A 400 is the safe direction: Razorpay retries, nothing is granted or reversed
        # twice, and the log line below is what an operator needs to see. An event this
        # platform cannot identify is an event it cannot safely process exactly once.
        logger.error(
            "Razorpay webhook REFUSED: no event id could be derived from the "
            "x-razorpay-event-id header, the body's event_id, or any known entity "
            "container (payment/refund/order/subscription). Processing without an id would "
            "run this handler with no deduplication on either layer. event=%r keys=%r",
            payload.get("event"), sorted(payload.get("payload", {}).keys()),
        )
        raise HTTPException(400, "Webhook carries no identifiable event id")

    # BUG-FIX IB-01 / BUG-IB-04: Crash-safe two-phase idempotency.
    #
    # No longer conditional. `event_id` is guaranteed non-empty by the refusal above, so the
    # `if idempotency_key:` that used to wrap this block could only ever be False on the
    # path that skipped deduplication entirely -- which is the defect that was fixed. Keeping
    # the branch would preserve the shape of the hole.
    idempotency_key = f"webhook:razorpay:{event_id}"
    cached_val = await redis_manager.get(idempotency_key)
    if cached_val in ("completed", "1", "processing"):
        logger.info(f"Razorpay webhook {event_id} already processed or in-flight, skipping")
        return {"status": "duplicate"}
    acquired = await redis_manager.set(idempotency_key, "processing", nx=True, ex=60)
    if not acquired:
        logger.info(f"Razorpay webhook {event_id} lock collision, skipping")
        return {"status": "duplicate"}

    # SEC-03: a DURABLE claim underneath the Redis fast path above. Redis alone was not
    # enough -- its client fails soft and its keys expire in 24h, while Razorpay redelivers
    # for days. See core/webhook_idempotency.py's module docstring.
    if not await acquire_webhook_processing("razorpay", event_id):
        logger.info(
            f"Razorpay webhook {event_id} already durably processed "
            f"(webhook_events), skipping"
        )
        await redis_manager.delete(idempotency_key)
        return {"status": "duplicate"}

    # `webhook_secret` is already proven present and not the placeholder by the guard above,
    # so there is nothing to fall back to. The previous `or "dummy_webhook_secret"` was dead
    # for that reason, but it was one relaxed guard away from making every forged webhook
    # verify against a constant that is published in this repository.
    expected_sig = hmac.new(
        webhook_secret.encode(),
        raw_body,
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_sig, x_razorpay_signature or ""):
        if idempotency_key:
            await redis_manager.delete(idempotency_key)
        if event_id:
            await release_webhook_processing("razorpay", event_id)
        logger.warning("Razorpay webhook: invalid signature")
        raise HTTPException(400, "Invalid Razorpay signature")

    try:
        payload = json.loads(raw_body)
    except Exception:
        if idempotency_key:
            await redis_manager.delete(idempotency_key)
        if event_id:
            await release_webhook_processing("razorpay", event_id)
        raise HTTPException(400, "Invalid JSON body")
    
    try:
        # Log webhook event for audit trail
        event_type = payload.get("event", "unknown")
        logger.info(f"Razorpay webhook event: {event_type}")

        if payload.get("event") == "payment.captured":
            payment = payload["payload"]["payment"]["entity"]
            notes = payment.get("notes", {})
            try:
                # SEC-02: authorisation comes from the server-created order, not payment notes.
                notes = await _reconcile_razorpay_payment_with_order(payment, notes)
            except RazorpayOrderMismatch as mismatch:
                logger.critical(
                    "[BILLING] SEC-02: Razorpay payment %s NOT applied - %s. No entitlement granted.",
                    payment.get("id"), mismatch,
                )
                if idempotency_key:
                    await redis_manager.set(idempotency_key, "completed", ex=86400)
                if event_id:
                    await mark_webhook_completed("razorpay", event_id)
                return {"status": "ignored", "reason": "order_mismatch"}
            user_id = notes.get("user_id")
            item_key = notes.get("item") or notes.get("item_key")  # Support both keys for compatibility

            if not user_id or not item_key:
                logger.error("Razorpay webhook: missing user_id or item in notes")
                raise HTTPException(
                    status_code=400,
                    detail="Missing user_id or item in Razorpay payment notes"
                )

            discount_applied = notes.get("discount_applied") == "true"
            try:
                await _process_razorpay_entitlement(user_id, item_key, discount_applied, _razorpay_settlement_metadata(notes, payment))
                
                payment_id = payment.get("id")

                # ══════════════════════════════════════════════════════════════
                # MONEY-07: THE PROVIDER DECLARES THE DENOMINATION. CHECK IT.
                # ══════════════════════════════════════════════════════════════
                # The amount below is converted as INR. Until this block existed, that
                # was true *because this code path expects INR* and for no other reason:
                # Razorpay's payment entity carries its own `currency` field in the same
                # object as `amount`, and measured across this whole module it was read
                # exactly once -- inside `_razorpay_settlement_metadata`, which
                # early-returns for anything that is not a marketplace item. So on the
                # plan-purchase path the payload's own denomination was available and
                # ignored.
                #
                # MC-04: the expected denomination is the SERVER-CREATED ORDER's
                # currency. `notes` here are the order's own notes (SEC-02 above returns
                # them only after checking the payment's currency equals the order's), and
                # checkout writes the charge currency into them. Orders created before
                # multi-currency carry "INR". The provider's declaration is still checked
                # against it rather than substituted for it -- see
                # `ProviderCurrencyMismatch` for why substituting would be wrong.
                charge_currency = str(notes.get("currency") or "INR").strip().upper()
                _currency_ok = True
                try:
                    _require_provider_currency(
                        payment.get("currency"),
                        charge_currency,
                        provider="razorpay",
                        payment_id=payment_id,
                    )
                except ProviderCurrencyMismatch as mismatch:
                    _currency_ok = False
                    logger.critical(
                        "[BILLING] MONEY-07: Razorpay payment %s was NOT recorded as an "
                        "invoice because its declared currency is not the order's (%s). The "
                        "entitlement was already granted and STANDS -- the customer paid. "
                        "No amount is filed, because filing it against amount_inr would "
                        "record a figure in the wrong unit. %s",
                        payment_id, mismatch.code, mismatch.detail,
                    )
                    # The amount is still owed to a referrer if one exists, so state it
                    # in the unit it was actually charged in -- but only when that unit
                    # has a persisted minor-unit exponent. For CURRENCY_MISSING,
                    # CURRENCY_MALFORMED or CURRENCY_UNSUPPORTED there is no exponent, so
                    # the amount's SCALE is unknown and any figure would be a guess;
                    # those cases are logged above and deliberately record nothing. This
                    # is a real limitation, stated rather than papered over.
                    if mismatch.code == "CURRENCY_MISMATCH":
                        _declared = str(payment.get("currency") or "").strip().upper()
                        _declared_amount = _amount_in_declared_currency(
                            payment.get("amount"), _declared
                        )
                        if _declared_amount is not None and _declared_amount > 0:
                            await _record_referral_obligation(
                                provider="razorpay",
                                payment_id=payment_id,
                                user_id=user_id,
                                amount=_declared_amount,
                                currency=_declared,
                                subscription_tier=item_key,
                                reason_code="PROVIDER_CURRENCY_MISMATCH",
                                detail={
                                    "handler_currency": charge_currency,
                                    "declared_currency": _declared,
                                    "mismatch_code": mismatch.code,
                                },
                            )

                # MONEY-02: exact minor units -> Decimal major units, never float
                # division, in the order's currency (MC-04).
                payment_amount = _amount_in_declared_currency(payment.get("amount"), charge_currency)

                # ── Insert billing_invoices record ──
                # Skipped when the provider's declared currency is not the order's: the
                # refusal is logged at CRITICAL above.
                if _currency_ok:
                    # BILL-07: until migration 070 this insert named five columns
                    # -- provider, provider_payment_id, amount_usd, amount_inr,
                    # plan -- that the schema did not declare. PostgREST rejects
                    # the whole statement on an undefined column, so with the
                    # `except` below downgrading it to a log line, NO INVOICE ROW
                    # HAD EVER BEEN WRITTEN. 070 declares all five, so the write
                    # resolves; the handling here is what stops a residual
                    # failure from being invisible again.
                    #
                    # `provider_payment_id` is now None rather than "" when the
                    # payment carries no id. The empty string is a real value
                    # that identifies nothing: it would satisfy
                    # uq_billing_invoices_provider_payment and so let the FIRST
                    # id-less capture block every later one, and it violates
                    # chk_billing_invoices_payment_id_not_blank. NULL is the
                    # honest unknown and is excluded from the partial index.
                    try:
                        sb_inv = _background_sb()
                        sb_inv.table("billing_invoices").insert({
                            "user_id": user_id,
                            "provider": "razorpay",
                            "provider_payment_id": payment_id or None,
                            # MC-04: `amount` is the charge in `currency`. The two
                            # per-currency columns are set only when they describe it;
                            # zero USD is a true statement about a non-USD capture.
                            "amount": str(payment_amount) if payment_amount is not None else None,
                            "amount_usd": (
                                str(payment_amount) if charge_currency == "USD" and payment_amount is not None else 0
                            ),
                            "amount_inr": (
                                str(payment_amount) if charge_currency == "INR" and payment_amount is not None else None
                            ),
                            "currency": charge_currency,
                            "status": "paid",
                            "plan": item_key,
                            "created_at": datetime.now(timezone.utc).isoformat(),
                        }).execute()
                    except Exception as inv_err:
                        # A unique violation means a previous delivery of this
                        # same payment already filed the invoice. That is the
                        # index doing its job -- the desired end state is
                        # reached, so it is success, not an error. Without this
                        # branch a redelivery would log CRITICAL on a correctly
                        # de-duplicated charge.
                        if _is_duplicate_invoice(inv_err):
                            logger.info(
                                "[BILLING] BILL-07: invoice for razorpay payment %s "
                                "already on file; redelivery de-duplicated.",
                                payment_id,
                            )
                        else:
                            # CRITICAL, not WARNING. The customer has been
                            # charged and the entitlement is granted, so this is
                            # a money fact that exists everywhere except this
                            # ledger -- it will be missing from the billing page
                            # and, because the refund path finds a purchase by
                            # (provider, provider_payment_id), A LATER FULL
                            # REFUND WILL NOT REVOKE THE PLAN.
                            #
                            # It deliberately does NOT raise. Raising would
                            # return non-2xx, Razorpay would redeliver, and
                            # `_record_plan_period` extends the paid period from
                            # its current end when the same plan is repurchased
                            # -- so a redelivery would hand out a second month
                            # for one payment. A lost ledger row is recoverable
                            # from the fields below; a silently doubled
                            # entitlement is not.
                            logger.critical(
                                "[BILLING] BILL-07: invoice NOT recorded for razorpay "
                                "payment %s (user=%s plan=%s amount=%s currency=%s "
                                "status=paid): %s: %s. The charge and the entitlement "
                                "both stand. Reconcile by inserting this row manually; "
                                "every field needed is in this line.",
                                payment_id, user_id, item_key,
                                payment_amount if payment_amount is not None else "unreadable",
                                charge_currency,
                                type(inv_err).__name__, inv_err,
                            )

                # ── Dispatch payment_succeeded notification ──
                try:
                    from backend_app.core.notification_dispatcher import dispatch_user_notification
                    await dispatch_user_notification(
                        user_id=user_id,
                        event_type="payment_succeeded",
                        category="billing",
                        severity="info",
                        title="Payment Successful",
                        message=(
                            f"Your payment of {payment_amount:.2f} {charge_currency} was successful. "
                            f"Plan: {item_key.upper()}."
                            if payment_amount is not None
                            else f"Your payment was successful. Plan: {item_key.upper()}."
                        ),
                        metadata={"item_key": item_key, "payment_id": payment_id, "provider": "razorpay"},
                    )
                except Exception as notif_err:
                    logger.debug(f"[BILLING] payment_succeeded notification error: {notif_err}")

                # ══════════════════════════════════════════════════════════════
                # REF-CCY-01: THE REFERRAL COMMISSION ACCRUES IN THE PAYMENT'S CURRENCY
                # ══════════════════════════════════════════════════════════════
                # MONEY-04 history: this branch once passed an INR amount to a function
                # that recorded it as dollars (an ~83x overstatement), and then -- by way
                # of a fix -- refused to credit anything, because the ledger was USD-only
                # and converting needs an FX policy. Every payment on the platform is a
                # Razorpay payment, so the result was that no referrer could ever earn.
                #
                # Owner decision (2026-11-21): commissions are supported in every currency
                # the platform accepts. Migration 081 makes the ledger currency-native: a
                # commission is 20% of what was paid, IN WHAT WAS PAID, so no exchange rate
                # is ever involved. record_referral_obligation now writes the obligation,
                # the commission and the (referrer, currency) wallet credit in ONE
                # transaction, guarded so a redelivered webhook credits nothing.
                #
                # A capture declared in another currency is accrued in that currency by
                # the PROVIDER_CURRENCY_MISMATCH branch above.
                if payment_amount is None:
                    logger.error(
                        "[BILLING] MONEY-02: no referral commission issued for Razorpay "
                        "payment %s because the charged amount could not be read exactly.",
                        payment_id,
                    )
                elif payment_amount > 0 and _currency_ok:
                    await _record_referral_obligation(
                        provider="razorpay",
                        payment_id=payment_id,
                        user_id=user_id,
                        amount=payment_amount,
                        # MC-04: the order's currency, which payment_amount above was
                        # converted in. A capture DECLARED in another currency is not
                        # accrued here (_currency_ok is False): the
                        # PROVIDER_CURRENCY_MISMATCH branch accrued it in its own unit.
                        currency=charge_currency,
                        subscription_tier=item_key,
                        reason_code="PAYMENT_CAPTURED",
                        detail={
                            "handler": "razorpay_webhook",
                            "event": "payment.captured",
                        },
                    )
            except Exception as e:
                logger.error(f"Razorpay entitlement processing failed: {e}")
                raise HTTPException(
                    status_code=500,
                    detail=f"Entitlement update failed: {e}"
                )

        elif str(payload.get("event") or "").startswith("subscription."):
            # ══════════════════════════════════════════════════════════════════════════
            # BILL-TRIAL-01: THE RECURRING LIFECYCLE
            # ══════════════════════════════════════════════════════════════════════════
            #
            # Six events matter. They are handled in ONE branch rather than six because they
            # share the thing that must not be duplicated: the authorisation lookup. Every one
            # of them identifies itself by subscription id alone, and every one must resolve
            # that id through `billing_subscriptions` -- the row this server wrote -- before it
            # is allowed to change anything. Six branches would be six chances to omit it.
            #
            #   subscription.authenticated  the mandate is registered and the floor charge
            #                               collected. GRANTS THE PLAN -- a trial begins here.
            #   subscription.charged        a full period was debited. Extends the period.
            #   subscription.pending        a debit failed; Razorpay is retrying.
            #   subscription.halted         Razorpay has given up. Customer action needed.
            #   subscription.cancelled      the mandate is withdrawn.
            #   subscription.completed      total_count reached. See `TOTAL_CYCLES`.
            #
            # WHY `authenticated` GRANTS AND `activated` IS NOT HANDLED
            # ---------------------------------------------------------
            # `authenticated` is the event that means the customer completed the authentication
            # transaction: the trial amount was taken and the mandate exists. `activated` fires
            # later, when the first real cycle begins, and by then the customer has already had
            # their ten days -- granting there would mean the trial bought nothing until the
            # moment it ended. The first real cycle's charge arrives as `subscription.charged`,
            # which is where the period extension belongs.
            event_name = str(payload.get("event"))
            entity = (payload.get("payload", {}).get("subscription", {}) or {}).get("entity", {}) or {}
            subscription_id = str(entity.get("id") or "").strip()

            if not subscription_id:
                logger.error(
                    "[TRIAL] Razorpay %s carries no subscription id. Nothing can be resolved "
                    "from it, so nothing is applied.", event_name,
                )
                raise HTTPException(400, "Subscription event carries no subscription id")

            sb_sub = _background_sb()
            sub_row = _subscription_row(sb_sub, subscription_id)
            if not sub_row:
                # REFUSED, NOT SILENTLY IGNORED. A subscription id with no local row was not
                # created by this platform, so there is no user to grant to and no plan to
                # grant. Marked completed so Razorpay stops redelivering an event this server
                # can never act on -- redelivering forever would bury the real events in the
                # log without ever resolving.
                logger.critical(
                    "[TRIAL] Razorpay %s for subscription %s has NO row in "
                    "billing_subscriptions. This platform did not create it, so no entitlement "
                    "is granted and no money is recorded. If this subscription is genuine, the "
                    "ledger row was lost -- see the CRITICAL from create_trial_subscription.",
                    event_name, subscription_id,
                )
                if idempotency_key:
                    await redis_manager.set(idempotency_key, "completed", ex=86400)
                if event_id:
                    await mark_webhook_completed("razorpay", event_id)
                return {"status": "ignored", "reason": "unknown_subscription"}

            user_id = str(sub_row["user_id"])
            gateway_status = entity.get("status")
            mapped = rzp_subs_map_state(gateway_status)

            from backend_app.core.billing_lifecycle import BillingLifecycle, SubscriptionStatus

            if event_name == "subscription.authenticated":
                # The trial begins. `trial_end` is the date STORED AT CREATION, not recomputed
                # from now: the customer was told that date, the gateway holds it as `start_at`,
                # and recomputing here would produce a third value drifting from both by however
                # long authentication took.
                trial_end = None
                raw_trial_end = sub_row.get("trial_end")
                if raw_trial_end:
                    try:
                        trial_end = datetime.fromisoformat(
                            str(raw_trial_end).replace("Z", "+00:00")
                        )
                        if trial_end.tzinfo is None:
                            trial_end = trial_end.replace(tzinfo=timezone.utc)
                    except ValueError:
                        # The stored date is unreadable. Fall back to the calendar answer rather
                        # than granting with no end date at all -- a trial with no recorded end
                        # is a mandate whose debit date the customer cannot be shown.
                        trial_end = BillingLifecycle.trial_end()
                        logger.error(
                            "[TRIAL] trial_end %r on subscription %s is unparseable; using %s. "
                            "The gateway's own start_at remains authoritative for the DEBIT; "
                            "this date is what the customer is shown.",
                            raw_trial_end, subscription_id, trial_end.isoformat(),
                        )
                elif sub_row.get("is_trial"):
                    trial_end = BillingLifecycle.trial_end()

                is_trial = bool(sub_row.get("is_trial"))
                await _apply_subscription_entitlement(
                    sb_sub,
                    sub_row,
                    subscription_id,
                    status=(
                        SubscriptionStatus.TRIALING if is_trial else SubscriptionStatus.ACTIVE
                    ),
                    # The next debit IS the trial end for a trial. For a non-trial subscription
                    # authenticated without one the gateway starts charging immediately, and
                    # `subscription.charged` carries the real period.
                    period_end=trial_end if is_trial else None,
                    autopay_state="authenticated",
                    trial_end=trial_end if is_trial else None,
                )
                _update_subscription_row(
                    sb_sub,
                    subscription_id,
                    {
                        "state": "trialing" if is_trial else "active",
                        "gateway_state": gateway_status,
                        "authenticated_at": datetime.now(timezone.utc).isoformat(),
                    },
                )

                # The floor authentication charge, filed as its own KIND of invoice so a
                # customer looking at a one-rupee line in their history can see what it was for.
                await _record_subscription_invoice(
                    user_id=user_id,
                    subscription_id=subscription_id,
                    plan_key=str(sub_row["plan_key"]),
                    payment_id=entity.get("payment_id") or None,
                    amount_minor=sub_row.get("trial_amount_minor"),
                    currency=str(sub_row.get("currency") or PRICE_BASE_CURRENCY),
                    kind="trial_authentication",
                )

                try:
                    from backend_app.core.notification_dispatcher import dispatch_user_notification

                    plan_name = _plan_display_name(str(sub_row["plan_key"]))
                    await dispatch_user_notification(
                        user_id=user_id,
                        event_type="trial_started",
                        category="billing",
                        severity="info",
                        title=f"Your {TRIAL_DAYS}-day {plan_name} trial has started",
                        # The debit amount and date, in the notification itself. A trial notice
                        # that omits them is the dark pattern this feature is shaped to avoid:
                        # the customer must be able to find the date without going looking.
                        message=(
                            f"{plan_name} is active. On "
                            f"{trial_end.strftime('%d %b %Y') if trial_end else 'the trial end date'}"
                            f" your payment method will be charged automatically: "
                            f"{_format_minor(sub_row.get('renewal_amount_minor'), sub_row.get('currency'))}"
                            f". Cancel any time before then and you will not be charged."
                        ),
                        metadata={
                            "action_url": "/app/billing",
                            "subscription_id": subscription_id,
                            "trial_end": trial_end.isoformat() if trial_end else None,
                            "idempotency_key": f"trial_started:{subscription_id}",
                        },
                    )
                except Exception as notif_err:  # noqa: BLE001
                    logger.debug("[TRIAL] trial_started notification error: %s", notif_err)

            elif event_name == "subscription.charged":
                # A full period was debited. This is the conversion event on the first cycle and
                # the renewal event on every one after; they are the same operation, so there is
                # no branch between them.
                payment = (
                    (payload.get("payload", {}).get("payment", {}) or {}).get("entity", {}) or {}
                )
                charge_currency = str(
                    payment.get("currency") or sub_row.get("currency") or PRICE_BASE_CURRENCY
                ).strip().upper()

                # The gateway's own next-due date, authoritative for a subscription. Falls back
                # to the calendar calculation only when the payload omits it, because an absent
                # next-charge date would otherwise be written as "no period" and the expiry
                # sweep would read the account as lapsed.
                period_end = _epoch_instant(entity.get("current_end")) or (
                    BillingLifecycle.add_billing_period(
                        datetime.now(timezone.utc), sub_row.get("billing_interval")
                    )
                )

                await _apply_subscription_entitlement(
                    sb_sub,
                    sub_row,
                    subscription_id,
                    status=SubscriptionStatus.ACTIVE,
                    period_end=period_end,
                    autopay_state="active",
                )
                _update_subscription_row(
                    sb_sub,
                    subscription_id,
                    {
                        "state": "active",
                        "gateway_state": gateway_status,
                        "activated_at": datetime.now(timezone.utc).isoformat(),
                        "last_payment_id": payment.get("id") or None,
                        "last_charged_at": datetime.now(timezone.utc).isoformat(),
                    },
                )

                payment_amount = _amount_in_declared_currency(
                    payment.get("amount"), charge_currency
                )
                await _record_subscription_invoice(
                    user_id=user_id,
                    subscription_id=subscription_id,
                    plan_key=str(sub_row["plan_key"]),
                    payment_id=payment.get("id") or None,
                    amount_minor=payment.get("amount"),
                    currency=charge_currency,
                    kind="subscription_cycle",
                )

                # REF-CCY-01: a recurring charge earns a referral commission exactly as a
                # one-time one does. It is the same money arriving on a different schedule, and
                # omitting it here is how a referrer would earn on a customer's first month and
                # nothing after. The floor authentication charge deliberately earns nothing -- a
                # commission on a gateway-minimum charge is noise, and the obligation ledger
                # would fill with sub-rupee rows.
                if payment_amount is not None and payment_amount > 0:
                    await _record_referral_obligation(
                        provider="razorpay",
                        payment_id=str(payment.get("id") or f"sub:{subscription_id}"),
                        user_id=user_id,
                        amount=payment_amount,
                        currency=charge_currency,
                        subscription_tier=str(sub_row["plan_key"]),
                        reason_code="SUBSCRIPTION_CHARGED",
                        detail={
                            "handler": "razorpay_webhook",
                            "event": event_name,
                            "subscription_id": subscription_id,
                        },
                    )

                try:
                    from backend_app.core.notification_dispatcher import dispatch_user_notification

                    await dispatch_user_notification(
                        user_id=user_id,
                        event_type="payment_succeeded",
                        category="billing",
                        severity="info",
                        title="Subscription payment received",
                        message=(
                            f"{_plan_display_name(str(sub_row['plan_key']))} renewed. "
                            f"Next charge: {period_end.strftime('%d %b %Y')}."
                        ),
                        metadata={
                            "subscription_id": subscription_id,
                            "payment_id": payment.get("id"),
                            "idempotency_key": f"sub_charged:{payment.get('id') or subscription_id}",
                        },
                    )
                except Exception as notif_err:  # noqa: BLE001
                    logger.debug("[TRIAL] renewal notification error: %s", notif_err)

            elif event_name in ("subscription.pending", "subscription.halted"):
                # A debit failed. NO ENTITLEMENT IS REVOKED HERE, deliberately: Razorpay retries
                # on its own schedule (T+1/T+2/T+3) and the customer may simply have a card that
                # needs re-authorising. `_REVOKING_STATUSES` in subscription_dependencies holds
                # only `expired`, so the plan keeps working while collection is attempted --
                # which is the existing dunning behaviour for `past_due`, applied unchanged to
                # its recurring equivalent.
                halted = event_name == "subscription.halted"
                state = "halted" if halted else "past_due"
                try:
                    sb_sub.table("profiles").update(
                        {
                            "subscription_status": (
                                SubscriptionStatus.HALTED if halted
                                else SubscriptionStatus.PAST_DUE
                            ),
                            "autopay_state": state,
                        }
                    ).eq("id", user_id).execute()
                except Exception as exc:  # noqa: BLE001
                    logger.error(
                        "[TRIAL] Could not record %s for user %s on subscription %s: %s",
                        state, user_id, subscription_id, exc,
                    )
                _update_subscription_row(
                    sb_sub,
                    subscription_id,
                    {"state": state, "gateway_state": gateway_status},
                )
                await invalidate_profile_cache(user_id)

                try:
                    from backend_app.core.notification_dispatcher import dispatch_user_notification

                    await dispatch_user_notification(
                        user_id=user_id,
                        event_type="payment_failed",
                        category="billing",
                        severity="critical" if halted else "warning",
                        title=(
                            "Subscription payment failed - action needed" if halted
                            else "Subscription payment failed"
                        ),
                        message=(
                            "We could not collect your subscription payment and have stopped "
                            "retrying. Your plan will lapse unless you subscribe again."
                            if halted else
                            "We could not collect your subscription payment. We will retry "
                            "automatically over the next few days; your plan stays active."
                        ),
                        metadata={
                            "action_url": "/app/billing",
                            "subscription_id": subscription_id,
                            "idempotency_key": f"sub_{state}:{subscription_id}",
                        },
                    )
                except Exception as notif_err:  # noqa: BLE001
                    logger.debug("[TRIAL] dunning notification error: %s", notif_err)

            elif event_name in ("subscription.cancelled", "subscription.completed"):
                # The mandate is gone. The plan is NOT revoked here: the customer has paid for
                # the period they are in, and `cancel_at_period_end` plus `next_billing_date` is
                # what sees them out. `core.plan_expiry` lapses them when that date passes -- and
                # now can, because clearing `gateway_subscription_id` removes the exemption that
                # kept the sweep off gateway-owned rows.
                #
                # A CANCELLATION INSIDE THE TRIAL keeps the tier to the trial end on purpose:
                # the customer paid for exactly those ten days and asked only not to be charged
                # again. What must NOT happen is `cancel_at_period_end: false`, which would read
                # as a live subscription.
                terminal = "cancelled" if event_name == "subscription.cancelled" else "completed"
                try:
                    sb_sub.table("profiles").update(
                        {
                            "subscription_status": SubscriptionStatus.CANCELLED,
                            "cancel_at_period_end": True,
                            "gateway_subscription_id": None,
                            "autopay_state": terminal,
                        }
                    ).eq("id", user_id).execute()
                except Exception as exc:  # noqa: BLE001
                    logger.critical(
                        "[TRIAL] Subscription %s is %s at the gateway but user %s's profile "
                        "could not be updated (%s). The mandate is GONE, so no further charge "
                        "will arrive, but this profile still claims an active gateway "
                        "subscription and so is exempt from the expiry sweep. Clear "
                        "gateway_subscription_id by hand.",
                        subscription_id, terminal, user_id, exc,
                    )
                _update_subscription_row(
                    sb_sub,
                    subscription_id,
                    {
                        "state": terminal,
                        "gateway_state": gateway_status,
                        "cancelled_at": (
                            datetime.now(timezone.utc).isoformat()
                            if terminal == "cancelled" else None
                        ),
                        "ended_at": datetime.now(timezone.utc).isoformat(),
                    },
                )
                await invalidate_profile_cache(user_id)
                try:
                    from backend_app.core.subscription_dependencies import invalidate_plan_cache

                    await invalidate_plan_cache(user_id)
                except Exception:  # noqa: BLE001
                    pass

                if terminal == "completed":
                    # BILL-MANDATE-01: the mandate ran its full term (TOTAL_CYCLES, ten years).
                    # The customer cancelled nothing, so this must not be silent: the paid period
                    # stands and they are asked to renew before it ends.
                    try:
                        from backend_app.core.notification_dispatcher import (
                            dispatch_user_notification,
                        )

                        await dispatch_user_notification(
                            user_id=user_id,
                            event_type="subscription_mandate_completed",
                            category="billing",
                            severity="warning",
                            title="Your AutoPay mandate has ended - renew to keep your plan",
                            message=(
                                "Your subscription's AutoPay authorisation has reached the end of "
                                "its term, so no further payments will be taken. Your plan stays "
                                "active until the end of the period you have paid for; subscribe "
                                "again from Billing to continue without a break."
                            ),
                            metadata={
                                "action_url": "/app/billing",
                                "subscription_id": subscription_id,
                                "idempotency_key": f"sub_completed:{subscription_id}",
                            },
                        )
                    except Exception as notif_err:  # noqa: BLE001
                        logger.warning(
                            "[TRIAL] mandate-completed notification error for %s: %s",
                            subscription_id, notif_err,
                        )

            else:
                # A subscription event this build does not act on (`activated`, `paused`,
                # `resumed`, `updated`). The gateway's state word is still RECORDED, because an
                # unhandled event is not an uninteresting one -- it is how an operator sees that
                # a subscription was paused from the Dashboard. `mapped` is None for a status
                # outside `_STATE_MAP`, and then `state` is left alone rather than written to
                # something guessed.
                _patch: Dict[str, Any] = {"gateway_state": gateway_status}
                if mapped:
                    _patch["state"] = mapped
                _update_subscription_row(sb_sub, subscription_id, _patch)
                logger.info(
                    "[TRIAL] Razorpay %s for subscription %s recorded (gateway_state=%r) "
                    "without an entitlement change.",
                    event_name, subscription_id, gateway_status,
                )

        elif payload.get("event") in ("refund.processed", "refund.failed"):
            # Handle Razorpay refunds - reverse referral commission
            refund = payload.get("payload", {}).get("refund", {}).get("entity", {})
            payment_id = refund.get("payment_id")
            
            if payment_id:
                try:
                    sb = _background_sb()
                    sb.rpc("reverse_referral_commission", {
                        "p_payment_id": payment_id,
                        "p_reversal_reason": payload.get("event")
                    }).execute()
                    logger.info(f"Referral commission reversed for Razorpay payment {payment_id} due to {payload.get('event')}")
                except Exception as ref_err:
                    logger.error(f"Failed to reverse referral commission for payment {payment_id}: {ref_err}")
                    # Don't fail the webhook if commission reversal fails

                # MONEY-06: reverse the recorded obligation. On this provider it is the
                # ONLY reversal that can do anything -- the commission RPC above looks in
                # `referral_commissions`, where a Razorpay payment never created a row,
                # which the audit recorded as "structurally dead".
                #
                # Guarded to `refund.processed`: Razorpay's `refund.failed` shares this
                # branch and means the refund did NOT go through, so reversing on it would
                # cancel a payable for money that never came back.
                if payload.get("event") == "refund.processed":
                    await _reverse_referral_obligation(
                        provider="razorpay",
                        payment_id=payment_id,
                        reason=payload.get("event"),
                    )

                # MARKETPLACE SETTLEMENT (task 19.2), Requirements 10.4, 10.8: the ledger half of a
                # refund, on the branch that already exists. ``refund.failed`` shares this branch
                # but is deliberately NOT settled: Razorpay's refund.failed means the refund did
                # NOT go through, so recording a reversal for it would subtract an owner's earning
                # for money that never came back and would move a paid Subscription to REFUNDED.
                # ``refund.processed`` is the event where the money moved.
                if payload.get("event") == "refund.processed":
                    await _settle_marketplace_reversal(
                        provider="razorpay",
                        payment_reference=payment_id,
                        event_metadata=refund.get("notes") or {},
                        amount_minor=refund.get("amount"),
                        currency=refund.get("currency"),
                        event_name=payload.get("event"),
                    )
                    # BILL-01: and the plan half - a fully refunded plan purchase stops entitling.
                    await _revoke_plan_for_refunded_razorpay_payment(payment_id)

        # Successfully completed — store completed status with 24h TTL
        if idempotency_key:
            await redis_manager.set(idempotency_key, "completed", ex=86400)
        if event_id:
            # SEC-03: durable completion, never expires.
            await mark_webhook_completed("razorpay", event_id)

        return {"status": "success"}

    except Exception:
        # On failure or rollback, release processing lock so retry can proceed
        if idempotency_key:
            await redis_manager.delete(idempotency_key)
        if event_id:
            await release_webhook_processing("razorpay", event_id)
        raise


@router.post("/payment-methods")
@limiter.limit("10/minute")
async def add_payment_method(
    request: Request,
    body: AddPaymentMethodRequest,
    user: dict = Depends(get_current_user),
):
    """Refuse, with the reason named: this platform has no way to store an instrument.

    WHAT THIS USED TO DO, AND WHY IT COULD NEVER DO IT
    --------------------------------------------------
    It wrote a ``PaymentMethodModel`` row from ``brand``/``last4``/``expiry_month``/
    ``expiry_year`` supplied BY THE CALLER, and refused with 422 - "Supply real card attributes
    from the Stripe PaymentMethod response." - when any were absent. There is no Stripe.js on
    the billing page and no Stripe Elements anywhere in ``algo22-terminal``, so no caller has
    ever had a Stripe ``PaymentMethod`` response to copy those four values out of. Every call
    from the product's own UI was that 422.

    THE WRITE WAS NOT MERELY DEAD, IT WAS A FABRICATION VECTOR
    ----------------------------------------------------------
    The four card attributes arrived in the request body and were stored verbatim. Nothing
    verified them against a provider, because nothing could: no gateway was contacted on this
    path. A caller that sent ``brand="visa", last4="4242"`` got a stored "card" that no
    processor had ever seen, and ``GET /api/billing/payment-methods`` would then present it to
    the account holder as their payment instrument. Deleting the write removes that.

    WHY THERE IS NO HONEST IMPLEMENTATION TO PUT HERE INSTEAD
    ---------------------------------------------------------
    Razorpay is this platform's provider. It collects the instrument INSIDE Razorpay Checkout
    at purchase time; the instrument never reaches this server, and this server holds nothing
    it could turn into a stored method. Saving one for reuse is Razorpay TOKENISATION, which
    needs a registered token flow, a customer object at the gateway and the card networks'
    mandate handling - none of which exists in this codebase. Inventing a token id here, or
    storing caller-supplied digits under one, would be the same fabrication in a new costume.

    So the answer is a refusal that names the reason, with a stable code a client can branch
    on, instead of a 422 that blames the caller for not having a Stripe response that no part
    of this product produces. The body is still declared and still validated by
    ``AddPaymentMethodRequest`` first, so a malformed request is answered by the platform's own
    422 rather than by this refusal - a malformed body and an unavailable capability are two
    different facts and each keeps its own answer.
    """
    raise HTTPException(
        status_code=501,
        detail={
            "error": "PAYMENT_METHOD_STORAGE_UNSUPPORTED",
            "message": (
                "VyomQuant does not store payment instruments. Razorpay collects the card or "
                "UPI instrument inside Razorpay Checkout at the moment of purchase, and saving "
                "one for later reuse requires Razorpay tokenisation, which this platform has "
                "not implemented. Nothing was stored."
            ),
        },
    )


@router.delete("/payment-methods/{method_id}")
async def delete_payment_method(
    method_id: str,
    user: dict = Depends(require_aal2),
    db: Session = Depends(get_payment_methods_db),
):
    """Delete a stored instrument. The lookup stays; its miss now names why the table is empty.

    SEC-15: THIS ENDPOINT REQUIRES AAL2 (MFA). It is a destructive mutation of a stored
    payment instrument, which is squarely inside ``require_aal2``'s "Billing/payment
    mutations" bullet, and the product owner's Razorpay rationale does not reach it -- no
    payment page is involved in deleting a saved card.

    Customer impact of gating it is nil today, which is why it is gated without
    hesitation: ``add_payment_method`` is an explicit refusal (above) and this table has
    no writer, so the route can only ever answer 404. Gating it now means the dependency
    is already correct if a writer is ever added, rather than being a step someone has to
    remember at that point.

    Regression: tests/test_sec15_billing_mutations_require_aal2.py

    Kept rather than removed, and kept ROW-DRIVEN: the ``PaymentMethodModel`` query is the only
    thing that decides this outcome, so a row that does exist is still deleted for the account
    that owns it. What changed is the miss. ``add_payment_method`` is now an explicit refusal
    (above) and was unreachable from any client before that, so the table this reads has no
    writer - which makes "not found" the only answer this route can give, and a bare
    "Payment method not found." leaves a trader looking for a delete button they mislaid. The
    404 is unchanged (nothing with that id belongs to this account, which is true); it gains the
    stable code and the reason the table is empty in the first place.
    """
    method = db.query(PaymentMethodModel).filter(
        PaymentMethodModel.user_id == user["id"],
        PaymentMethodModel.id == method_id
    ).first()
    if not method:
        raise HTTPException(
            status_code=404,
            detail={
                "error": "PAYMENT_METHOD_NOT_FOUND",
                "message": (
                    "No stored payment instrument with that id belongs to this account. "
                    "VyomQuant stores none: Razorpay collects the instrument inside Checkout "
                    "at the moment of purchase, and this platform has no way to save one."
                ),
            },
        )

    db.delete(method)
    db.commit()
    return {"status": "ok", "deleted": method_id}


def _profile_payment_provider(sb: Any, user_id: str) -> Optional[str]:
    try:
        rows = sb.table("profiles").select("payment_provider").eq("id", user_id).execute().data or []
        return (rows[0].get("payment_provider") or None) if rows else None
    except Exception:  # noqa: BLE001
        return None


# ── POST /api/billing/portal ─────────────────────────────────────────────────
@router.post("/portal")
@limiter.limit("5/minute")
async def create_portal_session(
    request: Request,
    user: dict = Depends(get_current_user)
):
    """Always a refusal naming WHY there is no portal, because no provider here has one.

    THIS ROUTE IS NOT STRIPE INFRASTRUCTURE, WHICH IS WHY IT SURVIVED THE REMOVAL
    ----------------------------------------------------------------------------
    It was deleted in the first pass of the Stripe removal along with the Stripe portal
    session it used to be able to open, and that was a mistake: ``Billing.jsx`` still
    presents two controls that call it -- the ``past_due`` alert's *Update payment method*
    and the current-plan panel's *Manage billing* -- and that page was deliberately built
    to RENDER THIS HANDLER'S OWN SENTENCE into ``ds/Alert`` verbatim. With the route gone
    both buttons got a bare 404, which carries no coded ``detail``, so the page fell back
    to its generic "Failed to open billing portal." and the user lost the explanation of
    where their card actually gets changed. A 404 is a worse answer than the honest 501 it
    replaced, for the same reason the 500 this route originally existed to fix was: it
    fails without saying anything true.

    WHAT IS GONE IS THE SUCCESS PATH, NOT THE ROUTE
    ----------------------------------------------
    Previously ``_PROVIDERS_WITH_HOSTED_PORTAL = frozenset({"stripe"})`` and a live Stripe
    secret reached a real ``stripe.billing_portal.Session.create``. Stripe is removed, and
    Razorpay publishes no hosted self-serve billing portal -- no equivalent session to
    create and no customer-facing URL to hand out. So there is no longer any input for
    which this route can return a URL, and it does not pretend otherwise. The empty
    ``_PROVIDERS_WITH_HOSTED_PORTAL`` and the comprehension that filtered against it went
    with the Stripe branch rather than being kept as an always-empty set gating
    always-unreachable code.

    A fabricated URL would be worse than any error: the refusal instead names the provider,
    says there is no portal, and says where the payment instrument is actually changed --
    at the next Razorpay Checkout, which is the only place it is ever collected.

    THE TWO REFUSALS STAY SEPARATE, FOR THE REASON ``_validate_keys`` SEPARATES ITS THREE
    ------------------------------------------------------------------------------------
    "Razorpay has no portal" is a permanent fact about the provider that no configuration
    can change. "This deployment has no live credentials for any provider" is an operator
    fault that an environment variable fixes. One sentence covering both would tell whoever
    reads it which of those they have -- which is to say, neither.
    """
    live_providers = _providers_with_live_credentials()
    if live_providers:
        # A real provider, which genuinely has no portal. Permanent, and not a fault.
        raise HTTPException(
            status_code=501,
            detail={
                "error": "PROVIDER_HAS_NO_BILLING_PORTAL",
                "message": (
                    f"{', '.join(p.capitalize() for p in live_providers)} is the payment "
                    "provider configured for this platform, and it publishes no hosted "
                    "self-serve billing portal, so there is no portal session to open. The "
                    "payment instrument is supplied directly to the provider's checkout "
                    "each time a subscription is bought or renewed, and is not stored by "
                    "VyomQuant — so a different instrument is used by choosing it at the "
                    "next checkout."
                ),
            },
        )
    # No provider at all: a deployment fault, and a different sentence for it.
    raise HTTPException(
        status_code=503,
        detail={
            "error": "PAYMENT_PROVIDER_NOT_CONFIGURED",
            "message": (
                "No payment provider on this deployment holds live credentials, so no "
                "billing portal can be opened and none is invented here. This is a server "
                "configuration fault, not a problem with your subscription."
            ),
        },
    )


# ── POST /api/billing/cancel ─────────────────────────────────────────────────
@router.post("/cancel")
@limiter.limit("5/minute")
async def cancel_subscription(
    request: Request,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    """
    Cancel the user's active subscription at period end.
    Subscription remains active until next_billing_date.
    Server-authoritative: updates profiles.cancel_at_period_end and subscription_status.

    SEC-15: THIS ROUTE IS DELIBERATELY *NOT* GATED ON AAL2, AND THAT IS A DECISION RATHER
    THAN AN OMISSION.
    ---------------------------------------------------------------------------------
    ``require_aal2``'s contract names "Billing/payment mutations", and the other two
    local-state billing mutations -- :func:`resume_subscription` and
    :func:`delete_payment_method` -- now carry it. This one does not, because the money
    moves the other way.

    ``require_aal2`` is a hard 403 for any session at ``aal1``, and MFA enrolment is NOT
    required to hold an account here (AUTH-01 states that consequence deliberately for
    exchange-key mutation: "A customer who has not enrolled a [factor]..." must enrol
    first). Applying it here would mean a paying customer who never enrolled a factor
    CANNOT STOP THEIR OWN BILLING through the product, and would have to contact support
    to stop being charged. That is a consumer-protection harm -- and a dark pattern -- of
    a different kind from the risk it would mitigate, which is an attacker with a stolen
    password cancelling a subscription the victim wanted. The attack costs the victim
    nothing directly, because cancellation takes effect only at period end and
    :func:`resume_subscription` -- which IS gated -- is how it would be reversed.

    So the rule applied across these five routes is the direction of the money, not the
    word "billing":

        starts or resumes billing  ->  gated (or covered by the Razorpay rationale)
        stops billing              ->  never gated

    If MFA enrolment ever becomes mandatory before first payment, this reasoning expires
    and the dependency should be added -- the lockout it avoids cannot happen once every
    paying account has a factor. Until then,
    ``tests/test_sec15_billing_mutations_require_aal2.py`` asserts this route stays
    ungated, so a later well-intentioned "finish wiring SEC-15" cannot silently trap
    customers in a subscription.
    """
    user_id = user["id"]
    # BILL-CANCEL-01: there must be something to cancel. Found 2026-11-20 in the final launch
    # certification: a FREE account's cancel returned 200 "will be cancelled at the end of the
    # current billing period" and wrote subscription_status='cancelled' onto a profile that
    # has no subscription and no billing period -- the only free profile of 185 in that state.
    from backend_app.core.subscription_dependencies import get_plan_context

    context = await get_plan_context(user_id, supabase)
    if str(context.plan or "free").lower() == "free":
        raise HTTPException(
            409,
            {
                "error": "NO_ACTIVE_SUBSCRIPTION",
                "message": "There is no paid subscription on this account to cancel.",
            },
        )
    try:
        from backend_app.core.billing_lifecycle import BillingLifecycle
        sb = _background_sb()

        # ══════════════════════════════════════════════════════════════════════════════
        # BILL-05 / BILL-TRIAL-01: THE PROVIDER IS CALLED FIRST AGAIN, BECAUSE THE
        # GATEWAY NOW RECURS.
        # ══════════════════════════════════════════════════════════════════════════════
        #
        # The block below was removed when Stripe was, and the comment that replaced it stated
        # the exact condition for its return: "If a recurring gateway is ever added back, the
        # provider-first ordering has to come back WITH it. Do not treat this as licence to
        # cancel locally on a provider that recurs." BILL-TRIAL-01 added that gateway.
        #
        # THE DEFECT THIS ORDERING PREVENTS, concretely: a Razorpay Subscription holds a
        # standing debit instruction. Writing `cancel_at_period_end` locally without
        # withdrawing it means the billing page says "cancelled" while the card keeps being
        # charged every period -- the precise failure the Stripe-era code carried, and the
        # worst outcome available on this route, because the customer believes they have
        # stopped paying and has no reason to look again.
        #
        # So: withdraw at the gateway, and only on success move local state. A gateway failure
        # is a 502 saying nothing was cancelled, which is true and actionable, rather than a
        # 200 that is false.
        #
        # A profile with no `gateway_subscription_id` is a one-time-order subscriber. For those
        # there is genuinely no standing instruction to withdraw -- `core.plan_expiry` lapses
        # them when `next_billing_date` passes -- so cancellation remains a local state change,
        # exactly as it was. Both paths exist because both kinds of subscriber exist.
        gateway_subscription_id = None
        profile_status = None
        profile_trial_end = None
        try:
            _cancel_rows = (
                sb.table("profiles")
                .select("gateway_subscription_id,subscription_status,trial_end_date")
                .eq("id", user_id)
                .limit(1)
                .execute()
            ).data or []
            if _cancel_rows:
                gateway_subscription_id = _cancel_rows[0].get("gateway_subscription_id") or None
                profile_status = _cancel_rows[0].get("subscription_status")
                profile_trial_end = _cancel_rows[0].get("trial_end_date")
        except Exception as read_err:  # noqa: BLE001
            # REFUSE. An unreadable profile means this route cannot tell whether a mandate
            # exists, and the two branches are not interchangeable: taking the local-only path
            # on a subscriber who HAS a mandate is the charge-after-cancellation defect above.
            # A 503 asks the customer to retry; a wrong branch bills them silently.
            logger.error(
                "[BILLING] Cancel refused for %s: could not read the subscription state (%s). "
                "Proceeding would risk a local-only cancellation on a live mandate.",
                user_id, read_err,
            )
            raise HTTPException(
                503,
                {
                    "error": "CANCEL_STATE_UNREADABLE",
                    "message": (
                        "Your subscription state could not be read just now, so nothing was "
                        "changed. Please try again in a moment."
                    ),
                },
            ) from read_err

        in_trial = BillingLifecycle.is_in_trial(profile_status, profile_trial_end)

        if gateway_subscription_id:
            from backend_app.core import razorpay_subscriptions as rzp_subs

            # `at_cycle_end=False` DURING THE TRIAL, AND THAT IS NOT A STYLE CHOICE.
            # Inside the trial the "cycle end" IS the moment of the first full debit, so
            # cancelling at cycle end would let that debit happen -- the customer asked not to
            # be charged and would be charged anyway, which is the single thing this feature
            # promises will not occur. After conversion, at-cycle-end is correct: there is a
            # paid period to see out and no further debit is wanted.
            try:
                await rzp_subs.cancel_subscription(
                    gateway_subscription_id, at_cycle_end=not in_trial
                )
            except rzp_subs.RazorpaySubscriptionError as exc:
                logger.error(
                    "[BILLING] Razorpay refused cancellation of subscription %s for user %s: "
                    "%s. NO local state was changed, so the page keeps showing the "
                    "subscription as active -- which is the truth.",
                    gateway_subscription_id, user_id, exc,
                )
                raise HTTPException(
                    502,
                    {
                        "error": "PROVIDER_CANCEL_FAILED",
                        "message": (
                            "We could not cancel your subscription with the payment provider, "
                            "so nothing has changed and your mandate is still active. Please "
                            "try again. If this keeps happening, contact support before your "
                            "next billing date."
                        ),
                    },
                ) from exc

            _update_subscription_row(
                sb,
                gateway_subscription_id,
                {
                    "state": "cancelled",
                    "cancelled_at": datetime.now(timezone.utc).isoformat(),
                    # `ended_at` is left unset on a cancel-at-cycle-end: the subscription has
                    # not ended, it has stopped renewing. The gateway's
                    # `subscription.cancelled` webhook sets it when it actually ends.
                    **({"ended_at": datetime.now(timezone.utc).isoformat()} if in_trial else {}),
                },
            )

        # BILL-05 USED TO CALL THE PROVIDER HERE, AND NO LONGER NEEDS TO.
        #
        # The provider-first ordering existed because Stripe subscriptions RECUR: writing
        # `cancel_at_period_end` locally without telling Stripe meant the card kept being
        # charged while the UI said "cancelled", so the remote call had to succeed before
        # local state moved, and a failure had to surface as 502 PROVIDER_CANCEL_FAILED.
        #
        # Razorpay orders do not recur. This platform creates a one-time order per period
        # (`create_checkout_session`'s razorpay branch) and `core.plan_expiry` lapses the
        # plan when `next_billing_date` passes. There is no standing instruction at the
        # gateway to withdraw, so there is nothing to tell Razorpay and no remote failure
        # mode to guard against -- which is why `_should_cancel_at_stripe` already returned
        # False for this provider before Stripe was removed. Cancellation is therefore a
        # local state change by nature here, not by omission.
        #
        # If a recurring gateway is ever added back, the provider-first ordering has to come
        # back WITH it. Do not treat this as licence to cancel locally on a provider that
        # recurs.
        result = await BillingLifecycle.cancel_subscription(
            user_id=user_id,
            cancel_at_period_end=True,
            supabase=sb,
            # Only once the mandate is actually gone. On the local-only path there was never a
            # gateway subscription to clear.
            clear_gateway_subscription=bool(gateway_subscription_id),
        )
        await invalidate_profile_cache(user_id)
        try:
            from backend_app.core.subscription_dependencies import invalidate_plan_cache

            await invalidate_plan_cache(user_id)
        except Exception:  # noqa: BLE001
            pass
        # Broadcast via WebSocket
        await RealtimeSync.sync_subscription_change(
            user_id, "subscription_cancelled",
            {"cancel_at_period_end": True, "status": "cancelled", "was_in_trial": in_trial}
        )
        # Dispatch cancellation notification
        try:
            from backend_app.core.notification_dispatcher import dispatch_user_notification
            await dispatch_user_notification(
                user_id=user_id,
                event_type="subscription_cancelled",
                category="billing",
                severity="warning",
                title=(
                    "Trial cancelled - you will not be charged" if in_trial
                    else "Subscription Cancellation Scheduled"
                ),
                message=(
                    # The thing a trial canceller most needs confirmed, said first.
                    "Your trial is cancelled and the scheduled automatic payment has been "
                    "stopped. You will not be charged. Your access continues until the end "
                    "of the trial period."
                    if in_trial else
                    "Your subscription will be cancelled at the end of the current billing "
                    "period and will not renew. You can resume anytime before then."
                ),
                metadata={"action_url": "/app/billing"},
            )
        except Exception as notif_err:
            logger.debug(f"[BILLING] cancellation notification error: {notif_err}")
        return {
            "status": "ok",
            "detail": (
                "Trial cancelled. The scheduled automatic payment has been stopped and you "
                "will not be charged."
                if in_trial else result.get("message", "Cancellation scheduled")
            ),
            "cancel_at_period_end": True,
            "was_in_trial": in_trial,
            # Positively confirms the mandate is gone, so the UI can state it rather than
            # implying it. False on the one-time path, where there was never one.
            "autopay_stopped": bool(gateway_subscription_id),
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to cancel subscription for user {user_id}: {e}")
        raise HTTPException(500, f"Cancellation failed: {str(e)}")


# ── POST /api/billing/resume ──────────────────────────────────────────────────
@router.post("/resume")
@limiter.limit("5/minute")
async def resume_subscription(
    request: Request,
    user: dict = Depends(require_aal2),
    supabase: Any = Depends(get_request_supabase),
):
    """
    Reverse a pending cancellation: restore subscription_status to active.
    Server-authoritative: clears cancel_at_period_end and restores active status.

    SEC-15: THIS ENDPOINT REQUIRES AAL2 (MFA).
    ``require_aal2``'s own security contract names "Billing/payment mutations" as a
    surface it MUST cover, and this route RESUMES BILLING -- it is the one of the five
    billing mutations where an attacker holding only a stolen password costs the victim
    real money, by reversing a cancellation the victim chose.

    The asymmetry with :func:`cancel_subscription` is deliberate and is the whole design;
    see that function's docstring. Gating this one is safe because being blocked costs a
    legitimate customer nothing: they cannot un-cancel until they enrol a factor, and
    their subscription continues to run until period end either way. Checkout remains
    available to re-subscribe.

    The product owner's recorded hold rationale for this finding was Razorpay's own
    checkout-time security. That genuinely covers ``create_checkout_session`` and
    ``verify_razorpay_payment``; it does not reach this route, which mutates local
    subscription state and never goes near a payment page.

    Regression: tests/test_sec15_billing_mutations_require_aal2.py
    """
    user_id = user["id"]
    try:
        sb = _background_sb()
        # BILL-TRIAL-01: A WITHDRAWN RAZORPAY MANDATE CANNOT BE REINSTATED, AND THIS ROUTE
        # MUST NOT PRETEND OTHERWISE.
        # ------------------------------------------------------------------------------
        # Cancelling a Razorpay Subscription is TERMINAL -- there is no un-cancel API, and the
        # subscription id is dead once the gateway has processed it. So for a subscriber whose
        # mandate `cancel_subscription` withdrew, clearing `cancel_at_period_end` here would
        # produce a profile that says "active, renewing" with nothing at the gateway to renew
        # it. The customer would then simply stop having a plan on their next billing date,
        # having been told their subscription was resumed.
        #
        # That is the mirror image of the defect the provider-first cancel ordering prevents,
        # and just as expensive: a false statement about billing state that the customer has no
        # reason to re-check. So this route refuses and names re-subscribing as the path --
        # which is honest, and is one checkout away.
        #
        # The local-only path (a one-time-order subscriber) is unchanged and still resumes
        # exactly as before: there was no standing instruction to withdraw, so there is none to
        # reinstate, and `cancel_at_period_end` was the whole of the cancellation.
        try:
            _resume_rows = (
                sb.table("profiles")
                .select("gateway_subscription_id")
                .eq("id", user_id)
                .limit(1)
                .execute()
            ).data or []
            had_gateway_subscription = bool(
                _resume_rows and _resume_rows[0].get("gateway_subscription_id")
            )
        except Exception as read_err:  # noqa: BLE001
            logger.error(
                "[BILLING] Resume refused for %s: subscription state unreadable (%s).",
                user_id, read_err,
            )
            raise HTTPException(
                503,
                {
                    "error": "RESUME_STATE_UNREADABLE",
                    "message": (
                        "Your subscription state could not be read just now, so nothing was "
                        "changed. Please try again in a moment."
                    ),
                },
            ) from read_err

        if had_gateway_subscription:
            # The column is still populated, which means the mandate was NOT withdrawn -- this
            # is a cancel-at-period-end on a converted subscription that Razorpay has not yet
            # processed, so there is nothing local to reverse either. Refused with the reason,
            # rather than writing a status the gateway will contradict.
            raise HTTPException(
                409,
                {
                    "error": "SUBSCRIPTION_CANNOT_BE_RESUMED",
                    "message": (
                        "This subscription is scheduled to stop at the payment provider and "
                        "cannot be reinstated. Your plan stays active until the end of the "
                        "period you have paid for; to continue after that, subscribe again."
                    ),
                },
            )

        # No provider call on this path: a Razorpay ORDER carries no standing instruction to
        # reinstate. Clearing `cancel_at_period_end` locally is the whole operation.
        sb.table("profiles").update({
            "cancel_at_period_end": False,
            "subscription_status": "active",
        }).eq("id", user_id).execute()
        await invalidate_profile_cache(user_id)
        # Broadcast via WebSocket
        await RealtimeSync.sync_subscription_change(
            user_id, "cancellation_reversed",
            {"cancel_at_period_end": False, "status": "active"}
        )
        # Dispatch resumption notification
        try:
            from backend_app.core.notification_dispatcher import dispatch_user_notification
            await dispatch_user_notification(
                user_id=user_id,
                event_type="cancellation_reversed",
                category="billing",
                severity="info",
                title="Subscription Resumed",
                message="Your subscription cancellation has been reversed. Your plan will renew as usual.",
                metadata={"action_url": "/app/billing"},
            )
        except Exception as notif_err:
            logger.debug(f"[BILLING] resume notification error: {notif_err}")
        return {"status": "ok", "detail": "Subscription cancellation reversed. Plan is now active.", "cancel_at_period_end": False}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to resume subscription for user {user_id}: {e}")
        raise HTTPException(500, f"Resume failed: {str(e)}")
