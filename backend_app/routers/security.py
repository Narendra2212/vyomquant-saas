"""
routers/security.py — Security-related endpoints.

SEC-24 adds the three MFA backup-code endpoints `pages/TwoFA.jsx` calls for
lost-2FA-device recovery; see `backend/mfa_backup_codes.py` for the mechanism
and why it exists. Nothing else lived here before — the module docstring that
used to call this "a minimal stub" is gone because it no longer is one.
"""

import json
import logging

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from backend_app.backend.mfa_backup_codes import (
    BackupCodeRateLimited,
    generate_and_store_backup_codes,
    recover_account_with_backup_code,
)
from backend_app.core.dependencies import get_current_user, get_service_supabase, require_aal2
from backend_app.core.rate_limit import limiter

logger = logging.getLogger("SecurityRouter")

router = APIRouter()


def _require_service_client():
    service_client = get_service_supabase()
    if not service_client:
        raise HTTPException(
            status_code=503,
            detail="Supabase service-role credentials required for MFA backup codes.",
        )
    return service_client


def _subject_id(user: dict) -> str:
    return user.get("sub") or user.get("id") or ""


class BackupCodeVerifyRequest(BaseModel):
    code: str = Field(..., min_length=4, max_length=64)


@router.post("/mfa/backup-codes/generate")
def generate_backup_codes_endpoint(user: dict = Depends(require_aal2)):
    """Issue a fresh set of ten backup codes, invalidating any earlier set.

    Requires AAL2 — a completed MFA challenge — which `pages/TwoFA.jsx` reaches
    right after a successful `supabase.auth.mfa.verify`, whether that is the
    trader's first enrolment or a later "Manage MFA" re-verification. The
    plaintext codes are returned exactly once; this backend never logs or
    persists them, only their SHA-256 hashes.
    """
    service_client = _require_service_client()
    codes = generate_and_store_backup_codes(service_client, _subject_id(user))
    return {"codes": codes, "count": len(codes)}


@router.post("/mfa/backup-codes/verify")
@limiter.limit("10/minute")
def verify_backup_code_endpoint(
    request: Request,
    body: BackupCodeVerifyRequest,
    user: dict = Depends(get_current_user),
):
    """Consume one backup code to recover a lost 2FA device.

    Deliberately `get_current_user`, not `require_aal2`: this is the one path
    a trader who has already failed the real MFA challenge (no device, no
    other session) can still reach — they hold only an AAL1 session, which is
    exactly what made `handleResetFactor` unreachable for them before this
    existed. On a valid code every TOTP factor on the account is removed via
    Supabase's admin MFA API, which signs the account out of every session —
    including this request's own. The trader signs in again and is walked
    through fresh enrolment by `pages/TwoFA.jsx`'s existing "no verified
    factor" path, untouched by this feature.

    Rate-limited twice over: `slowapi`'s 10/minute here is per source address,
    and `mfa_backup_codes.verify_and_consume_backup_code` separately locks the
    ACCOUNT out after five failures regardless of which address they came
    from.
    """
    service_client = _require_service_client()
    try:
        result = recover_account_with_backup_code(service_client, _subject_id(user), body.code)
    except BackupCodeRateLimited as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc

    if not result.success:
        raise HTTPException(status_code=401, detail="Invalid or already-used backup code.")

    return {"success": True, "unenrolled_factors": list(result.unenrolled_factor_ids)}

# ──────────────────────────────────────────────────────────────────────────────
# CSP-RO-01 — the Content-Security-Policy-Report-Only collection endpoint.
#
# WHY THIS EXISTS AT ALL. The frontend enforces a CSP through a <meta> tag in
# `algo22-terminal/index.html`. A meta-delivered policy cannot carry
# `frame-ancestors`, `sandbox` or any reporting directive — the HTML spec has
# browsers ignore all of them outside an HTTP header — so the enforced policy has
# never been able to report anything. The report-only policy being prepared for
# CloudFront is delivered as a real response header and therefore CAN report, but
# it had nowhere to report TO: there was no collector anywhere in this repository
# and no Sentry CSP ingest key on record. This is that collector. It is a real
# endpoint on the real API, not a placeholder.
#
# WHY HERE AND NOT A NEW SERVICE. CloudFront already routes `/api/*` to the ALB
# on the same origin the documents are served from, so this path is reachable at
# `https://app.vyomquant.in/api/security/csp-report` with no new behaviour, no new
# distribution and no DNS. A cross-origin collector would also have needed its own
# CORS preflight allowance inside the very policy it is measuring.
#
# UNAUTHENTICATED, DELIBERATELY. Browsers send violation reports with no
# credentials and no session; requiring auth would mean collecting reports only
# from signed-in traders, which excludes the landing page — the surface most
# likely to be the one that breaks. That makes this a public write path, so it is
# bounded on three axes below.
# ──────────────────────────────────────────────────────────────────────────────

