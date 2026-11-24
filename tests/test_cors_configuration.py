"""
tests/test_cors_configuration.py

Unit tests verifying strict environment-driven CORS configuration and removal of hardcoded legacy production origins.
"""

import os
import pytest
from fastapi.testclient import TestClient


def test_cors_production_origins_allowed_when_configured(monkeypatch):
    """Test that configured production origins in CORS_ORIGINS are allowed with credentials."""
    monkeypatch.setenv("CORS_ORIGINS", "https://app.vyomquant.com,https://vyomquant.com")
    
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    
    client = TestClient(backend_app.main.app)
    
    response = client.options(
        "/health/live",
        headers={
            "Origin": "https://app.vyomquant.com",
            "Access-Control-Request-Method": "GET",
        }
    )
    assert response.headers.get("access-control-allow-origin") == "https://app.vyomquant.com"
    assert response.headers.get("access-control-allow-credentials") == "true"


def test_cors_legacy_algo22_origins_rejected_when_not_in_env(monkeypatch):
    """Test that legacy hardcoded origins (algo22.io) are rejected if not in CORS_ORIGINS."""
    monkeypatch.setenv("CORS_ORIGINS", "https://app.vyomquant.com")
    
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    
    client = TestClient(backend_app.main.app)
    
    response = client.options(
        "/health/live",
        headers={
            "Origin": "https://app.algo22.io",
            "Access-Control-Request-Method": "GET",
        }
    )
    assert response.headers.get("access-control-allow-origin") != "https://app.algo22.io"


def test_cors_untrusted_origin_rejected(monkeypatch):
    """Test that untrusted external origins are rejected by CORS middleware."""
    monkeypatch.setenv("CORS_ORIGINS", "https://app.vyomquant.com")
    
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    
    client = TestClient(backend_app.main.app)
    
    response = client.options(
        "/health/live",
        headers={
            "Origin": "https://attacker-domain.com",
            "Access-Control-Request-Method": "GET",
        }
    )
    assert response.headers.get("access-control-allow-origin") != "https://attacker-domain.com"


def test_cors_wildcard_disables_credentials(monkeypatch):
    """Test that setting CORS_ORIGINS='*' disables allow_credentials per CORS spec."""
    monkeypatch.setenv("CORS_ORIGINS", "*")
    
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    
    client = TestClient(backend_app.main.app)
    
    response = client.options(
        "/health/live",
        headers={
            "Origin": "https://example.com",
            "Access-Control-Request-Method": "GET",
        }
    )
    assert response.headers.get("access-control-allow-credentials") != "true"


# ═══════════════════════════════════════════════════════════════════════════
# vyomquant.in DOMAIN MIGRATION
#
# The production ECS task definition (family `vyomquant-api`) ships
# CORS_ORIGINS="https://app.vyomquant.com,https://vyomquant.com" — the .com domain. The
# domain actually being brought online is vyomquant.in. Verified against the live
# deployment at the time of writing:
#
#   OPTIONS /api/market/health  Origin: https://app.vyomquant.com  -> 200, ACAO echoed
#   OPTIONS /api/market/health  Origin: https://app.vyomquant.in   -> 400, no ACAO header
#
# These two tests pin both halves of that: that the .in origins work once configured, and
# that they are genuinely refused until they are. The second is not a bug being asserted as
# correct — it is the reason the task definition has to change, kept executable so the
# migration cannot be quietly forgotten.
#
# Only relevant when the SPA and the API sit on different origins (app.vyomquant.in calling
# api.vyomquant.in). In the same-origin CloudFront topology the browser never sends Origin
# for these calls and CORS is not consulted at all. See infra/dns.md.
# ═══════════════════════════════════════════════════════════════════════════

VYOMQUANT_IN_ORIGINS = [
    "https://vyomquant.in",
    "https://www.vyomquant.in",
    "https://app.vyomquant.in",
]


def test_cors_vyomquant_in_origins_allowed_when_configured(monkeypatch):
    """Each vyomquant.in production origin is allowed, with credentials, once configured."""
    monkeypatch.setenv("CORS_ORIGINS", ",".join(VYOMQUANT_IN_ORIGINS))

    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)

    client = TestClient(backend_app.main.app)

    for origin in VYOMQUANT_IN_ORIGINS:
        response = client.options(
            "/health/live",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
            },
        )
        assert response.headers.get("access-control-allow-origin") == origin, (
            f"{origin} must be allowed when present in CORS_ORIGINS"
        )
        # Bearer tokens travel on the Authorization header, so credentialed CORS must stay on.
        assert response.headers.get("access-control-allow-credentials") == "true"


