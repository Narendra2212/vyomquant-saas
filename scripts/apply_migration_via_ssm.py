#!/usr/bin/env python3
"""Apply one migration to the SELF-HOSTED production database through SSM, with a trial mode.

WHY THIS EXISTS
---------------
On 2026-12-03 production moved off hosted Supabase onto self-hosted Supabase: Postgres runs in
the `supabase-db` container on the EC2 instance tagged `Name=vyomquant-supabase-db`, on a
private subnet. `apply_migration_to_production.py` cannot reach it: it reads a DSN and dials
the database (falling back to the hosted pooler, which no longer serves production), and no
operator host has a route to the private address.

This tool keeps that script's guarantees and changes only the transport. The migration is
sent with SSM Run Command and executed by `psql` INSIDE the container over the local socket,
as `postgres`. No DSN, password or other secret is read, printed or sent.

WHAT IT GUARANTEES (the same as apply_migration_to_production.py)
-----------------------------------------------------------------
* The file's own bare ``BEGIN;``/``COMMIT;`` are stripped; this tool owns the transaction.
* ``--trial`` runs the WHOLE migration and ROLLS BACK.
* No browser role (`anon`, `authenticated`) may gain a write privilege in `public`. The
  surface is measured before and after inside the same transaction; growth aborts it.
* ``--apply`` commits only after that check, then asks PostgREST to reload its schema
  cache so the API sees new tables at once.
* The SHA-256 of the exact payload is printed locally and checked on the instance before
  `psql` runs, so what executes is byte-for-byte what was reviewed.

PREREQUISITE (done once, 2026-12-15)
------------------------------------
`postgres` needs CREATE on schema `public`. Hosted Supabase granted it; the self-hosted
restore did not (the schema is owned by `pg_database_owner`). It was granted to restore
parity. Without it every CREATE fails with "permission denied for schema public".

USAGE
-----
    python scripts/apply_migration_via_ssm.py --migration backend_app/migrations/XXX.sql --trial
    python scripts/apply_migration_via_ssm.py --migration backend_app/migrations/XXX.sql --apply

Needs AWS credentials allowed ssm:SendCommand / ssm:GetCommandInvocation on the instance and
ec2:DescribeInstances. Record the outcome in `public.recorded_migrations` afterwards.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import pathlib
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from apply_migration_to_production import migration_body

REGION = "ap-southeast-1"
INSTANCE_NAME_TAG = "vyomquant-supabase-db"
CONTAINER = "supabase-db"

#: SSM's AWS-RunShellScript caps the parameters document; stay well under it.
MAX_PAYLOAD_BYTES = 48_000

SURFACE_SQL = (
    "SELECT table_name::text, grantee::text, privilege_type::text "
    "FROM information_schema.role_table_grants "
    "WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated') "
    "AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')"
)


def build_payload(body: str, *, apply: bool) -> str:
    """The psql script: one transaction, the privilege check, then COMMIT or ROLLBACK."""
    end = "COMMIT" if apply else "ROLLBACK"
    parts = [
        "\\set ON_ERROR_STOP on",
        "BEGIN;",
        f"CREATE TEMP TABLE _vq_surface_before ON COMMIT DROP AS {SURFACE_SQL};",
        body,
        "SELECT 'surface_before', count(*) FROM _vq_surface_before;",
        f"SELECT 'surface_gained', count(*) FROM ({SURFACE_SQL} EXCEPT SELECT * FROM _vq_surface_before) g;",
        (
            "DO $vq$ BEGIN IF EXISTS ("
            f"{SURFACE_SQL} EXCEPT SELECT * FROM _vq_surface_before"
            ") THEN RAISE EXCEPTION 'refusing: the migration grants a browser role a write privilege'; "
            "END IF; END $vq$;"
        ),
        f"{end};",
        f"\\echo RESULT {end}",
    ]
    if apply:
        parts += ["NOTIFY pgrst, 'reload schema';", "\\echo pgrst schema reload requested"]
    return "\n".join(parts) + "\n"


def build_command(payload: str) -> tuple[str, str]:
    """The shell command for the instance, and the payload's SHA-256 it verifies first."""
    raw = payload.encode("utf-8")
    digest = hashlib.sha256(raw).hexdigest()
    b64 = base64.b64encode(raw).decode("ascii")
    command = (
        "set -o pipefail\n"
        f"echo '{b64}' | base64 -d > /tmp/vq_migration.sql\n"
        f"echo '{digest}  /tmp/vq_migration.sql' | sha256sum -c --quiet || exit 70\n"
        f"docker exec -i {CONTAINER} psql -U postgres -d postgres -At -F '|' "
        "< /tmp/vq_migration.sql 2>&1\n"
        "rc=$?\nrm -f /tmp/vq_migration.sql\necho EXIT=$rc\nexit $rc\n"
    )
    return command, digest


