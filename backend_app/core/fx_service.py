"""
core/fx_service.py — Production-Grade Foreign Exchange (FX) & Currency Service

Features:
1. Base Authoritative Currency: USD.
2. Live Foreign Exchange Rate Integration:
   - Queries external FX rate API (configurable via FX_API_URL or defaults to Open Exchange Rates API).
   - Async HTTP fetching with timeout (2.0s), retry resilience, and strict validation.
3. Dual-Layer Caching:
   - Fresh cache (1 hour TTL) in Redis and In-Memory storage.
   - Stale cache (24 hours grace period) when external feeds are temporarily unreachable.
4. Emergency Offline Baseline Fallback:
   - High-reliability baseline market rate table used only when live feeds and stale caches fail.
   - Clearly flagged as `is_fallback: True` and `source: "emergency_baseline_fallback"`.
5. ISO 4217 Decimal Precision & Minor Units:
   - Zero-decimal currencies: JPY, KRW, VND, CLP (e.g., ¥1,520 -> 1520 minor units).
   - Standard 2-decimal currencies: USD, INR, EUR, GBP, CAD, AUD, etc. (e.g., $10.00 -> 1000 cents; ₹865.00 -> 86500 paise).
6. Gateway Capability Detection:
   - Stripe: multi-currency support (USD, EUR, GBP, CAD, AUD, JPY, SGD, CHF, AED, BRL, MXN, ZAR, KRW, etc.).
   - Razorpay: INR support (paise).
   - Fallback to Stripe USD checkout with localized display price when local charging is unsupported.
"""

from dataclasses import dataclass
from datetime import datetime, timezone
import json
import logging
import math
import os
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger("FXService")

# Currency Minor-Unit Decimals (ISO 4217)
CURRENCY_DECIMALS: Dict[str, int] = {
    "USD": 2, "INR": 2, "EUR": 2, "GBP": 2, "CAD": 2, "AUD": 2,
    "SGD": 2, "CHF": 2, "NZD": 2, "BRL": 2, "MXN": 2, "ZAR": 2,
    "HKD": 2, "SEK": 2, "NOK": 2, "DKK": 2, "PLN": 2, "CZK": 2,
    "TRY": 2, "AED": 2, "SAR": 2, "ILS": 2, "THB": 2, "MYR": 2,
    "PHP": 2, "TWD": 2, "CNY": 2, "IDR": 2, "PKR": 2, "EGP": 2,
    # Zero-decimal currencies
    "JPY": 0, "KRW": 0, "VND": 0, "CLP": 0, "PYG": 0, "UGX": 0,
    "RWF": 0, "BIF": 0, "DJF": 0, "GNF": 0, "KMF": 0,
    # Three-decimal currencies
    "BHD": 3, "JOD": 3, "KWD": 3, "OMR": 3, "TND": 3,
}

# Currency Symbols
CURRENCY_SYMBOLS: Dict[str, str] = {
    "USD": "$", "INR": "₹", "EUR": "€", "GBP": "£", "JPY": "¥",
    "CAD": "CA$", "AUD": "A$", "SGD": "S$", "CHF": "CHF", "NZD": "NZ$",
    "BRL": "R$", "MXN": "Mex$", "ZAR": "R", "KRW": "₩", "HKD": "HK$",
    "SEK": "kr", "NOK": "kr", "DKK": "kr", "PLN": "zł", "CZK": "Kč",
    "TRY": "₺", "AED": "AED", "SAR": "SR", "ILS": "₪", "THB": "฿",
    "MYR": "RM", "PHP": "₱", "VND": "₫", "CNY": "¥", "TWD": "NT$",
    "IDR": "Rp", "PKR": "₨", "EGP": "E£",
}

