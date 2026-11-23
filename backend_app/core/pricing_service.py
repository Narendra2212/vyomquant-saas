"""
core/pricing_service.py — Production-Grade Country-Aware Pricing & Currency Localization

Determines authoritative pricing and currency for SaaS users:
1. Manual override (query param / UI selection)
2. User profile preference (Supabase profiles.preferred_currency)
3. Server-side trusted IP geolocation (CountryDetector)
4. USD fallback (default)

Integrates:
- SubscriptionEngine (canonical base plan pricing)
- CountryDetector (trusted IP extraction & country mapping)
- FXService (exchange rates, minor units, precision, gateway routing)
"""

import asyncio
import inspect
import logging
from typing import Any, Dict, List, Optional
from fastapi import Request

from backend_app.core.country_detection import CountryDetector, COUNTRY_TO_CURRENCY
from backend_app.core.fx_service import (
    FXService,
    BASELINE_FX_RATES,
    RAZORPAY_SUPPORTED_CHECKOUT_CURRENCIES,
)
from backend_app.core.subscription_engine import (
    PRICE_BASE_CURRENCY,
    Plan,
    SubscriptionEngine,
)

logger = logging.getLogger("PricingService")


class Currency:
    """Supported currencies."""
    USD = "USD"
    INR = "INR"
    EUR = "EUR"
    GBP = "GBP"
    JPY = "JPY"
    CAD = "CAD"
    AUD = "AUD"
    SGD = "SGD"
    CHF = "CHF"
    NZD = "NZD"
    BRL = "BRL"
    MXN = "MXN"
    ZAR = "ZAR"
    KRW = "KRW"
    HKD = "HKD"
    SEK = "SEK"
    NOK = "NOK"
    DKK = "DKK"
    PLN = "PLN"
    CZK = "CZK"
    TRY = "TRY"
    AED = "AED"