def test_cors_vyomquant_in_rejected_while_only_com_configured(monkeypatch):
    """The deployed .com allow-list does not implicitly cover .in — the TLDs are distinct.

    Guards against assuming the domain migration is "just DNS": until CORS_ORIGINS is
    updated on the task definition, a browser on app.vyomquant.in cannot call the API.
    """
    monkeypatch.setenv("CORS_ORIGINS", "https://app.vyomquant.com,https://vyomquant.com")

    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)

    client = TestClient(backend_app.main.app)

    for origin in VYOMQUANT_IN_ORIGINS:
        response = client.options(
            "/health/live",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
            },
        )
        assert response.headers.get("access-control-allow-origin") != origin, (
            f"{origin} must NOT be allowed by a .com-only allow-list"
        )


# ═══════════════════════════════════════════════════════════════════════════
# THE PACKAGED DESKTOP APP
#
# Desktop 0.1.3 shipped to all three platforms and every panel reported
# "No connection to VyomQuant" while the user stayed signed in. The app was
# dialling the right host; it could not read the reply. A packaged Tauri v2 app
# is served from its own protocol, so the webview sends that as `Origin`, and the
# allow-list did not contain it. Measured against the live API:
#
#   Origin                      OPTIONS   Access-Control-Allow-Origin
#   http://tauri.localhost        400       (none)      <- Windows
#   tauri://localhost             400       (none)      <- macOS and Linux
#   https://app.vyomquant.in      200       echoed      <- the web app
#
# Starlette answers a disallowed origin with 400 and no ACAO header, so every
# response was discarded by the webview and axios reported "Network Error" with
# no response -- which the UI renders as "No connection" on every panel. Sign-in
# was unaffected because Supabase auth goes straight to *.supabase.co.
#
# These origins are CONSTANTS in `backend_app/main.py`, not env config, and these
# tests are what make that structural: they pass with CORS_ORIGINS unset, so the
# desktop app can never again be broken by a task-definition string.
# ═══════════════════════════════════════════════════════════════════════════

DESKTOP_ORIGINS = [
    "tauri://localhost",       # macOS, Linux
    "http://tauri.localhost",  # Windows (WebView2 cannot register a custom scheme)
]


def test_cors_desktop_origins_allowed_with_web_origins_configured(monkeypatch):
    """Both desktop origins are allowed alongside a normal production allow-list."""
    monkeypatch.setenv("CORS_ORIGINS", ",".join(VYOMQUANT_IN_ORIGINS))
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    client = TestClient(backend_app.main.app)
    for origin in DESKTOP_ORIGINS:
        response = client.options(
            "/health/live",
            headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
        )
        assert response.headers.get("access-control-allow-origin") == origin, (
            f"{origin} is the packaged desktop app; refusing it reproduces the "
            f"0.1.3 'No connection' defect on that platform"
        )


def test_cors_desktop_origins_allowed_even_when_env_lists_other_domains(monkeypatch):
    """The desktop app does not depend on CORS_ORIGINS naming its origin.

    This is the whole point of declaring them in code: the .com-only allow-list that
    is actually deployed must not break the installed application.
    """
    monkeypatch.setenv("CORS_ORIGINS", "https://app.vyomquant.com,https://vyomquant.com")
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    client = TestClient(backend_app.main.app)
    for origin in DESKTOP_ORIGINS:
        response = client.options(
            "/health/live",
            headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
        )
        assert response.headers.get("access-control-allow-origin") == origin


def test_cors_desktop_origins_allowed_with_env_unset(monkeypatch):
    """Even with no CORS_ORIGINS at all, the desktop origins hold."""
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    client = TestClient(backend_app.main.app)
    for origin in DESKTOP_ORIGINS:
        response = client.options(
            "/health/live",
            headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
        )
        assert response.headers.get("access-control-allow-origin") == origin


def test_cors_desktop_constants_do_not_reintroduce_domain_fallbacks(monkeypatch):
    """Hardcoding the desktop origins must not smuggle back a hardcoded WEB domain.

    The rule the surrounding code protects is that an unset CORS_ORIGINS cannot
    re-enable a production domain the operator may no longer control. A domain is
    registrable and hijackable; `tauri://localhost` is not. This pins the
    distinction rather than trusting the comment.
    """
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)

    for origin in backend_app.main._allowed_origins:
        assert (
            origin in DESKTOP_ORIGINS or "localhost" in origin or "127.0.0.1" in origin
        ), f"{origin} is a non-local origin present with CORS_ORIGINS unset"

    client = TestClient(backend_app.main.app)
    for origin in [*VYOMQUANT_IN_ORIGINS, "https://app.vyomquant.com", "https://attacker.com"]:
        response = client.options(
            "/health/live",
            headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
        )
        assert response.headers.get("access-control-allow-origin") != origin, (
            f"{origin} must stay refused while CORS_ORIGINS is unset"
        )


