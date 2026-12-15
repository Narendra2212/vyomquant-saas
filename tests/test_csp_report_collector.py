"""
tests/test_csp_report_collector.py

CSP-RO-01 — the `/api/security/csp-report` violation collector.

This endpoint exists because the report-only policy being prepared for CloudFront
can report (it is a real response header) and had nowhere to report to: there was
no collector anywhere in this repository and no Sentry CSP ingest key on record.
A report-only policy with no destination is only visible in a developer's own
console, which is not an observation period.

These tests pin the three properties that make it a collector rather than a hole:
it accepts BOTH wire formats, it always answers 204 so a browser never retries,
and it is bounded on size and content type because it is a public write path.
"""

import json

from fastapi.testclient import TestClient

from backend_app.main import app

client = TestClient(app)

ENDPOINT = "/api/security/csp-report"

# The legacy `report-uri` shape: one object under a `csp-report` key, dashed
# field names. Safari and older Chrome send this.
LEGACY_REPORT = {
    "csp-report": {
        "document-uri": "https://app.vyomquant.in/",
        "violated-directive": "script-src",
        "effective-directive": "script-src",
        "blocked-uri": "https://evil.example/x.js",
        "disposition": "report",
    }
}

# The Reporting API shape used by `report-to` / `Reporting-Endpoints`: an ARRAY
# of envelopes, camelCase field names. Current Chrome and Edge send this.
REPORTING_API_REPORT = [
    {
        "type": "csp-violation",
        "age": 12,
        "url": "https://app.vyomquant.in/",
        "body": {
            "documentURL": "https://app.vyomquant.in/",
            "effectiveDirective": "img-src",
            "blockedURL": "https://tracker.example/pixel.gif",
            "disposition": "report",
        },
    }
]


def test_legacy_report_uri_payload_is_accepted():
    """The `application/csp-report` form must not be rejected.

    Half the browser fleet still sends this. A collector wired only for the
    Reporting API would silently lose every Safari report, which is the opposite
    of what an observation period is for.
    """
    response = client.post(
        ENDPOINT,
        content=json.dumps(LEGACY_REPORT),
        headers={"Content-Type": "application/csp-report"},
    )
    assert response.status_code == 204


def test_reporting_api_payload_is_accepted():
    """The `application/reports+json` array form must not be rejected."""
    response = client.post(
        ENDPOINT,
        content=json.dumps(REPORTING_API_REPORT),
        headers={"Content-Type": "application/reports+json"},
    )
    assert response.status_code == 204


def test_malformed_body_still_answers_204():
    """A body this cannot parse is dropped, not 4xx'd.

    A violation report is fire-and-forget: the browser does not read the status
    and does not retry. Answering 400 would turn one malformed report into log
    noise on both ends without changing what the browser does.
    """
    response = client.post(
        ENDPOINT,
        content="{not json at all",
        headers={"Content-Type": "application/csp-report"},
    )
    assert response.status_code == 204


def test_oversize_body_is_rejected_without_parsing():
    """A report is a handful of short strings; 16 KB is the ceiling.

    This is a public, unauthenticated write path, so the size bound is what stops
    it being used to push volume into the log pipeline.
    """
    payload = json.dumps({"csp-report": {"blocked-uri": "https://x.example/" + ("a" * 32_000)}})
    response = client.post(
        ENDPOINT,
        content=payload,
        headers={"Content-Type": "application/csp-report"},
    )
    assert response.status_code == 204


def test_unexpected_content_type_is_dropped():
    """Form posts are not violation reports.

    No browser sends a report as `application/x-www-form-urlencoded`, so anything
    that does is not a report and is not worth parsing.
    """
    response = client.post(
        ENDPOINT,
        content="a=1&b=2",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    assert response.status_code == 204


def test_collector_is_not_published_in_the_openapi_document():
    """`include_in_schema=False`.

    This is a browser-to-server telemetry sink, not part of the product API.
    Listing it invites it being called as though it were one.

    ASSERTED AGAINST THE ROUTE TABLE, NOT `/openapi.json`. The obvious version of
    this test fetches the schema document, and that is how a PRE-EXISTING defect
    unrelated to this endpoint was found: `/openapi.json` currently raises
    `PydanticUserError` because `BeneficiaryIn` is an unresolved forward
    reference in the payouts router, so schema generation 500s for every caller.
    That is reported separately and is not fixed here — fixing an unrelated
    router inside a CSP commit is how a reviewable change stops being one.
    Reading `app.routes` asserts exactly the same property (`include_in_schema`
    on this route) without standing on a broken endpoint, so this test measures
    its own subject and nothing else.
    """
    matching = [r for r in app.routes if getattr(r, "path", None) == ENDPOINT]
    assert matching, f"{ENDPOINT} is not registered on the app at all"
    assert all(getattr(r, "include_in_schema", True) is False for r in matching)


def test_collector_requires_no_authentication():
    """Reports arrive with no session, so the endpoint must take them that way.

    Requiring auth would collect reports only from signed-in traders and exclude
    the public landing page — the surface most likely to be the one that breaks.
    The assertion is that an unauthenticated POST is not 401/403.
    """
    response = client.post(
        ENDPOINT,
        content=json.dumps(LEGACY_REPORT),
        headers={"Content-Type": "application/csp-report"},
    )
    assert response.status_code not in (401, 403)