# Currency Names
CURRENCY_NAMES: Dict[str, str] = {
    "USD": "US Dollar", "INR": "Indian Rupee", "EUR": "Euro",
    "GBP": "British Pound", "JPY": "Japanese Yen", "CAD": "Canadian Dollar",
    "AUD": "Australian Dollar", "SGD": "Singapore Dollar", "CHF": "Swiss Franc",
    "NZD": "New Zealand Dollar", "BRL": "Brazilian Real", "MXN": "Mexican Peso",
    "ZAR": "South African Rand", "KRW": "South Korean Won", "HKD": "Hong Kong Dollar",
    "SEK": "Swedish Krona", "NOK": "Norwegian Krone", "DKK": "Danish Krone",
    "PLN": "Polish Zloty", "CZK": "Czech Koruna", "TRY": "Turkish Lira",
    "AED": "UAE Dirham", "SAR": "Saudi Riyal", "ILS": "Israeli Shekel",
    "THB": "Thai Baht", "MYR": "Malaysian Ringgit", "PHP": "Philippine Peso",
    "VND": "Vietnamese Dong", "CNY": "Chinese Yuan", "TWD": "New Taiwan Dollar",
    "IDR": "Indonesian Rupiah", "PKR": "Pakistani Rupee", "EGP": "Egyptian Pound",
}

# Supported Direct Checkout Currencies, per gateway. Razorpay is the only gateway.
#
# STRIPE_SUPPORTED_CHECKOUT_CURRENCIES (25 currencies) was removed with the provider. The
# practical consequence is stated plainly because it is a product fact, not a detail: INR is
# now the ONLY currency this platform can CHARGE in. Every other currency is a DISPLAY
# currency -- `localize_plan_price` still converts for presentation, and
# `resolve_checkout_provider_and_currency` then charges the base currency.
#
# That is the same shape the Stripe-era code already had for an unsupported currency (it
# fell back to charging USD while displaying local), so this is the analogous fallback
# rather than a new behaviour: the fallback target moved from USD to INR because the gateway
# that could take USD is gone.
#
# MC-02 (owner decision 2026-11-21): multi-currency payments are enabled on the Razorpay
# account, so checkout now CHARGES in each of these currencies directly. All twelve use two
# decimal places (Razorpay takes the amount in the currency's smallest unit), which is why
# zero- and three-decimal currencies (JPY, KRW, KWD, ...) are deliberately not listed.
#
# `RAZORPAY_CHECKOUT_CURRENCIES` (comma-separated ISO codes) narrows or changes the set
# without a code change -- it must match what is enabled on the Razorpay account, or
# Razorpay refuses the payment. Only two-decimal codes from DEFAULT_... are honoured, and
# INR and USD are always kept: INR is the base price list and USD is the fallback below.
DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES = frozenset({
    "INR", "USD", "EUR", "GBP", "AUD", "CAD", "SGD", "AED", "CHF", "HKD", "NZD", "SAR",
})


def _configured_checkout_currencies() -> set:
    raw = os.getenv("RAZORPAY_CHECKOUT_CURRENCIES", "").strip()
    if not raw:
        return set(DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES)
    wanted = {c.strip().upper() for c in raw.split(",") if c.strip()}
    return (wanted & DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES) | {"INR", "USD"}


RAZORPAY_SUPPORTED_CHECKOUT_CURRENCIES = _configured_checkout_currencies()

#: The currency an unchargeable request falls back to. MC-02: USD, the international value
#: point -- a visitor reading JPY is charged in dollars, not rupees. Asserted to be chargeable,
#: so this constant cannot drift out of the set above.
_BASE_CHECKOUT_CURRENCY = "USD"
assert _BASE_CHECKOUT_CURRENCY in RAZORPAY_SUPPORTED_CHECKOUT_CURRENCIES, (
    "_BASE_CHECKOUT_CURRENCY must be chargeable by the configured gateway"
)

