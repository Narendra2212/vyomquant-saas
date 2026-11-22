"""OBS-02: the Sentry release names the deployed artifact, not a constant.

`main.py` and `backend/training_worker.py` both called `initialize_sentry(release="2.4.0")`,
and `sentry_config.initialize_sentry` itself defaulted to `"1.0.0"`. So every event the
project has ever sent was filed against one string, and Sentry's release list held exactly
one entry while production moved through hundreds of commits. A release marker that cannot
change answers none of the questions it exists for: which deploy introduced a regression,
and whether the fix actually shipped.

The release now comes from `SENTRY_RELEASE`, which `scripts/ecs_deploy_and_diagnose.py`
stamps with the image tag (the commit sha) on the API container and on every worker
container. Absent the variable the stream is left unlabelled rather than mislabelled, which
is the same choice `environment` already makes by defaulting to `"unknown"`.
"""

from __future__ import annotations

import ast
import importlib.util
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
IMAGE = "273709947018.dkr.ecr.ap-southeast-1.amazonaws.com/vyomquant-api"
SHA = "9f88b2cb96ed56bd0a7d91f224707a93028e3e97"


def _deploy_module():
    spec = importlib.util.spec_from_file_location(
        "ecs_deploy_and_diagnose", REPO / "scripts" / "ecs_deploy_and_diagnose.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _env(container: dict) -> dict:
    return {e["name"]: e["value"] for e in container.get("environment", [])}


def test_a_container_is_stamped_with_the_image_tag() -> None:
    deploy = _deploy_module()
    container = {"name": "vyomquant-api", "environment": []}

    assert deploy.apply_release_env(container, f"{IMAGE}:{SHA}") == ["SENTRY_RELEASE"]
    assert _env(container)["SENTRY_RELEASE"] == SHA


def test_a_stale_release_is_overwritten_not_preserved() -> None:
    """The one place the deploy script deliberately overwrites.

    `ensure_observability_env` keeps an operator's DSN. A release left over from the
    previous deploy is not a choice to respect: it would attribute this deploy's errors to
    the last one, which is worse than having no release at all.
    """
    deploy = _deploy_module()
    container = {
        "name": "vyomquant-api",
        "environment": [{"name": "SENTRY_RELEASE", "value": "2.4.0"}],
    }

    assert deploy.apply_release_env(container, f"{IMAGE}:{SHA}") == ["SENTRY_RELEASE"]
    assert _env(container)["SENTRY_RELEASE"] == SHA


def test_an_unchanged_tag_reports_no_change() -> None:
    deploy = _deploy_module()
    container = {
        "name": "vyomquant-api",
        "environment": [{"name": "SENTRY_RELEASE", "value": SHA}],
    }

    assert deploy.apply_release_env(container, f"{IMAGE}:{SHA}") == []


def test_the_mutable_latest_tag_names_no_commit_and_is_refused() -> None:
    deploy = _deploy_module()
    container = {"name": "vyomquant-api", "environment": []}

    assert deploy.apply_release_env(container, f"{IMAGE}:latest") == []
    assert "SENTRY_RELEASE" not in _env(container)


def test_a_release_delivered_as_a_secret_is_left_alone() -> None:
    """The script must not read secret values, so it cannot compare or replace one."""
    deploy = _deploy_module()
    container = {
        "name": "vyomquant-api",
        "environment": [],
        "secrets": [{"name": "SENTRY_RELEASE", "valueFrom": "arn:aws:secretsmanager:::x"}],
    }

    assert deploy.apply_release_env(container, f"{IMAGE}:{SHA}") == []
    assert "SENTRY_RELEASE" not in _env(container)


def test_no_call_site_hardcodes_a_release_literal() -> None:
    """The defect class, not the two instances.

    Any `release=` keyword passed to `initialize_sentry` under `backend_app/` whose value is
    a string literal is the same mistake in a different file.
    """
    offenders = []
    for path in (REPO / "backend_app").rglob("*.py"):
        try:
            tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"))
        except SyntaxError:
            continue
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            name = getattr(node.func, "id", None) or getattr(node.func, "attr", None)
            if name != "initialize_sentry":
                continue
            for kw in node.keywords:
                if kw.arg == "release" and isinstance(kw.value, ast.Constant) and isinstance(
                    kw.value.value, str
                ):
                    offenders.append(f"{path.relative_to(REPO)}: release={kw.value.value!r}")

    assert not offenders, (
        "a hardcoded Sentry release pins every event to one version again: "
        + "; ".join(offenders)
    )


def test_the_library_default_does_not_invent_a_version() -> None:
    spec = importlib.util.spec_from_file_location(
        "sentry_config",
        REPO / "backend_app" / "backend" / "observability" / "sentry_config.py",
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    import inspect

    default = inspect.signature(module.initialize_sentry).parameters["release"].default
    assert default is None, f"initialize_sentry still defaults release to {default!r}"
