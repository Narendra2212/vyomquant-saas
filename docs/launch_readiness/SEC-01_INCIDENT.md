# SEC-01 — Live production secrets published in a public repository

**Status: REOPENED for `database_url`, 2026-11-22.** Two of the three rotations are still
good. The database password is exposed again and is live.

`08 Secret History Audit` has failed on `main` on 2026-11-20, 2026-11-21 and 2026-11-22.
`scripts/audit_secrets_in_git_history.py` now prints:

```
*** EXPOSED   vyomquant/production/database_url   (whole value, password component)  LIVE

CRITICAL   vyomquant/production/database_url   (password)
  commits touching it : 4
  files that held it  : 15
  present at HEAD     : no
  first published     : 2026-08-14  (12a799e603)
```

`jwt_secret` and `master_encryption_keys` both still report **`clean`**, so the two rotations
that needed no operator have held. Only the one that needed a human has not.

**This is not a stale report.** `exposed` requires all three of live, in-history, and not
public-by-design (`audit_secrets_in_git_history.py` §`main`), and `is_live()` is true only for
secret ARNs **referenced by the running ECS task**. The value is fetched from Secrets Manager
at scan time and the script refuses to run on a shallow clone. The sweep also still classifies
`supabase_anon_key` as `NOT AN INCIDENT`, so it has not become indiscriminate.

**Leading hypothesis, NOT yet verified — it needs an AWS read nobody has done:** the live
secret has been reverted to the value this document recorded as kept in `AWSPREVIOUS`. The
evidence for it is that the audit matches commits from **August** (`12a799e603`, `8992f2eda7`,
`659c04df77`, `fbaf266fdb`) with `present at HEAD: no` — that is the *pre-rotation* password,
not a newly committed one. Nothing published since 2026-10-23 could match it. The competing
explanation, that a new commit re-introduced the current password, is inconsistent with those
commit dates.

If that hypothesis holds, production is serving on the published password, and §`Required
actions` item 1 is the remedy — unchanged, and its pre-flight is still valid.

**Do not mark this closed again from a deployment log.** The Resolution summary below did
exactly that on 2026-10-23 and was contradicted four weeks later by the scheduled sweep. The
only evidence that settles it is `audit_secrets_in_git_history.py` exiting 0, read on the day.

**Repository visibility:** `PUBLIC` (`gh repo view` → `"visibility": "PUBLIC"`, 0 forks,
1 collaborator, 0 deploy keys). **Still public.** Re-confirmed 2026-11-22.

## Resolution summary — as recorded on 2026-10-23, and no longer true of `database_url`

The `database_url` row below is retained as the record of what was done and verified that day.
It is **superseded** by the status block above; the other two rows still hold.

| Secret | Rotated | Evidence |
|---|---|---|
| `database_url` | yes | new `AWSCURRENT` 15:26:16+05:30, prior kept `AWSPREVIOUS`, service `232 → 234`, reports `clean` |
| `jwt_secret` | yes | fingerprint `1ba08925c720 → 69ec7601df82`, deployment `COMPLETED`, `--verify` confirms production-grade and absent from history |
| `master_encryption_keys` | yes | fingerprint `baff8a448794 → bade92adbfb2` by prepend → redeploy → retire → redeploy, ends at a single key, not in history |

Production after three consecutive deployments: ECS task `RUNNING health=HEALTHY`,
`running=1/1`, `rolloutState=COMPLETED` on `vyomquant-api:234`, ALB target group `healthy`,
stored DSN connects as `postgres`. **None of the three deployments failed or rolled back.**

The `jwt_secret` rotation is additionally proven by the boot itself: `main.py:320` calls
`assert_jwt_secret_is_production_grade()` and raises on a weak value, so a task that reaches
`RUNNING` has necessarily accepted the new secret.

Two of the three rotations required **no human to handle the secret at all** — the value was
generated in-process and never printed, prompted for, pasted, or placed on a command line.
Only the database password needed an operator, because Supabase had to be told the same
string.

## What remains