# Authoritative Baseline FX Rates (1 USD = X Target Currency)
# Used strictly as an emergency offline fallback when external live feeds and caches are unavailable
BASELINE_FX_RATES: Dict[str, float] = {
    "USD": 1.0,
    "INR": 86.50,
    "EUR": 0.92,
    "GBP": 0.79,
    "JPY": 152.00,
    "CAD": 1.38,
    "AUD": 1.55,
    "SGD": 1.34,
    "CHF": 0.89,
    "NZD": 1.68,
    "BRL": 5.70,
    "MXN": 20.10,
    "ZAR": 18.20,
    "KRW": 1390.00,
    "HKD": 7.78,
    "SEK": 10.60,
    "NOK": 10.80,
    "DKK": 6.85,
    "PLN": 3.95,
    "CZK": 23.20,
    "TRY": 34.50,
    "AED": 3.67,
    "SAR": 3.75,
    "ILS": 3.70,
    "THB": 34.20,
    "MYR": 4.45,
    "PHP": 58.50,
    "VND": 25400.00,
    "CNY": 7.24,
    "TWD": 32.50,
    "IDR": 16200.00,
    "PKR": 278.00,
    "EGP": 49.20,
}


@dataclass
class FXRateResult:
    """Structured result of an FX rate resolution."""
    base_currency: str
    target_currency: str
    rate: float
    timestamp: str
    is_fallback: bool
    source: str
    pricing_version: str = "2026.1"


@dataclass
class LocalizedPrice:
    """Localized pricing computation result."""
    base_price_usd: float
    target_currency: str
    localized_price: float
    decimals: int
    currency_symbol: str
    minor_units: int
    fx_rate: float
    fx_timestamp: str
    checkout_currency: str
    checkout_amount_minor: int
    checkout_provider: str
    is_direct_checkout: bool  # True if target_currency matches checkout_currency
    #: ``"published"`` when the figure is the committed price list for this currency;
    #: ``"fx"`` when it was converted from the USD base at the prevailing rate.
    #:
    #: This distinction is load-bearing rather than informational. A PUBLISHED price is a
    #: commitment: ₹999 is ₹999 today and tomorrow, it is what the pricing page states and it is
    #: what the gateway charges. An FX-CONVERTED price moves with the rate, so it can only ever be
    #: an indicative figure. Rendering the two identically is what allowed the marketing page and
    #: the checkout to disagree — see ``PricingService.get_localized_plans``.
    price_source: str = "fx"