# A report body is a handful of short strings. 16 KB is roughly an order of
# magnitude above the largest legitimate report and small enough that this cannot
# be used to push volume into the log pipeline.
_CSP_REPORT_MAX_BYTES = 16 * 1024

# Both wire formats, because browser support is split and will stay split for a
# while. `application/csp-report` is the legacy `report-uri` shape (one object
# under a `csp-report` key) and is what Safari and older Chrome send.
# `application/reports+json` is the Reporting API shape used by `report-to` /
# `Reporting-Endpoints` (an ARRAY of envelopes, each with `type` and `body`) and
# is what current Chrome and Edge send. A collector that accepts only one of them
# silently loses every report from half the fleet.
_CSP_REPORT_CONTENT_TYPES = frozenset(
    {
        "application/csp-report",
        "application/reports+json",
        "application/json",
    }
)


def _normalise_csp_reports(payload: object) -> list[dict]:
    """Flatten either wire format into a list of violation dicts.

    Returns `[]` for anything that is not recognisably a violation report, so a
    malformed or hostile body is counted and dropped rather than raising.
    """
    reports: list[dict] = []

    # Reporting API: a list of envelopes, only some of which are CSP.
    if isinstance(payload, list):
        for envelope in payload:
            if not isinstance(envelope, dict):
                continue
            if envelope.get("type") not in (None, "csp-violation"):
                continue
            body = envelope.get("body")
            if isinstance(body, dict):
                reports.append(body)
        return reports

    if isinstance(payload, dict):
        # Legacy report-uri: {"csp-report": {...}}
        legacy = payload.get("csp-report")
        if isinstance(legacy, dict):
            reports.append(legacy)
            return reports
        # A bare Reporting API body, which some agents post unwrapped.
        if "documentURL" in payload or "document-uri" in payload:
            reports.append(payload)

    return reports


@router.post("/csp-report", status_code=204, include_in_schema=False)
@limiter.limit("60/minute")
async def collect_csp_report(request: Request):
    """Receive one or more CSP violation reports and record them.

    ALWAYS 204, even for a body this cannot parse. A violation report is
    fire-and-forget telemetry: the browser does not read the status, does not
    retry on failure, and surfacing a 4xx here would only turn a malformed report
    into log noise on both ends. What a bad body does produce is a counted
    `malformed` log line, so a collector that is receiving garbage is visible.

    NOTHING FROM THE REPORT IS TRUSTED. Every field is attacker-controllable —
    anyone can POST here — so the values are logged as data and never used to
    build a path, a query or a further request. The log line is capped and the
    directive/URI fields are truncated, because `blocked-uri` in particular can
    carry a long third-party URL.

    `include_in_schema=False`: this is a browser-to-server telemetry sink, not
    part of the product API, and listing it in the OpenAPI document would invite
    it being called as though it were.
    """
    raw = await request.body()
    if len(raw) > _CSP_REPORT_MAX_BYTES:
        logger.warning(
            "csp_report_rejected reason=oversize bytes=%d limit=%d",
            len(raw),
            _CSP_REPORT_MAX_BYTES,
        )
        return None

    content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if content_type and content_type not in _CSP_REPORT_CONTENT_TYPES:
        logger.warning("csp_report_rejected reason=content_type value=%s", content_type[:64])
        return None

    try:
        payload = json.loads(raw.decode("utf-8")) if raw else None
    except (ValueError, UnicodeDecodeError):
        logger.warning("csp_report_rejected reason=malformed bytes=%d", len(raw))
        return None

    reports = _normalise_csp_reports(payload)
    if not reports:
        logger.warning("csp_report_rejected reason=unrecognised bytes=%d", len(raw))
        return None

    for report in reports:
        # Both spellings, because the two wire formats name the same fields
        # differently: the Reporting API uses camelCase, report-uri uses dashes.
        directive = report.get("effectiveDirective") or report.get("violated-directive") or "?"
        blocked = report.get("blockedURL") or report.get("blocked-uri") or "?"
        document = report.get("documentURL") or report.get("document-uri") or "?"
        disposition = report.get("disposition") or "report"

        # `disposition` tells us whether the browser only reported or actually
        # blocked. During the observation period every line should read
        # `report` — a `enforce` here means something is being blocked by a
        # policy that was supposed to be non-enforcing, which is the one finding
        # in this log worth paging on.
        logger.warning(
            "csp_violation disposition=%s directive=%s blocked=%s document=%s",
            str(disposition)[:16],
            str(directive)[:64],
            str(blocked)[:256],
            str(document)[:256],
        )

    return None
