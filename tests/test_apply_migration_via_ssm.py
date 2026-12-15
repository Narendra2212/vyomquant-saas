"""scripts/apply_migration_via_ssm.py builds a payload that keeps the production apply rules.

These run without AWS: they check the psql script and the shell command the tool would send.
"""
from __future__ import annotations

import base64
import hashlib
import importlib.util
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location(
    "apply_migration_via_ssm", ROOT / "scripts" / "apply_migration_via_ssm.py")
ssm_tool = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ssm_tool)

BODY = "CREATE TABLE IF NOT EXISTS public.example (id int);\n"


def test_trial_rolls_back_and_never_commits():
    payload = ssm_tool.build_payload(BODY, apply=False)
    assert "ROLLBACK;" in payload
    assert not re.search(r"(?m)^COMMIT;", payload)
    assert "pgrst" not in payload


def test_apply_commits_then_reloads_postgrest():
    payload = ssm_tool.build_payload(BODY, apply=True)
    assert payload.index("COMMIT;") < payload.index("NOTIFY pgrst")


def test_the_browser_write_surface_is_checked_inside_the_transaction():
    payload = ssm_tool.build_payload(BODY, apply=True)
    begin, body, check, end = (payload.index("BEGIN;"), payload.index(BODY),
                               payload.index("RAISE EXCEPTION"), payload.index("COMMIT;"))
    assert begin < body < check < end
    assert "'anon', 'authenticated'" in payload
    assert "ON_ERROR_STOP on" in payload


def test_the_command_verifies_the_payload_hash_before_running_psql():
    payload = ssm_tool.build_payload(BODY, apply=False)
    command, digest = ssm_tool.build_command(payload)
    assert digest == hashlib.sha256(payload.encode()).hexdigest()
    assert command.index("sha256sum -c") < command.index("psql")
    b64 = re.search(r"echo '([A-Za-z0-9+/=]+)' \| base64 -d", command).group(1)
    assert base64.b64decode(b64).decode() == payload


def test_no_secret_is_read_or_sent():
    source = (ROOT / "scripts" / "apply_migration_via_ssm.py").read_text()
    for forbidden in ("get_secret_value", "secretsmanager", "PGPASSWORD", "POSTGRES_PASSWORD"):
        assert forbidden not in source