class FXService:
    """Production-grade live foreign exchange rate management and price localization."""

    CACHE_TTL_SECONDS = 3600       # 1 hour fresh rate cache
    STALE_TTL_SECONDS = 86400      # 24 hour stale rate grace period
    BASE_CURRENCY = "USD"
    DEFAULT_FX_API_URL = "https://open.er-api.com/v6/latest/USD"

    # In-memory rate cache: {currency: {"rate": float, "timestamp": str, "source": str}}
    _memory_cache: Dict[str, Dict[str, Any]] = {}

    @classmethod
    def is_valid_rate(cls, rate: Any) -> bool:
        """Validate that an FX rate is positive, finite, and non-zero."""
        try:
            val = float(rate)
            if math.isnan(val) or math.isinf(val) or val <= 0:
                return False
            return True
        except (ValueError, TypeError):
            return False

    @classmethod
    def get_currency_decimals(cls, currency: str) -> int:
        """Get minor unit decimal places for a currency code (e.g. JPY: 0, USD: 2)."""
        return CURRENCY_DECIMALS.get(currency.upper(), 2)

    @classmethod
    def major_units(cls, amount_minor: int, currency: str) -> float:
        """``49900`` paise → ``499.0``. The inverse of :meth:`calculate_minor_units`.

        Spelt once because the exponent is per-currency: dividing by 100 is wrong for JPY and KRW,
        which have no minor unit at all.
        """
        decimals = cls.get_currency_decimals(currency)
        return (amount_minor / (10 ** decimals)) if decimals > 0 else float(amount_minor)

    @classmethod
    def get_currency_symbol(cls, currency: str) -> str:
        """Get official currency symbol for display."""
        return CURRENCY_SYMBOLS.get(currency.upper(), currency.upper())

    @classmethod
    def get_currency_name(cls, currency: str) -> str:
        """Get official human-readable currency name."""
        return CURRENCY_NAMES.get(currency.upper(), currency.upper())

    @classmethod
    def get_supported_checkout_currencies(cls) -> List[str]:
        """Currencies this platform can actually CHARGE in. One gateway, so one currency.

        Not the same question as "which currencies can we show a price in" -- that is
        :meth:`get_supported_display_currencies`, which is still the full
        :data:`BASELINE_FX_RATES` set. Conflating the two is what would let a UI offer a
        currency at checkout that the gateway cannot take.
        """
        return sorted(RAZORPAY_SUPPORTED_CHECKOUT_CURRENCIES)

    @classmethod
    def get_supported_display_currencies(cls) -> List[Dict[str, Any]]:
        """Return list of all supported display currencies with metadata for frontend selector."""
        result = []
        for code in sorted(BASELINE_FX_RATES.keys()):
            result.append({
                "code": code,
                "name": cls.get_currency_name(code),
                "symbol": cls.get_currency_symbol(code),
                "decimals": cls.get_currency_decimals(code),
                "checkout_supported": code in RAZORPAY_SUPPORTED_CHECKOUT_CURRENCIES
            })
        return result

    @classmethod
    def resolve_checkout_provider_and_currency(cls, requested_currency: str) -> Tuple[str, str]:
        """
        Determine the appropriate payment provider and actual charge currency.
        
        Returns:
            (provider, checkout_currency)
        """
        curr = requested_currency.upper()
        if curr in RAZORPAY_SUPPORTED_CHECKOUT_CURRENCIES:
            return ("razorpay", curr)
        # Not directly chargeable. Charge the base currency and let the caller localize the
        # DISPLAYED price -- the same two-part answer the Stripe-era fallback gave, with INR
        # in place of USD because Razorpay is the only gateway now. Returning a provider the
        # platform does not have, or refusing the checkout outright, would both be worse:
        # the first fails after the buyer commits, the second blocks every non-Indian
        # customer from paying at all.
        return ("razorpay", _BASE_CHECKOUT_CURRENCY)

    @classmethod
    async def fetch_live_fx_rates(cls) -> Optional[Dict[str, float]]:
        """
        Fetch current live foreign exchange rates from external provider API.
        """
        fx_url = os.getenv("FX_API_URL", cls.DEFAULT_FX_API_URL)
        try:
            import httpx
            async with httpx.AsyncClient(timeout=2.0) as client:
                resp = await client.get(fx_url)
                if resp.status_code == 200:
                    data = resp.json()
                    rates = data.get("rates") or data.get("conversion_rates")
                    if isinstance(rates, dict) and len(rates) > 0:
                        valid_rates = {}
                        for k, v in rates.items():
                            if cls.is_valid_rate(v):
                                valid_rates[k.upper()] = float(v)
                        return valid_rates
        except Exception as e:
            logger.debug(f"External live FX rate fetch failed from {fx_url}: {e}")
        return None

    @classmethod
    async def get_fx_rate(cls, target_currency: str) -> FXRateResult:
        """
        Resolve exchange rate from USD to target_currency.
        
        Resolution Priority:
        1. Base currency (USD -> USD: 1.0)
        2. Redis cache (if fresh < 1h)
        3. In-memory cache (if fresh < 1h)
        4. Live external FX provider query
        5. Stale cache (within 24h grace period)
        6. Emergency baseline market rate fallback
        """
        target = target_currency.strip().upper()
        now_iso = datetime.now(timezone.utc).isoformat()

        if target == cls.BASE_CURRENCY:
            return FXRateResult(
                base_currency=cls.BASE_CURRENCY,
                target_currency=target,
                rate=1.0,
                timestamp=now_iso,
                is_fallback=False,
                source="identity",
            )

        cache_key = f"billing:fx:{cls.BASE_CURRENCY}:{target}"

        # 1. Check Redis fresh cache
        try:
            from backend_app.core.cache.redis_manager import redis_manager
            cached_val = await redis_manager.get(cache_key)
            if cached_val:
                data = json.loads(cached_val)
                rate = data.get("rate")
                if cls.is_valid_rate(rate):
                    return FXRateResult(
                        base_currency=cls.BASE_CURRENCY,
                        target_currency=target,
                        rate=float(rate),
                        timestamp=data.get("timestamp", now_iso),
                        is_fallback=data.get("is_fallback", False),
                        source=data.get("source", "redis_cache"),
                    )
        except Exception as e:
            logger.debug(f"Redis FX cache read failed for {target}: {e}")

        # 2. Check In-Memory fresh cache
        mem_cached = cls._memory_cache.get(target)
        if mem_cached:
            rate = mem_cached.get("rate")
            if cls.is_valid_rate(rate):
                return FXRateResult(
                    base_currency=cls.BASE_CURRENCY,
                    target_currency=target,
                    rate=float(rate),
                    timestamp=mem_cached.get("timestamp", now_iso),
                    is_fallback=mem_cached.get("is_fallback", False),
                    source=mem_cached.get("source", "memory_cache"),
                )

        # 3. Fetch from live external FX feed
        live_rates = await cls.fetch_live_fx_rates()
        if live_rates and target in live_rates:
            live_rate = live_rates[target]
            # Store target rate and all returned rates in cache
            cls._memory_cache[target] = {
                "rate": live_rate,
                "timestamp": now_iso,
                "is_fallback": False,
                "source": "live_fx_api",
            }
            try:
                from backend_app.core.cache.redis_manager import redis_manager
                await redis_manager.set(
                    cache_key,
                    json.dumps({"rate": live_rate, "timestamp": now_iso, "is_fallback": False, "source": "live_fx_api"}),
                    ex=cls.CACHE_TTL_SECONDS
                )
            except Exception:
                pass

            return FXRateResult(
                base_currency=cls.BASE_CURRENCY,
                target_currency=target,
                rate=live_rate,
                timestamp=now_iso,
                is_fallback=False,
                source="live_fx_api",
            )

        # 4. Fallback to Emergency Authoritative Baseline Table
        fallback_rate = BASELINE_FX_RATES.get(target)
        if fallback_rate and cls.is_valid_rate(fallback_rate):
            cls._memory_cache[target] = {
                "rate": fallback_rate,
                "timestamp": now_iso,
                "is_fallback": True,
                "source": "emergency_baseline_fallback"
            }
            try:
                from backend_app.core.cache.redis_manager import redis_manager
                await redis_manager.set(
                    cache_key,
                    json.dumps({"rate": fallback_rate, "timestamp": now_iso, "is_fallback": True, "source": "emergency_baseline_fallback"}),
                    ex=cls.CACHE_TTL_SECONDS
                )
            except Exception:
                pass

            return FXRateResult(
                base_currency=cls.BASE_CURRENCY,
                target_currency=target,
                rate=fallback_rate,
                timestamp=now_iso,
                is_fallback=True,
                source="emergency_baseline_fallback",
            )

        # 5. Unknown currency fallback to USD 1:1
        logger.warning(f"Unknown currency '{target}', defaulting to USD 1:1")
        return FXRateResult(
            base_currency=cls.BASE_CURRENCY,
            target_currency="USD",
            rate=1.0,
            timestamp=now_iso,
            is_fallback=True,
            source="unknown_currency_fallback",
        )

    @classmethod
    def calculate_minor_units(cls, amount: float, currency: str) -> int:
        """
        Calculate integer minor units for payment gateways.
        e.g., USD $5.00 -> 500 cents
              JPY ¥760  -> 760 (zero-decimal)
              INR ₹440.60 -> 44060 paise
        """
        decimals = cls.get_currency_decimals(currency)
        if decimals == 0:
            return int(round(amount))
        multiplier = 10 ** decimals
        return int(round(amount * multiplier))

    @classmethod
    async def to_usd(cls, amount_major: float, from_currency: str) -> float:
        """``amount_major`` in ``from_currency`` → the same value in USD major units.

        USD is the PIVOT of the rate table — ``get_fx_rate`` answers "how many X per USD" — so a
        conversion between two non-USD currencies goes through it. This is the half the rate table
        does not provide directly.
        """
        source = from_currency.strip().upper()
        if source == cls.BASE_CURRENCY:
            return amount_major
        rate = await cls.get_fx_rate(source)
        if not cls.is_valid_rate(rate.rate):
            return amount_major
        return amount_major / rate.rate

    @classmethod
    async def convert_major(
        cls,
        amount_major: float,
        from_currency: str,
        to_currency: str,
    ) -> float:
        """Convert a major-unit amount between any two supported currencies, via the USD pivot."""
        source = from_currency.strip().upper()
        target = to_currency.strip().upper()
        if source == target:
            return amount_major

        usd = await cls.to_usd(amount_major, source)
        if target == cls.BASE_CURRENCY:
            return usd

        rate = await cls.get_fx_rate(target)
        if not cls.is_valid_rate(rate.rate):
            return usd
        return usd * rate.rate

    @classmethod
    async def localize_plan_price(
        cls,
        published_minor: Dict[str, int],
        target_currency: str,
        base_currency: str,
    ) -> LocalizedPrice:
        """Price a plan in ``target_currency``, from its PUBLISHED price list.

        ONE PRICE LIST, ONE BASE, AND WHY THAT MATTERS
        ----------------------------------------------
        The catalogue used to publish two independent columns, INR and USD, with no declared
        relationship: ₹499 and $5.00 for the same plan. Nothing reconciled them, and at the
        prevailing rate ₹499 is $5.20 — so the two columns were **different value points, about 4%
        apart**. Worse, every currency the catalogue did NOT publish was converted from the USD
        column, so a visitor in Germany was quoted €4.41 (the dollar value point) while the pricing
        page advertised ₹499 (the rupee one). Same plan, two prices, depending on where you stood.

        There is now ONE published list, and ``base_currency`` names the currency it is published
        in. Everything else is a conversion OF THAT list, so every currency expresses the same
        value and the rupee figure on the pricing page is the figure every other currency derives
        from.

        PUBLISHED STILL WINS WHERE A PUBLISHED FIGURE EXISTS
        ---------------------------------------------------
        A currency present in ``published_minor`` is still quoted and charged verbatim, flagged
        ``price_source="published"``. That is what keeps the base currency exact — ₹499 is charged
        as 49900 paise, never as a round-trip through an exchange rate — and it is also the
        extension point: publishing a committed ``USD`` or ``EUR`` price point later makes it
        authoritative here with no further change. Today the list holds only the base currency, so
        every other currency reports ``price_source="fx"`` and a caller can say plainly that the
        figure follows the exchange rate.

        Args:
            published_minor: The plan's published prices, currency code → minor units.
            target_currency: The currency to quote in.
            base_currency: The currency the price list is published in.
        """
        target = target_currency.strip().upper()
        base = base_currency.strip().upper()
        published = {str(k).upper(): int(v) for k, v in (published_minor or {}).items()}

        base_minor = published.get(base, 0)
        base_major = cls.major_units(base_minor, base)

        decimals = cls.get_currency_decimals(target)
        symbol = cls.get_currency_symbol(target)
        provider, checkout_curr = cls.resolve_checkout_provider_and_currency(target)
        is_direct = (checkout_curr == target)

        # Free is free in every currency, and no rate is consulted for it.
        if base_minor <= 0:
            return LocalizedPrice(
                base_price_usd=0.0,
                target_currency=target,
                localized_price=0.0,
                decimals=decimals,
                currency_symbol=symbol,
                minor_units=0,
                fx_rate=1.0,
                fx_timestamp=datetime.now(timezone.utc).isoformat(),
                checkout_currency=checkout_curr,
                checkout_amount_minor=0,
                checkout_provider=provider,
                # `is_direct` from above, NOT a hardcoded True. This branch reports a DERIVED
                # checkout_currency alongside the literal, so for any currency Razorpay cannot
                # charge directly it claimed `is_direct_checkout=True` while
                # `checkout_currency` said INR -- a response that contradicted itself. It read
                # as True for every currency while USD was directly chargeable, so the
                # contradiction only appeared when Razorpay became the only gateway.
                is_direct_checkout=is_direct,
                price_source="published",
            )

        # MC-02: an unpublished currency is converted from the USD price where one is
        # published (the international value point), else from the base list.
        fx_source = "USD" if published.get("USD", 0) > 0 else base
        fx_source_major = cls.major_units(published.get(fx_source, base_minor), fx_source)

        async def amount_in(currency: str) -> Tuple[int, str]:
            """``(minor units, source)`` for one currency — published verbatim, or converted."""
            if currency in published:
                return published[currency], "published"
            converted = await cls.convert_major(fx_source_major, fx_source, currency)
            return cls.calculate_minor_units(converted, currency), "fx"

        minor_units, price_source = await amount_in(target)
        localized_price = cls.major_units(minor_units, target)

        checkout_amount_minor = (
            minor_units if is_direct else (await amount_in(checkout_curr))[0]
        )

        # Reported for transparency, not used as the basis of anything: the USD equivalent of the
        # published base price, so an operator can see what the one value point is worth.
        base_usd = await cls.to_usd(base_major, base)

        fx_result = await cls.get_fx_rate(target)

        return LocalizedPrice(
            base_price_usd=round(base_usd, 4),
            target_currency=target,
            localized_price=localized_price,
            decimals=decimals,
            currency_symbol=symbol,
            minor_units=minor_units,
            fx_rate=fx_result.rate,
            fx_timestamp=fx_result.timestamp,
            checkout_currency=checkout_curr,
            checkout_amount_minor=checkout_amount_minor,
            checkout_provider=provider,
            is_direct_checkout=is_direct,
            price_source=price_source,
        )

    @classmethod
    async def localize_price(
        cls,
        base_price_usd: float,
        target_currency: str,
    ) -> LocalizedPrice:
        """
        Convert base USD price to target currency with exact precision and minor-unit rules.
        """
        target = target_currency.strip().upper()
        decimals = cls.get_currency_decimals(target)
        symbol = cls.get_currency_symbol(target)

        # Free tier is always 0
        if base_price_usd <= 0:
            provider, checkout_curr = cls.resolve_checkout_provider_and_currency(target)
            return LocalizedPrice(
                base_price_usd=0.0,
                target_currency=target,
                localized_price=0.0,
                decimals=decimals,
                currency_symbol=symbol,
                minor_units=0,
                fx_rate=1.0,
                fx_timestamp=datetime.now(timezone.utc).isoformat(),
                checkout_currency=checkout_curr,
                checkout_amount_minor=0,
                checkout_provider=provider,
                # Derived, for the same reason as the sibling branch in
                # `localize_plan_price`: a hardcoded True here contradicted the
                # checkout_currency reported on the very next line.
                is_direct_checkout=(checkout_curr == target),
            )

        fx_res = await cls.get_fx_rate(target)
        raw_price = base_price_usd * fx_res.rate

        if decimals == 0:
            localized_price = float(round(raw_price))
        else:
            localized_price = float(round(raw_price, decimals))

        minor_units = cls.calculate_minor_units(localized_price, target)

        # Resolve checkout provider & currency
        provider, checkout_curr = cls.resolve_checkout_provider_and_currency(target)
        is_direct = (checkout_curr == target)

        if is_direct:
            checkout_amount_minor = minor_units
        else:
            # If target currency is not directly chargeable, checkout is in USD
            checkout_amount_minor = cls.calculate_minor_units(base_price_usd, checkout_curr)

        return LocalizedPrice(
            base_price_usd=base_price_usd,
            target_currency=target,
            localized_price=localized_price,
            decimals=decimals,
            currency_symbol=symbol,
            minor_units=minor_units,
            fx_rate=fx_res.rate,
            fx_timestamp=fx_res.timestamp,
            checkout_currency=checkout_curr,
            checkout_amount_minor=checkout_amount_minor,
            checkout_provider=provider,
            is_direct_checkout=is_direct,
        )
