#!/usr/bin/env python3
"""Publish the platform-listed strategy catalog to the Marketplace (migration 092).

WHAT IT DOES, PER CATALOG ENTRY
-------------------------------
Every step a creator's listing goes through, run as the platform account:

1. ``POST /api/strategies``                        create the strategy from its catalog graph
2. ``POST /api/strategies/{id}/backtests/execute`` five 100-day evidence windows, then one long
                                                   headline run, on the production backtester
                                                   and its public historical exchange feed
3. ``POST /api/library``                           publish the listing (the route labels it
                                                   ``listing_source='platform'``)
4. ``POST /api/library/submissions``               the Eligibility_Gate and evidence validator;
                                                   for a platform account every criterion
                                                   applies except live-trading history
5. ``POST .../price-range`` + ``.../price``        the pricing evaluator's recommended price
                                                   (tiered by the measured evidence), in INR
6. admin approve + publish                         ``submission_service.apply_admin_action``,
                                                   in-process, recorded and audited like any
                                                   Admin_Reviewer action
7. disclosures                                     pairs, exchange, risk class, leverage and the
                                                   "backtest results, not live trading" notice

Nothing is written straight into a listing table: every figure comes from a backtest the
production runtime ran during this script, and every admission goes through the same gate,
evidence copy and state machine as a creator's. Strategies that lost money in their backtests
are listed with those losses.

IDEMPOTENT
----------
Each step looks for its own result first (strategy by name, backtests by window, listing by
source strategy, submission by listing), so a re-run after an interruption resumes where it
stopped and never duplicates anything.

RUNNING IT
----------
In the API's own environment (the ECS task definition), where ``SUPABASE_URL``,
``SUPABASE_ANON_KEY`` and ``SUPABASE_SERVICE_ROLE_KEY`` are set::

    python scripts/seed_platform_catalog.py --api-base https://api.vyomquant.in

``--only SLUG`` (repeatable) limits the run; ``--plan`` prints what would be done and changes
nothing. The platform account's password is generated for this run, held in memory only, and
never printed.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import secrets
import sys
import time
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx  # noqa: E402

from scripts import platform_catalog as catalog  # noqa: E402

#: The day the evidence windows end on. Fixed, not "today", so a re-run measures the same
#: windows and finds the backtests it already ran.
DEFAULT_ANCHOR = date(2026, 11, 30)

DEFAULT_EMAIL = "platform-catalog@vyomquant.in"
PLATFORM_LABEL = "VyomQuant platform catalog"

#: Raised above the catalog size, so the platform account's own quotas never stop a run. Only
#: ever honoured upward by the subscription engine.
PLATFORM_LIMIT_OVERRIDES = {
    "strategies": 200,
    "strategy_versions": 50,
    "backtests": 3000,
    "marketplace_published": 200,
}

#: Seconds between backtest calls: the execute route allows 10 a minute per caller.
BACKTEST_PACE_SECONDS = 7.0

INVESTOR_DISCLOSURE = (
    "Platform-listed strategy, built and published by VyomQuant. Every performance figure on "
    "this listing is a backtest on historical Binance spot data, measured by the VyomQuant "
    "backtester with fees and slippage; none is live trading. Backtests do not predict future "
    "results, and a strategy can lose money. How it was chosen: its settings were picked by a "
    "search on March 2024 to July 2025 data, and it is listed only because it was also "
    "profitable on the later period these figures cover, which that search never used; many "
    "other candidates failed that test and are not listed. Subscription fees for this listing "
    "are paid to VyomQuant."
)


RETIRE_REASON = (
    "Retired from the platform catalog: replaced by strategies whose settings were chosen on "
    "earlier data and that were also profitable on the later data their listings show."
)


class SeedError(RuntimeError):
    pass


def _log(msg: str) -> None:
    print(f"[seed {datetime.now(timezone.utc).strftime('%H:%M:%S')}] {msg}", flush=True)


def _env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise SeedError(f"{name} is not set")
    return value


def _rows(resp: Any) -> List[Dict[str, Any]]:
    data = getattr(resp, "data", None)
    return [r for r in (data or []) if isinstance(r, dict)]


# ---------------------------------------------------------------------------
# The platform account
# ---------------------------------------------------------------------------


class PlatformAccount:
    def __init__(self, supabase_url: str, anon_key: str, service_key: str, svc: Any):
        self.auth = supabase_url.rstrip("/") + "/auth/v1"
        self.anon_key = anon_key
        self.service_key = service_key
        self.svc = svc
        self.user_id: Optional[str] = None
        self.access_token: Optional[str] = None

    def _admin_headers(self) -> Dict[str, str]:
        return {"apikey": self.service_key, "Authorization": f"Bearer {self.service_key}"}

    def ensure(self, email: str) -> str:
        """Find or create the platform auth user, register it, and give it a fresh password."""
        existing = _rows(
            self.svc.table("platform_accounts").select("user_id").limit(1).execute()
        )
        password = secrets.token_urlsafe(32)
        with httpx.Client(timeout=30) as http:
            if existing:
                self.user_id = str(existing[0]["user_id"])
                r = http.put(
                    f"{self.auth}/admin/users/{self.user_id}",
                    headers=self._admin_headers(),
                    json={"password": password},
                )
                if r.status_code >= 300:
                    raise SeedError(f"could not rotate the platform password: {r.status_code}")
            else:
                r = http.post(
                    f"{self.auth}/admin/users",
                    headers=self._admin_headers(),
                    json={
                        "email": email,
                        "password": password,
                        # A system account: there is no inbox to confirm, and no person signs in.
                        "email_confirm": True,
                        "user_metadata": {"display_name": catalog.PLATFORM_ACCOUNT_DISPLAY_NAME},
                        "app_metadata": {"platform_account": True},
                    },
                )
                if r.status_code >= 300:
                    raise SeedError(
                        f"could not create the platform user: {r.status_code} {r.text[:200]}"
                    )
                self.user_id = str(r.json()["id"])
                self.svc.table("platform_accounts").insert(
                    {"user_id": self.user_id, "label": PLATFORM_LABEL}
                ).execute()
                _log(f"created platform account {self.user_id}")

            self.svc.table("profiles").upsert(
                {
                    "id": self.user_id,
                    "display_name": catalog.PLATFORM_ACCOUNT_DISPLAY_NAME,
                    "subscription_tier": "scale",
                    "subscription_status": "active",
                    "plan_limit_overrides": PLATFORM_LIMIT_OVERRIDES,
                },
                on_conflict="id",
            ).execute()

            r = http.post(
                f"{self.auth}/token?grant_type=password",
                headers={"apikey": self.anon_key},
                json={"email": self._email_of(http), "password": password},
            )
            if r.status_code >= 300:
                raise SeedError(f"platform sign-in failed: {r.status_code}")
            self.access_token = r.json()["access_token"]
        return self.user_id

    def _email_of(self, http: httpx.Client) -> str:
        r = http.get(f"{self.auth}/admin/users/{self.user_id}", headers=self._admin_headers())
        if r.status_code >= 300:
            raise SeedError(f"could not read the platform user: {r.status_code}")
        return r.json()["email"]


# ---------------------------------------------------------------------------
# The API client, as the platform account
# ---------------------------------------------------------------------------


class Api:
    def __init__(self, base: str, token: str):
        self.http = httpx.Client(
            base_url=base.rstrip("/"),
            headers={"Authorization": f"Bearer {token}"},
            timeout=httpx.Timeout(600, connect=30),
        )

    def call(self, method: str, path: str, body: Optional[dict] = None) -> Dict[str, Any]:
        for attempt in range(6):
            r = self.http.request(method, path, json=body)
            if r.status_code == 429:
                wait = float(r.headers.get("Retry-After") or 20) + 2
                _log(f"rate limited on {path}; waiting {wait:.0f}s")
                time.sleep(wait)
                continue
            if r.status_code >= 500 and attempt < 2:
                time.sleep(10)
                continue
            if r.status_code >= 300:
                raise SeedError(f"{method} {path} -> {r.status_code}: {r.text[:400]}")
            return r.json() if r.content else {}
        raise SeedError(f"{method} {path} kept answering 429")


# ---------------------------------------------------------------------------
# One entry
# ---------------------------------------------------------------------------


def _iso_start(d: date) -> str:
    return f"{d.isoformat()}T00:00:00Z"


def _iso_end(d: date) -> str:
    return f"{d.isoformat()}T23:59:59Z"


def _same_day(value: Any, d: date) -> bool:
    return isinstance(value, str) and value[:10] == d.isoformat()


class Seeder:
    def __init__(self, api: Api, svc: Any, user_id: str, anchor: date):
        self.api = api
        self.svc = svc
        self.user_id = user_id
        self.anchor = anchor

    # -- 1. strategy -----------------------------------------------------------------
    def strategy(self, entry: catalog.PlatformStrategy) -> Dict[str, Any]:
        rows = _rows(
            self.svc.table("strategies")
            .select("id,name")
            .eq("user_id", self.user_id)
            .eq("name", entry.name)
            .limit(1)
            .execute()
        )
        if rows:
            return {"id": rows[0]["id"]}
        created = self.api.call("POST", "/api/strategies", catalog.build_payload(entry))
        if not created.get("version_saved"):
            raise SeedError(f"{entry.slug}: strategy saved without a version: {created}")
        _log(f"{entry.slug}: created strategy {created['id']}")
        return created

    def _current_version_id(self, strategy_id: str) -> str:
        rows = _rows(
            self.svc.table("strategy_versions")
            .select("id")
            .eq("strategy_id", strategy_id)
            .eq("is_current", True)
            .limit(1)
            .execute()
        )
        if not rows:
            raise SeedError(f"strategy {strategy_id} has no current version")
        return str(rows[0]["id"])

    # -- 2. backtests ----------------------------------------------------------------
    def backtests(self, entry: catalog.PlatformStrategy, strategy_id: str) -> List[str]:
        version_id = self._current_version_id(strategy_id)
        done = _rows(
            self.svc.table("strategy_backtests")
            .select("id,start_date,end_date,status,total_trades")
            .eq("strategy_id", strategy_id)
            .eq("user_id", self.user_id)
            .eq("status", "completed")
            .execute()
        )

        def find(window):
            for row in done:
                if _same_day(row.get("start_date"), window[0]) and _same_day(
                    row.get("end_date"), window[1]
                ):
                    return str(row["id"])
            return None

        evidence = []
        plan = catalog.evidence_windows(self.anchor) + [catalog.headline_window(entry, self.anchor)]
        for i, window in enumerate(plan):
            existing = find(window)
            if existing:
                if i < catalog.EVIDENCE_WINDOW_COUNT:
                    evidence.append(existing)
                continue
            res = self.api.call(
                "POST",
                f"/api/strategies/{strategy_id}/backtests/execute",
                {
                    "version_id": version_id,
                    "start_date": _iso_start(window[0]),
                    "end_date": _iso_end(window[1]),
                },
            )
            backtest_id = res.get("backtest_id") or (res.get("results") or {}).get("backtest_id")
            if not backtest_id:
                raise SeedError(f"{entry.slug}: backtest returned no id: {str(res)[:300]}")
            trades = (res.get("results") or {}).get("total_trades")
            _log(f"{entry.slug}: backtest {window[0]}..{window[1]} -> {trades} trades")
            if i < catalog.EVIDENCE_WINDOW_COUNT:
                evidence.append(str(backtest_id))
            time.sleep(BACKTEST_PACE_SECONDS)
        return evidence

    # -- 3. listing ------------------------------------------------------------------
    def _open_submission(self, strategy_id: str) -> Optional[Dict[str, Any]]:
        """The strategy's latest submission that is still live (not rejected or withdrawn).

        Looked up by strategy, not by listing: a submitted listing is inactive until it is
        published, so a resumed run must find its way back through the submission.
        """
        rows = _rows(
            self.svc.table("marketplace_submissions")
            .select("id,listing_id,submission_state")
            .eq("source_strategy_id", strategy_id)
            .order("submitted_at", desc=True)
            .limit(1)
            .execute()
        )
        if rows and str(rows[0].get("submission_state", "")).upper() not in {"REJECTED", "WITHDRAWN"}:
            return rows[0]
        return None

    def listing(self, entry: catalog.PlatformStrategy, strategy_id: str) -> str:
        open_sub = self._open_submission(strategy_id)
        if open_sub and open_sub.get("listing_id"):
            return str(open_sub["listing_id"])
        rows = _rows(
            self.svc.table("library_strategies")
            .select("id,listing_source")
            .eq("source_strategy_id", strategy_id)
            .eq("is_active", True)
            .limit(1)
            .execute()
        )
        if rows:
            return str(rows[0]["id"])
        res = self.api.call(
            "POST",
            "/api/library",
            {
                "strategy_id": strategy_id,
                "description": entry.description,
                "category": entry.category,
                "difficulty": entry.difficulty,
                "tags": list(entry.tags),
            },
        )
        listing_id = res.get("id") or res.get("library_id") or (res.get("data") or {}).get("id")
        if not listing_id:
            rows = _rows(
                self.svc.table("library_strategies")
                .select("id")
                .eq("source_strategy_id", strategy_id)
                .eq("is_active", True)
                .limit(1)
                .execute()
            )
            if not rows:
                raise SeedError(f"{entry.slug}: publish returned no listing: {str(res)[:300]}")
            listing_id = rows[0]["id"]
        _log(f"{entry.slug}: listing {listing_id}")
        return str(listing_id)

    # -- 4. submission ---------------------------------------------------------------
    def submission(self, entry, strategy_id: str, listing_id: str, evidence: List[str]) -> Dict:
        open_sub = self._open_submission(strategy_id)
        if open_sub:
            return open_sub
        res = self.api.call(
            "POST",
            "/api/library/submissions",
            {"strategy_id": strategy_id, "backtest_ids": evidence},
        )
        _log(f"{entry.slug}: submission {res.get('submission_id')} admitted")
        return {"id": res["submission_id"], "submission_state": res.get("submission_state")}

    # -- 5. price --------------------------------------------------------------------
    def price(self, entry, submission_id: str, listing_id: str) -> int:
        rows = _rows(
            self.svc.table("library_strategies")
            .select("price_minor,currency")
            .eq("id", listing_id)
            .limit(1)
            .execute()
        )
        if rows and rows[0].get("price_minor"):
            return int(rows[0]["price_minor"])
        rng = self.api.call(
            "POST",
            f"/api/library/submissions/{submission_id}/price-range",
            {"currency": "INR"},
        )
        price_minor = int(rng["recommended_price_minor"])
        self.api.call(
            "POST",
            f"/api/library/submissions/{submission_id}/price",
            {"price_minor": price_minor, "currency": "INR"},
        )
        _log(
            f"{entry.slug}: priced INR {price_minor / 100:.2f} "
            f"(range {rng['minimum_price_minor'] / 100:.2f}-{rng['maximum_price_minor'] / 100:.2f})"
        )
        return price_minor

    # -- 6. review -------------------------------------------------------------------
    async def review(self, entry, submission_id: str) -> str:
        from backend_app.backend.marketplace import submission_service as subs

        admin = {"id": self.user_id}
        state = self._state(submission_id)
        if state in {"SUBMITTED", "UNDER_REVIEW"}:
            await subs.apply_admin_action(
                admin, submission_id, subs.SubmissionAction.APPROVE, None, supabase=self.svc
            )
            state = self._state(submission_id)
        if state == "APPROVED":
            await subs.apply_admin_action(
                admin, submission_id, subs.SubmissionAction.PUBLISH, None, supabase=self.svc
            )
            state = self._state(submission_id)
        if state != "PUBLISHED":
            raise SeedError(f"{entry.slug}: submission ended in {state}")
        return state

    def _state(self, submission_id: str) -> str:
        rows = _rows(
            self.svc.table("marketplace_submissions")
            .select("submission_state")
            .eq("id", submission_id)
            .limit(1)
            .execute()
        )
        return str(rows[0]["submission_state"]).upper() if rows else ""

    # -- 7. disclosures --------------------------------------------------------------
    def disclosures(self, entry, listing_id: str, strategy_id: str, evidence: List[str]) -> None:
        version_rows = _rows(
            self.svc.table("strategy_versions")
            .select("version")
            .eq("strategy_id", strategy_id)
            .eq("is_current", True)
            .limit(1)
            .execute()
        )
        version = str(version_rows[0]["version"]) if version_rows else "v1.0"
        if _rows(
            self.svc.table("marketplace_listing_disclosures")
            .select("listing_id")
            .eq("listing_id", listing_id)
            .eq("version", version)
            .limit(1)
            .execute()
        ):
            return
        runs = _rows(
            self.svc.table("strategy_backtests")
            .select("max_drawdown")
            .in_("id", evidence)
            .execute()
        )
        drawdowns = [abs(float(r["max_drawdown"])) for r in runs if r.get("max_drawdown") is not None]
        worst = round(min(max(drawdowns), 100.0), 3) if drawdowns else None
        now = datetime.now(timezone.utc).isoformat()
        self.svc.table("marketplace_listing_disclosures").insert(
            {
                "listing_id": listing_id,
                "version": version,
                "supported_pairs": [entry.symbol],
                "supported_exchanges": ["binance"],
                "min_recommended_capital": 100,
                "capital_currency": "USD",
                # The worst drawdown measured across the five evidence windows, not a promise.
                "declared_max_drawdown_pct": worst,
                "risk_classification": entry.risk_classification,
                "max_leverage": 1,
                "leverage_disclosure": "Spot only. No leverage, no margin, no short selling.",
                "strategy_limitations": entry.limitations,
                "investor_disclosures": INVESTOR_DISCLOSURE,
                "published_at": now,
            }
        ).execute()

    # -- 8. retire ------------------------------------------------------------------
    async def retire_stale(self, keep_names: List[str]) -> List[str]:
        """Unpublish every published platform listing whose strategy left the catalog.

        Goes through the same audited admin action as publishing. An unpublished listing
        still serves anyone holding a paid, unexpired subscription (entitlement_resolver);
        it only leaves the marketplace for new buyers.
        """
        from backend_app.backend.marketplace import submission_service as subs

        listings = _rows(
            self.svc.table("library_strategies")
            .select("id, name")
            .eq("listing_source", "platform")
            .eq("author_id", self.user_id)
            .execute()
        )
        retired = []
        for row in listings:
            if row.get("name") in keep_names:
                continue
            open_rows = _rows(
                self.svc.table("marketplace_submissions")
                .select("id, submission_state")
                .eq("listing_id", row["id"])
                .in_("submission_state", ["PUBLISHED", "SUSPENDED"])
                .execute()
            )
            for sub in open_rows:
                await subs.apply_admin_action(
                    {"id": self.user_id}, sub["id"], subs.SubmissionAction.UNPUBLISH,
                    RETIRE_REASON, supabase=self.svc,
                )
                retired.append(str(row["id"]))
                _log(f"retired listing {row['id']} ({row.get('name')})")
        return retired

    # -- all of it -------------------------------------------------------------------
    async def run(self, entry: catalog.PlatformStrategy) -> Dict[str, Any]:
        created = self.strategy(entry)
        strategy_id = str(created["id"])
        evidence = self.backtests(entry, strategy_id)
        listing_id = self.listing(entry, strategy_id)
        sub = self.submission(entry, strategy_id, listing_id, evidence)
        price_minor = self.price(entry, str(sub["id"]), listing_id)
        self.disclosures(entry, listing_id, strategy_id, evidence)
        state = await self.review(entry, str(sub["id"]))
        return {"slug": entry.slug, "listing_id": listing_id, "price_minor": price_minor,
                "state": state}


async def _main(args: argparse.Namespace) -> int:
    entries = [catalog.get_entry(s) for s in args.only] if args.only else list(catalog.CATALOG)
    if args.plan:
        for e in entries:
            print(e.slug, e.symbol, e.timeframe, catalog.evidence_windows(args.anchor),
                  catalog.headline_window(e, args.anchor))
        return 0

    from backend_app.routers.library import _build_service_client

    svc = _build_service_client()
    if svc is None:
        raise SeedError("no service-role client: check SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY")
    account = PlatformAccount(
        _env("SUPABASE_URL"), _env("SUPABASE_ANON_KEY"), _env("SUPABASE_SERVICE_ROLE_KEY"), svc
    )
    # The admin approve/publish actions write their audit record strictly (a failed audit
    # write rolls the action back), and that record goes through the Redis-backed audit
    # logger. The API initialises Redis at startup; this one-off process must do the same.
    from backend_app.backend.redis_manager import get_redis_manager

    manager = await get_redis_manager()
    if manager is None or not getattr(manager, "_connected", False):
        raise SeedError("Redis is not reachable: the review step's audit record cannot be written")

    user_id = account.ensure(args.email)
    _log(f"platform account {user_id} signed in")
    seeder = Seeder(Api(args.api_base, account.access_token), svc, user_id, args.anchor)

    done, failed = [], []
    for e in entries:
        try:
            done.append(await seeder.run(e))
        except Exception as exc:  # noqa: BLE001 - one entry's failure must not stop the rest
            _log(f"{e.slug}: FAILED - {exc}")
            failed.append(e.slug)

    try:
        from backend_app.routers.library import _invalidate_browse_cache

        await _invalidate_browse_cache("platform catalog seed")
    except Exception as exc:  # noqa: BLE001 - the cache expires on its own within 5 minutes
        _log(f"browse cache not invalidated: {exc}")

    _log(f"published {len(done)} of {len(entries)}; failed: {failed or 'none'}")
    if args.retire_stale:
        if failed or args.only:
            _log("retire skipped: it runs only after a full, clean seed of the catalog")
        else:
            retired = await seeder.retire_stale([e.name for e in catalog.CATALOG])
            _log(f"retired {len(retired)} listing(s) no longer in the catalog")
            try:
                from backend_app.routers.library import _invalidate_browse_cache

                await _invalidate_browse_cache("platform catalog retire")
            except Exception as exc:  # noqa: BLE001
                _log(f"browse cache not invalidated: {exc}")
    return 0 if not failed else 1


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--api-base", default=os.environ.get("PLATFORM_SEED_API_BASE", "https://api.vyomquant.in"))
    p.add_argument("--email", default=DEFAULT_EMAIL)
    p.add_argument("--anchor", type=date.fromisoformat, default=DEFAULT_ANCHOR)
    p.add_argument("--only", action="append", default=[])
    p.add_argument("--plan", action="store_true", help="print the plan and change nothing")
    p.add_argument("--retire-stale", action="store_true",
                   help="after a clean full seed, unpublish platform listings no longer in the catalog")
    return asyncio.run(_main(p.parse_args()))


if __name__ == "__main__":
    sys.exit(main())