This heading read "What remains, none of it a live credential" until 2026-11-22. That is no
longer true: the `database_url` password is live and exposed, per the status block at the top.
The four items below were always the non-credential remainder and are unchanged — they are
**not** the outstanding exposure, and item 1 in particular is still a delete-not-rotate task.

1. **Two orphaned secrets** still hold the old published values:
   `/vyomquant/production/MASTER_ENCRYPTION_KEYS` and `/vyomquant/production/JWT_SECRET`.
   Referenced by nothing (checked against the running task definition's 11 `valueFrom`
   ARNs), so their contents authenticate nothing now. **Remedy is delete, not rotate.**
   Four further unreferenced uppercase duplicates exist; three of them currently *mirror
   live values*, which is worse than holding dead ones, because the next rotation leaves
   them stale and a future operator may wire one up.
2. **The git-history purge** of every old literal. Destructive, and it does not reach
   existing clones — which is precisely why rotation was the control that mattered.
3. `vyomquant/production/supabase_key` returns `ResourceNotFound`, so sweep coverage is
   20/21 with one **unknown**.
4. **The repository is still public.** Note the sweep only compares against secrets that
   exist in Secrets Manager *today*; a credential leaked and since deleted from AWS would
   not be detected by it at all.

## Original incident record

The sections below are the finding as first established, retained unchanged.

## Why this was not found earlier

SEC-01 was filed as "production Postgres credential hardcoded in a tracked script",
naming one file: `scripts/run_schema_migration_prod.py`. That file was deleted and a
test (`tests/test_migration_tooling.py::test_sec01_leaking_script_is_deleted_and_never_returns`)
keeps it deleted. The finding's remaining work was recorded as "rotate the password".

Scoped to that one file, the evidence said the exposure was already closed: the password
in that file is 23 characters, the live one is 17, and PostgreSQL stores one password per
role, so the leaked value could no longer authenticate. **That conclusion was correct about
that file and wrong about the repository.** A full-history sweep against every readable
Secrets Manager value found three *other* live secrets, in files SEC-01 never named.

The lesson is about the shape of the finding, not the fix: a leak finding scoped to a
single path cannot be closed by remediating that path.

## Confirmed exposures

All three are absent from `HEAD` and present in history, so they are invisible to a
working-tree scan and fully recoverable by `git clone`.

| Secret | Exposed since | Days public | Where | Severity |
|---|---|---|---|---|
| `vyomquant/production/master_encryption_keys` | 2026-07-22 (`4428a4da`) | ~93 | `aws_secrets_deploy.py` | **CRITICAL** |
| `vyomquant/production/jwt_secret` | 2026-07-22 (`4428a4da`) | ~93 | `aws_secrets_deploy.py` | **CRITICAL** |
| `vyomquant/production/database_url` (password) | 2026-08-14 (`12a799e6`) | ~70 | 15 files under `scripts/` | **CRITICAL** |

Commits carrying the database password: `12a799e603`, `8992f2eda7`, `659c04df77`, `fbaf266fdb`.
The last of those is titled *"Remediate SEC-01, …"* — the remediation commit moved the
literal rather than removing it from history.

### Not an incident

`vyomquant/production/supabase_anon_key` also matched. Supabase anon keys are **public by
design**: shipped in the browser bundle, stored as the `VITE_SUPABASE_ANON_KEY` CI secret
precisely so it can be published, and protected by RLS rather than by secrecy. Reporting it
alongside the three above would make the real findings easier to dismiss.

### Coverage caveat

20 of 21 production secrets were readable and compared. `vyomquant/production/supabase_key`
returned `ResourceNotFound` and is therefore **unknown, not clean**.

`SUPABASE_JWT_SECRET` is **clean**. This matters: user login tokens are Supabase-issued and
verified with that secret, so existing user sessions are *not* forgeable from what leaked.

## What each leaked secret grants

**`master_encryption_keys`** — the Fernet key(s) for `APIKeyVault`
(`backend_app/backend/api_key_vault.py:96-99`), which encrypts
`exchange_keys.encrypted_api_key / encrypted_secret_key / encrypted_password`.
Anyone with this key *and* a copy of those rows can decrypt customer exchange API keys.
Blast radius is bounded: **`exchange_keys` holds 2 rows.**