def test_cors_desktop_origin_listed_twice_is_not_duplicated(monkeypatch):
    """An operator who also puts a desktop origin in CORS_ORIGINS gets one entry."""
    monkeypatch.setenv("CORS_ORIGINS", "https://app.vyomquant.in,tauri://localhost")
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    assert backend_app.main._allowed_origins.count("tauri://localhost") == 1


def test_cors_credentials_still_disabled_when_nothing_configured(monkeypatch):
    """The desktop constants must not make an unconfigured deployment look configured.

    `_allowed_origins` can no longer be empty, so the original "nothing configured"
    guard reads the CONFIGURED list instead. Without this the credentials policy
    would have silently flipped for a deployment that set no origins.
    """
    monkeypatch.setenv("CORS_ORIGINS", "")
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    assert backend_app.main._allow_credentials is False


# ═══════════════════════════════════════════════════════════════════════════
# WHICH RESPONSE HEADERS THE CLIENT MAY READ CROSS-ORIGIN
#
# `allow_headers` is about REQUEST headers. What JavaScript may read BACK from a
# cross-origin response is the six CORS-safelisted headers plus whatever
# `expose_headers` names. Everything else reads as `null` — no error, no warning.
#
# The web app is same-origin through CloudFront and reads every header. The
# packaged desktop app is cross-origin, so before `expose_headers` was set it read
# `null` for `ETag` and refetched the ~250 KB block registry on every visit to the
# Strategy Builder. Measured in Chromium at `http://tauri.localhost` under the CSP
# from `src-tauri/tauri.conf.json`: request completes, `headers.get('etag')` null.
#
# These assertions exist because that failure is SILENT. Nothing errors, nothing
# logs; the only symptom is a cache that never hits, which no existing test could
# see and no user would report.
# ═══════════════════════════════════════════════════════════════════════════

# Read by `src/lib/registryClient.js` (ETag -> If-None-Match) and
# `src/api/modules/assets.js` (`discover()` returns both of the others).
HEADERS_THE_CLIENT_READS = ["ETag", "X-Asset-Universe-Hash", "Retry-After"]


def test_cors_exposes_the_response_headers_the_client_reads(monkeypatch):
    """Each header the frontend reads is named in Access-Control-Expose-Headers."""
    monkeypatch.setenv("CORS_ORIGINS", ",".join(VYOMQUANT_IN_ORIGINS))
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    client = TestClient(backend_app.main.app)
    response = client.get("/health/live", headers={"Origin": "https://app.vyomquant.in"})
    exposed = response.headers.get("access-control-expose-headers") or ""
    lowered = [h.strip().lower() for h in exposed.split(",")]
    for header in HEADERS_THE_CLIENT_READS:
        assert header.lower() in lowered, (
            f"{header} is read by the frontend but is not exposed, so it reads as null "
            f"in the packaged desktop app"
        )


def test_cors_exposes_headers_to_the_desktop_origin(monkeypatch):
    """The desktop app is the only caller that CORS exposure actually affects."""
    monkeypatch.setenv("CORS_ORIGINS", ",".join(VYOMQUANT_IN_ORIGINS))
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    client = TestClient(backend_app.main.app)
    for origin in DESKTOP_ORIGINS:
        response = client.get("/health/live", headers={"Origin": origin})
        exposed = (response.headers.get("access-control-expose-headers") or "").lower()
        assert "etag" in exposed, (
            f"ETag must be readable from {origin}, or registryClient can never hold a tag "
            f"and the block registry is refetched on every visit"
        )


def test_cors_does_not_expose_headers_nothing_reads(monkeypatch):
    """The exposed list names what the client uses, and is not a dumping ground.

    `X-Registry-Version` is sent by `_registry_response` but read nowhere in `src/`,
    so it is deliberately absent. If a client starts reading it, add it here with
    that reason rather than pre-emptively.
    """
    monkeypatch.setenv("CORS_ORIGINS", ",".join(VYOMQUANT_IN_ORIGINS))
    import importlib
    import backend_app.main
    importlib.reload(backend_app.main)
    assert "X-Registry-Version" not in backend_app.main._EXPOSED_RESPONSE_HEADERS
    assert "*" not in backend_app.main._EXPOSED_RESPONSE_HEADERS, (
        "a wildcard is ignored by browsers when allow_credentials is true, so it would "
        "look permissive while exposing nothing"
    )