class PricingService:
    """Country-aware pricing and currency localization engine."""

    @staticmethod
    def get_currency_symbol(currency: str) -> str:
        """Get currency symbol."""
        return FXService.get_currency_symbol(currency)

    @staticmethod
    def country_to_currency(country_code: str) -> str:
        """Convert ISO-2 country code to currency."""
        return CountryDetector.get_country_currency(country_code)

    @staticmethod
    async def determine_pricing_context(
        user_id: Optional[str] = None,
        supabase: Any = None,
        request: Optional[Request] = None,
        currency_override: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Resolve complete localized pricing context.
        
        Priority:
        1. Explicit currency override (if valid)
        2. Saved user profile preference (profiles.preferred_currency)
        3. Trusted client IP country detection
        4. USD default fallback
        """
        detected_country = "US"
        currency_source = "fallback"
        resolved_currency = "USD"

        # Step 1: Detect country from trusted server-side client IP
        if request:
            client_ip = CountryDetector.extract_client_ip(request)
            detected_country = CountryDetector.detect_country_from_ip(client_ip, request)
            detected_currency = CountryDetector.get_country_currency(detected_country)
            resolved_currency = detected_currency
            currency_source = "ip"
            logger.debug(f"Detected IP country: {detected_country} -> {detected_currency}")

        # Step 2: Check saved user preference if user is authenticated
        if user_id and supabase:
            try:
                query_res = (
                    supabase.table("profiles")
                    .select("preferred_currency, billing_currency")
                    .eq("id", user_id)
                    .limit(1)
                    .execute()
                )
                resp = await query_res if inspect.isawaitable(query_res) else query_res
                if resp and hasattr(resp, "data") and resp.data:
                    row = resp.data[0]
                    pref = row.get("preferred_currency")
                    if pref and pref.upper() in BASELINE_FX_RATES:
                        resolved_currency = pref.upper()
                        currency_source = "user_preference"
            except Exception as e:
                logger.debug(f"Could not read user currency preference: {e}")

        # Step 3: Explicit currency override takes highest precedence if provided
        if currency_override:
            clean_override = currency_override.strip().upper()
            if clean_override in BASELINE_FX_RATES:
                resolved_currency = clean_override
                currency_source = "manual_override"

        # Step 4: Resolve FX rate & gateway routing
        fx_result = await FXService.get_fx_rate(resolved_currency)
        provider, checkout_curr = FXService.resolve_checkout_provider_and_currency(resolved_currency)
        is_direct = (checkout_curr == resolved_currency)

        return {
            "country": detected_country,
            "country_name": CountryDetector.get_country_name(detected_country),
            "currency": resolved_currency,
            "currency_symbol": FXService.get_currency_symbol(resolved_currency),
            # The currency the PRICE LIST is published in, which is not the same thing as the
            # pivot currency of the rate table (`FXService.BASE_CURRENCY`, USD). Reporting the
            # pivot here is what let a client believe the published price was a dollar figure.
            "base_currency": PRICE_BASE_CURRENCY,
            "fx_rate": fx_result.rate,
            # FX-META-01: `fx_rate` is quoted from the rate table's pivot (USD), not from
            # `base_currency` (the INR price list), so state which one it is.
            "fx_rate_base": FXService.BASE_CURRENCY,
            "fx_rate_timestamp": fx_result.timestamp,
            "currency_source": currency_source,
            "checkout_currency": checkout_curr,
            "checkout_currency_symbol": FXService.get_currency_symbol(checkout_curr),
            "checkout_provider": provider,
            "is_direct_checkout": is_direct,
            "decimals": FXService.get_currency_decimals(resolved_currency),
            "is_fallback": fx_result.is_fallback,
        }

    @staticmethod
    async def determine_currency(
        user_id: str,
        supabase: Any,
        request: Optional[Request] = None,
    ) -> str:
        """Backward-compatible helper returning simple currency string."""
        context = await PricingService.determine_pricing_context(user_id, supabase, request)
        return context["currency"]

    @staticmethod
    def _major(minor: int, currency: str) -> float:
        """Minor units → major units for a currency. ``49900`` INR → ``499.0``."""
        decimals = FXService.get_currency_decimals(currency)
        return (minor / (10 ** decimals)) if decimals > 0 else float(minor)

    @staticmethod
    async def get_localized_plans(
        pricing_context: Dict[str, Any],
    ) -> Dict[str, Any]:
        """The plan catalogue, localized, with both billing intervals.

        PUBLISHED PRICES, NOT CONVERTED ONES
        ------------------------------------
        This used to run the USD figure through ``FXService.localize_price`` for every currency,
        including the ones the catalogue publishes a committed price for. The result was that
        ``GET /api/billing/plans`` answered roughly ₹865 for the plan whose published price is
        ₹999 — so the marketing page (which hardcoded the published figure precisely because this
        endpoint disagreed with it) and the billing page showed two different prices for the same
        plan, and the figure moved with the exchange rate.

        :meth:`FXService.localize_plan_price` fixes that at the root: a currency the catalogue
        publishes is quoted and charged verbatim, and only a currency it does not publish is
        converted. Each plan carries ``price_source`` so a client can state which it is looking at.

        BOTH INTERVALS, IN ONE PAYLOAD
        ------------------------------
        ``monthly`` and ``annual`` are priced side by side rather than behind a query parameter, so
        a monthly/annual toggle is a client-side render of two figures the server already sent
        rather than a second request that could arrive with a different exchange rate than the
        first. ``annual`` is ``None`` for a plan with no published annual price (Free, and the
        custom tier), which is what stops a client inventing one by multiplying.
        """
        currency = pricing_context["currency"]
        plans = SubscriptionEngine.get_all_plans()
        frontend_plans = []

        base_currency = PRICE_BASE_CURRENCY
        for plan in plans:
            base_minor = plan.pricing.get(base_currency, 0)
            localized_calc = await FXService.localize_plan_price(
                plan.pricing, currency, base_currency
            )

            annual_payload = None
            if plan.pricing_annual and plan.pricing_annual.get(base_currency, 0) > 0:
                annual_calc = await FXService.localize_plan_price(
                    plan.pricing_annual, currency, base_currency
                )
                monthly_equivalent = annual_calc.minor_units / 12 if annual_calc.minor_units else 0
                annual_payload = {
                    "localized_price": annual_calc.localized_price,
                    "minor_units": annual_calc.minor_units,
                    "checkout_price": PricingService._major(
                        annual_calc.checkout_amount_minor, annual_calc.checkout_currency
                    ),
                    # BILL-TRIAL-01: the EXACT minor-unit figure an annual mandate debits.
                    # Sent alongside `checkout_price` rather than left to be recovered from it,
                    # because recovering minor units by multiplying a rounded major figure by
                    # 100 reintroduces the float-money defect MONEY-02 removed — and this is
                    # the number a customer is told they will be charged.
                    "checkout_amount_minor": annual_calc.checkout_amount_minor,
                    "checkout_currency": annual_calc.checkout_currency,
                    "checkout_provider": annual_calc.checkout_provider,
                    "price_source": annual_calc.price_source,
                    # The per-month figure an annual plan works out to, rounded to the currency's
                    # own precision. Sent by the server so a monthly/annual toggle does not have to
                    # divide — a client dividing would round differently from the charge.
                    "monthly_equivalent": round(
                        PricingService._major(round(monthly_equivalent), currency),
                        FXService.get_currency_decimals(currency),
                    ),
                    # Whole percent saved against twelve months at the monthly rate. `None` rather
                    # than 0 when the monthly price is unknown, so no discount is ever implied.
                    "savings_percent": (
                        round(
                            100
                            - (annual_calc.minor_units * 100) / (localized_calc.minor_units * 12)
                        )
                        if localized_calc.minor_units
                        else None
                    ),
                }

            frontend_plans.append({
                "id": plan.id,
                "name": plan.name,
                "description": plan.description,
                "features": plan.features,
                "quotas": plan.quotas,
                # ── The ladder, so a client renders the journey without a local plan table ──
                "tier": plan.tier,
                "journey": plan.journey,
                "tagline": plan.tagline,
                "badge": plan.badge,
                "cta_label": plan.cta_label,
                "cta_secondary": plan.cta_secondary,
                "rank": plan.rank,
                "upgrade_to": plan.upgrade_to,
                "is_custom_priced": plan.is_custom_priced,
                "creator_revenue_share_percent": plan.creator_revenue_share_percent,
                # The PUBLISHED price and the currency it is published in — the rupee list every
                # other currency is derived from. This used to be the USD column, which was a
                # second, unreconciled price list; see `subscription_engine.PRICE_BASE_CURRENCY`.
                "base_price": FXService.major_units(base_minor, base_currency),
                "base_currency": base_currency,
                "base_currency_symbol": FXService.get_currency_symbol(base_currency),
                "localized_price": localized_calc.localized_price,
                "currency": currency,
                "currency_symbol": localized_calc.currency_symbol,
                "decimals": localized_calc.decimals,
                "minor_units": localized_calc.minor_units,
                "price_source": localized_calc.price_source,
                "checkout_price": PricingService._major(
                    localized_calc.checkout_amount_minor, localized_calc.checkout_currency
                ),
                "checkout_currency": localized_calc.checkout_currency,
                "checkout_currency_symbol": FXService.get_currency_symbol(localized_calc.checkout_currency),
                "checkout_provider": localized_calc.checkout_provider,
                "is_direct_checkout": localized_calc.is_direct_checkout,
                "annual": annual_payload,
                # The catalogue's own badge decides this, rather than a hardcoded plan id. The
                # previous `plan.id == "pro"` was a second place the ladder was encoded.
                "recommended": plan.badge == "MOST POPULAR",
                # ── BILL-TRIAL-01: the trial offer, per plan and per interval ──
                #
                # Two payloads rather than one because the RENEWAL figure differs between them
                # and the trial charge does not. A single payload would force the client to
                # pick a renewal amount for whichever interval the toggle happens to be on,
                # which is a price decision, and price decisions do not belong in the browser.
                #
                # `None` for Free and the custom tier, so a card cannot render a trial badge
                # for a plan that has none — `trial_terms` returns None for exactly those and
                # this is a direct pass-through of that answer.
                #
                # `renewal_amount_minor` is passed in from the LOCALISED calculation above, not
                # left to the catalogue. For a currency the catalogue publishes they agree; for
                # one it does not, the catalogue has no figure and would send null, while the
                # figure the mandate will actually debit is the FX-converted one computed here.
                # Sending null would leave the UI unable to state the debit amount, and
                # `lib/trialState.js` correctly renders no trial at all without it.
                "trial": SubscriptionEngine.trial_terms(
                    plan.id, "month", localized_calc.checkout_currency,
                    renewal_amount_minor=localized_calc.checkout_amount_minor,
                ),
                "trial_annual": (
                    SubscriptionEngine.trial_terms(
                        plan.id, "year", annual_payload["checkout_currency"],
                        renewal_amount_minor=annual_payload["checkout_amount_minor"],
                    )
                    if annual_payload
                    else None
                ),
            })

        return {
            "country": pricing_context["country"],
            "country_name": pricing_context["country_name"],
            "currency": pricing_context["currency"],
            "currency_symbol": pricing_context["currency_symbol"],
            "base_currency": pricing_context["base_currency"],
            "fx_rate": pricing_context["fx_rate"],
            "fx_rate_base": pricing_context.get("fx_rate_base", FXService.BASE_CURRENCY),
            "fx_rate_timestamp": pricing_context["fx_rate_timestamp"],
            "currency_source": pricing_context["currency_source"],
            "checkout_currency": pricing_context["checkout_currency"],
            "checkout_currency_symbol": pricing_context["checkout_currency_symbol"],
            "checkout_provider": pricing_context["checkout_provider"],
            "is_direct_checkout": pricing_context["is_direct_checkout"],
            "supported_currencies": FXService.get_supported_display_currencies(),
            "plans": frontend_plans,
        }

    @staticmethod
    async def set_user_currency_preference(
        user_id: str,
        currency: str,
        supabase: Any,
    ) -> bool:
        """
        Persist user's manual currency preference in Supabase profiles.
        """
        clean_curr = currency.strip().upper()
        if clean_curr not in BASELINE_FX_RATES:
            logger.error(f"Invalid or unsupported currency preference: {currency}")
            return False

        if not supabase:
            return False

        try:
            res = (
                supabase.table("profiles")
                .update({"preferred_currency": clean_curr})
                .eq("id", user_id)
                .execute()
            )
            if inspect.isawaitable(res):
                await res

            # Invalidate cached currency
            try:
                from backend_app.core.cache.redis_manager import redis_manager
                await redis_manager.delete(f"billing:currency:{user_id}")
            except Exception:
                pass

            logger.info(f"Updated currency preference for user {user_id}: {clean_curr}")
            return True
        except Exception as e:
            logger.error(f"Failed to save currency preference for user {user_id}: {e}")
            return False