def find_instance(ec2) -> str:
    res = ec2.describe_instances(Filters=[
        {"Name": "tag:Name", "Values": [INSTANCE_NAME_TAG]},
        {"Name": "instance-state-name", "Values": ["running"]},
    ])
    ids = [i["InstanceId"] for r in res["Reservations"] for i in r["Instances"]]
    if len(ids) != 1:
        print(f"expected exactly one running instance tagged Name={INSTANCE_NAME_TAG}, "
              f"found {len(ids)}", file=sys.stderr)
        sys.exit(2)
    return ids[0]


def run(ssm, instance_id: str, command: str, comment: str) -> tuple[str, str]:
    cid = ssm.send_command(
        InstanceIds=[instance_id], DocumentName="AWS-RunShellScript",
        Comment=comment[:100], Parameters={"commands": [command]},
    )["Command"]["CommandId"]
    deadline = time.time() + 600
    while time.time() < deadline:
        time.sleep(3)
        try:
            out = ssm.get_command_invocation(CommandId=cid, InstanceId=instance_id)
        except ssm.exceptions.InvocationDoesNotExist:
            continue
        if out["Status"] not in ("Pending", "InProgress", "Delayed"):
            return out["Status"], out.get("StandardOutputContent", "")
    return "TimedOut", ""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--migration", required=True, help="path to the .sql file")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--trial", action="store_true", help="run everything, then ROLL BACK")
    mode.add_argument("--apply", action="store_true", help="run, verify, then COMMIT")
    args = parser.parse_args()

    path = pathlib.Path(args.migration)
    if not path.exists():
        print(f"{path} not found (run from the repository root)", file=sys.stderr)
        return 2

    payload = build_payload(migration_body(path), apply=args.apply)
    command, digest = build_command(payload)
    if len(command.encode()) > MAX_PAYLOAD_BYTES:
        print(f"refusing: {path.name} is too large to send in one SSM command "
              f"({len(command.encode())} > {MAX_PAYLOAD_BYTES} bytes)", file=sys.stderr)
        return 2

    import boto3  # only needed when actually talking to AWS

    session = boto3.session.Session(region_name=REGION)
    instance_id = find_instance(session.client("ec2"))
    label = "APPLY (commits only if verified)" if args.apply else "TRIAL (will roll back)"
    print(f"{label}: {path}  payload sha256 {digest[:16]}  on {instance_id}\n")

    status, output = run(session.client("ssm"), instance_id, command,
                         f"{'APPLY' if args.apply else 'TRIAL'} {path.name}")
    print(output)
    ok = status == "Success" and "EXIT=0" in output and (
        "RESULT COMMIT" in output if args.apply else "RESULT ROLLBACK" in output)
    if not ok:
        print(f"FAILED ({status}). The transaction did not commit; nothing changed.",
              file=sys.stderr)
        return 1
    print("APPLIED and committed." if args.apply else "TRIAL passed and rolled back.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
