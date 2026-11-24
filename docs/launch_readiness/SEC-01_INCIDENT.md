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

**THE `AWSPREVIOUS` REVERT HYPOTHESIS WAS WRONG. It was measured on 2026-11-22 and refuted.**

An earlier revision of this block guessed that the live secret had been rolled back to the
value kept in `AWSPREVIOUS`. `secretsmanager list-secret-version-ids --include-deprecated`
says otherwise:

| Version created (UTC) | Stage |
|---|---|
| 2026-07-29 13:48 | deprecated |
| 2026-08-09 03:31 | deprecated |
| 2026-09-30 05:17 | deprecated |
| **2026-10-23 09:56** | **AWSPREVIOUS** |
| **2026-11-16 13:34** | **AWSCURRENT** |

Read against account `273709947018`, region `ap-southeast-1`, as `vq-deployer`. No secret
material was read — version ids, stages and timestamps only.

Two things follow, and the second is the serious one.

**The October rotation was real and was done correctly.** The Resolution summary below records
"new `AWSCURRENT` 15:26:16+05:30", and 15:26:16 +05:30 is 09:56 UTC — the 2026-10-23 version
above, to the minute. That half of this document is corroborated, not contradicted.

**There was no revert. There was a FIFTH rotation on 2026-11-16**, which created a new version,
promoted it to `AWSCURRENT` and demoted October's to `AWSPREVIOUS`. The live password is
therefore 24 days old as of this writing, not the August one and not the October one.

Which leaves exactly one reading consistent with the sweep. The sweep, run on 2026-11-22,
reports the **live** value's password component as recoverable from history, first published
**2026-08-14**. Nothing written on 16 November can appear in a commit from 14 August unless the
value written was one that had already been published.

**So the 2026-11-16 rotation appears to have set the production database password to a value
that is already public in this repository's history.** Not a stale rotation — a fresh rotation
onto a known-compromised credential.

**CONFIRMED BY MEASUREMENT, 2026-11-23. This is no longer an inference.** The paragraph that
stood here asked for the digests to be compared before anyone treated it as fact. They have
been. Read as `arn:aws:iam::273709947018:user/vq-deployer` via boto3 (profile `vq-admin`,
`ap-southeast-1`), read-only — nothing was written, rotated or modified, and no secret
material was printed at any point:

| Property of the live `AWSCURRENT` value | Result |
|---|---|
| password length | 21 chars raw, 23 percent-encoded |
| requires URL-encoding | **yes** |
| raw password found in `git log --all -p` | **no** |
| percent-encoded password found | **YES — 30 matching lines** |
| whole DSN found | **YES — 30 matching lines** |

8,298,713 lines of history were scanned with the same argv
`audit_secrets_in_git_history.history_text` uses, so this cannot disagree with the sweep.
The version stages corroborate the timeline in the table above exactly, once converted:
boto3 returns local-time datetimes, so a reading of `15:26` for the October version is
`+05:30`, i.e. the 09:56 UTC already recorded.

**AND THE EXPOSURE IS ENCODED-ONLY, WHICH HAD DEFEATED THE GUARD MEANT TO CATCH IT.**
The live password appears in history *only* in its percent-encoded DSN form; the raw string
does not appear at all. `--stage`'s history check searched the RAW string the operator types,
while the sweep searches the ENCODED form that `urlsplit().password` returns. Tested against
the live value, both implementations in one run:

```
guard as originally written (raw only) -> published=False -> ALLOW
guard as fixed (raw + encoded)         -> published=True  -> REFUSE
```

So the guard added in response to this incident **would have allowed the very password
production is running**, and a sixth rotation could have re-staged it. Fixed in #414, which
searches both forms; `cmd_stage`'s "that is already the stored password" check had the same
raw-versus-encoded defect and now `unquote`s before comparing. Neither is a claim about what
was staged on 16 November — only that the control was not yet capable of refusing it.

**WHAT THIS CHANGES ABOUT THE REMEDY.** §`Required actions` item 1 still applies, but on its
own it is now insufficient:

1. The replacement password must be **freshly generated by Supabase**, never chosen, reused or
   copied from a script, a note or this repository.
2. **`--stage` now refuses a password that is already recoverable from git history.** That is
   the guard this incident was missing: on 16 November the length check and the
   not-the-current-value check both passed, and nothing asked the one question that mattered.
   It streams `git log --all -p --no-color --unified=0` — character-for-character the command
   `audit_secrets_in_git_history.history_text` runs, so this tool and the scheduled sweep
   cannot disagree about what "recoverable from history" means — and compares in-process, so
   the password never reaches a command line.

   The two failure arms are deliberately asymmetric. **Found in history: refused, no
   override.** **Scan could not run: refused, overridable with `ALLOW_UNCHECKED_HISTORY=1`** —
   because "I could not check" is not "it is safe", but a broken scan must not hard-block an
   emergency rotation either. Pinned in both directions by
   `tests/test_sec01_stage_refuses_a_published_password.py`.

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