**`jwt_secret`** — HMAC key for tokens the platform mints itself, e.g. the model-download
token in `backend_app/routers/strategy_operations.py:5704`. Distinct from
`SUPABASE_JWT_SECRET`, which verifies user logins and did **not** leak. Rotating
`JWT_SECRET` invalidates outstanding short-lived platform tokens; it does **not** log users out.

**`database_url` password** — direct connection as `postgres` to the production database
via the Supavisor pooler (`aws-1-ap-southeast-1.pooler.supabase.com:6543`). Full read/write
on all 182 user profiles, 198 execution records and everything else. **This is the one that
matters most**, because it also yields the ciphertext that `master_encryption_keys` decrypts.

## Rotation mechanics, verified before recommending anything

**`MASTER_ENCRYPTION_KEYS` rotation is non-destructive**, but only because of which vault
is actually in use:

* `api_key_vault.py:96-99` builds a **`MultiFernet`** from a comma-separated list — first
  key encrypts, *all* keys decrypt. Prepending a new key leaves existing ciphertext
  readable. This is the vault holding the 2 live rows. Helpers already exist:
  `APIKeyVault.generate_new_master_key()` and `APIKeyVault.rotate_key(user_id, exchange_id)`.
* `core/credential_vault.py:285` takes **only the first key** and runs it through PBKDF2 to
  derive a single `Fernet`. Prepending a new key there would silently make its ciphertext
  undecryptable. **It has no production callers** (referenced only by its own module, tests,
  and `test_strategy_dag_architecture.py`, which treats importing it as a violation) and it
  stores to Redis, not Postgres. So this path carries no data and no rotation risk today —
  but it is a live trap for any future rotation.

## Required actions, in order

Rotation must come first. Purging history without rotating leaves every existing clone
holding a working credential; rotating without purging leaves the dead value published.

1. **Rotate the database password.** `scripts/rotate_database_password.py --stage / --redeploy / --verify`.
   Pre-flight confirmed: rolling deploy at `minimumHealthyPercent=100`, circuit breaker
   `rollback=true`, so a mismatched password self-corrects with the old task still serving.
2. **Rotate `JWT_SECRET`.** New 64-byte random value; must satisfy
   `Settings.assert_jwt_secret_is_production_grade()` (≥32 bytes, ≥8 distinct characters,
   no placeholder substrings) or the application refuses to boot.
3. **Rotate `MASTER_ENCRYPTION_KEYS`.** Generate a key, **prepend** it comma-separated,
   redeploy, re-encrypt both `exchange_keys` rows with `rotate_key()`, then drop the old key
   in a second deploy.
4. **Delete the orphaned `/vyomquant/production/DATABASE_URL`** secret. Nothing references
   it; it holds a third, different password for the same role and is a trap for a future
   operator.
5. **Purge history** (`git filter-repo` + force-push). Destructive and rewrites published
   history; requires explicit sign-off. Note this does not reach existing clones, forks
   (currently 0) or GitHub's cached views, which is why rotation is the control that matters.
6. **Consider making the repository private**, which reduces exposure of anything not yet found.
7. **Resolve `vyomquant/production/supabase_key`** (`ResourceNotFound`) so coverage is complete.

## Tooling added

All read-only and printing no secret material (names, lengths, salted digests only):

* `sec01_full_sweep.py` — every readable production secret vs all of history. Retries
  throttling and **fails loudly** on unreadable secrets. Replaces a first attempt that
  silently compared only 4 of 11 secrets and still printed a verdict.
* `sec01_locate_all.py` — per-secret commit/path/first-publication map with severity.
* `sec01_preflight.py` — read-only rotation preconditions.
* `sec01_is_leak_live.py`, `sec01_leak_target.py` — the single-file analysis, retained
  because its narrow conclusion is the thing that needed correcting.

These live in the session scratch directory and should be moved under `scripts/` if the
sweep is to be run periodically, which it should be.
