# Genuine HTTP 404 for unknown frontend routes — architecture comparison

**Status: specified, not implemented.** Neither option below has been deployed or proven
against the live distribution. This document exists so the choice is made from event
semantics rather than from guesswork, and so the interim soft 404 is not mistaken for the
finished thing.

## What is live today, and why it is not enough

`spa-rewrite` v2 branch 9 rewrites unknown **navigation** to `/404.html`. The visitor sees
the branded page. **The HTTP status is 200.** That is a soft 404: correct for a human, wrong
for a crawler, and it is the defect v2 was originally meant to remove.

Assets cannot reach that branch — branch 3 returns for any URI containing a dot — so a missing
`.js` or `.css` still fails as an asset rather than being handed an HTML body.

## Why the obvious fix is unavailable

`CustomErrorResponses` would map S3's 403 to `/404.html` with `ResponseCode: 404`. It is not
usable here, and this was established by reading the live configuration rather than by
assumption:

- The field exists **only** on `DistributionConfig`. Dumping the live config shows the
  `/api/*` cache behaviour has keys for `CachePolicyId`, `FunctionAssociations`,
  `OriginRequestPolicyId` and others — and **no** `CustomErrorResponses`. There is no
  per-behaviour form of it.
- The distribution has nine behaviours pointing at `ALB-vyomquant-backend`: `/api/*`,
  `/auth/v1/*`, `/rest/v1/*`, `/storage/v1/*`, `/graphql/v1*`, `/ws/*`, `/health*`,
  `/metrics*`, `/openapi.json`.
- **Eleven backend files return HTTP 403**, including `core/dependencies.py` (four sites),
  `core/subscription_dependencies.py`, `core/subscription_middleware.py` and
  `routers/copilot.py`.

So a global `403 → /404.html` would convert every subscription-gate, authorisation and MFA
refusal from JSON into an HTML 404 page. Measured on production, an unauthenticated
`/api/billing/currency` returns **401 `application/json`**, so the 401 path is untouched — but
the 403 path is exactly what authorisation failures use.

The 404-only variant has the same defect in smaller form: the API legitimately returns 404 for
missing resources, and those would become HTML too.

## Option A — viewer-request marker plus viewer-response status rewrite

A second CloudFront Function on `viewer-response`, on the same behaviour.

```
viewer-request  : unknown navigation -> request.uri = '/404.html'
                  and set a marker header on the request
origin          : S3 returns /404.html with 200
viewer-response : marker present -> response.statusCode = 404
```

### The restriction, and why the interim rewrite defuses it

**A viewer-response function does not execute when the origin returns 400 or higher.** That
is what killed the original plan: leaving unknown paths to miss meant S3 answered 403, and no
viewer-response function would ever have run to correct it.

The interim rewrite is therefore not merely a stopgap — it is **the prerequisite that makes
Option A possible at all.** Because the origin now returns a real 200 for an object that
genuinely exists, viewer-response runs and can set the status.

### How the original URI is recovered

It is not recovered from `request.uri`. In a viewer-response event, `request.uri` reflects the
value **after** viewer-request modified it, so it reads `/404.html` — indistinguishable from
someone requesting the error page directly.

The marker is therefore explicit: viewer-request sets a request header, and the
viewer-response event exposes `event.request.headers`. A direct request to `/404.html` returns
at branch 3 before any marker is set, so it keeps its 200 — which is a stated requirement.

**To verify before implementing** (none of this is yet confirmed against the live
distribution):

1. That a header set in viewer-request is visible in `event.request.headers` in
   viewer-response on the **same** request.
2. Behaviour on a **cache hit**. Both functions run per viewer request, so the marker should
   survive — but this must be observed, not reasoned about, because a cached response could
   otherwise serve a 404 status to a later direct request for `/404.html`.
3. That the marker does not enter the cache key. `CachePolicyId` is `None` on this
   distribution, so caching is governed by legacy `ForwardedValues`; the whitelisted headers
   must be checked, or two URLs could share one cached status.
4. That `statusCode` is actually writable in viewer-response for this runtime
   (`cloudfront-js-2.0`).

### Cost and operability

No additional service. Same pricing model as the existing function, sub-millisecond, no VPC,
no cold start. Rollback is removing one association.

**Risk:** a bug sets 404 on responses that should be 200. The blast radius is the S3
behaviour only, and the association can be removed in one call.

## Option B — Lambda@Edge on origin-response, scoped to the S3 behaviour

```
origin-response : inspect the S3 response; if it is a missing-key error for a
                  navigation request, replace body and set status 404
```

### What it can do that Option A cannot

It sees origin errors, so it does not need the interim rewrite and could act on the raw 403.
It can also distinguish a missing key from an unrelated origin failure — a genuine S3 outage
returning 503 should not be presented as a branded 404, and Option A cannot tell those apart
because it never sees them.

### What it must be made to do

- Attach to the **S3 behaviour only**. Lambda@Edge associations are per behaviour, so the ALB
  behaviours are untouched by construction — the property `CustomErrorResponses` cannot offer.
- Distinguish `AccessDenied` on a missing key from a real permissions failure. With Origin
  Access Control both surface as 403, so the discrimination has to come from the request path
  (extensionless navigation) rather than from the status alone.
- Supply the branded body itself, or fetch `/404.html`. Fetching from inside the function adds
  a request per miss.

### Cost and operability

Materially heavier. Lambda@Edge is billed per request **and** per GB-second, replicates to
every edge location, and carries cold starts measured in tens of milliseconds. Deployment is
slower: a new version must be published and the distribution updated, and **deleting a
replicated function requires removing the association and waiting for replicas to clear**,
which makes rollback minutes rather than seconds.

It also requires `us-east-1` deployment and an execution role, neither of which this project
currently has for edge compute.

## Recommendation

**Option A**, for three reasons specific to this distribution:

1. The interim rewrite already satisfies its one hard prerequisite — the origin returns 200,
   so viewer-response executes.
2. It needs no new service, role or region, and rollback is removing one association.
3. The discrimination Option B is better at — telling a missing key from an origin outage —
   is not needed, because the interim rewrite means unknown navigation never reaches the
   origin as an error in the first place.

Option B remains the right answer if the S3 behaviour ever needs to present genuine origin
failures differently from missing keys.

## Option C — S3 error document

Rejected on inspection. An S3 **website** endpoint supports an error document with a 404
status, but website endpoints cannot be used with Origin Access Control: they require a
public bucket and serve over HTTP only. This distribution uses the **REST** endpoint
(`vyomquant-frontend.s3.ap-southeast-1.amazonaws.com`) with OAC `E2GHLQKNHIZPNX`, which is
why a missing key returns `403 AccessDenied` rather than 404 in the first place.

Switching would mean making the bucket public to win a status code. Not a trade worth making,
and it would also invalidate the OAC-based reasoning the rest of this document rests on.

## Implemented: Option A, built to fail safe

`infra/cloudfront/spa-404-status.js`, a **viewer-response** function on the same behaviour.

```
viewer-request  (spa-rewrite)     unknown navigation -> uri = /404.html
                                  and request.headers['x-vq-notfound'] = '1'
origin          (S3)              /404.html exists -> 200
viewer-response (spa-404-status)  mark present AND status 200 -> statusCode = 404
```

### The one thing that could not be settled before deploying

Whether a request header set in viewer-request reaches the viewer-response event is not
documented precisely enough to bet a release on, and `test-function` cannot answer it: it
replays an event the caller invents, so it proves the function's logic and nothing about what
CloudFront actually populates.

**So the function was built to make that uncertainty harmless.** If the mark does not arrive,
every branch is skipped and the response is returned untouched — HTTP 200 with the branded
page, which is exactly what production already served. The worst outcome of publishing is *no
change*, never a regression. That is what makes production the right place to prove it, rather
than a scratch distribution nobody will maintain.

It also emits three diagnostic headers — `x-vq-saw-uri`, `x-vq-saw-mark`,
`x-vq-origin-status` — so a single `curl -I` after publication says whether the mechanism
works and, if not, exactly which half failed.

### Why the mark, and not the URI

By the time viewer-response runs, `request.uri` reads `/404.html` for a rewritten unknown
route **and** for a direct request to the error page. Keying on the URI would therefore make
`/404.html` itself return 404, which the brief requires it not to. The mark is the only
discriminator that separates the two.

### Guards

- **Only a 200 is ever promoted.** A 301 is left alone, so the canonical redirects keep
  working; a 503 is left alone, so an origin outage is not presented as a missing page.
- **Strict equality on the mark** (`=== '1'`), so a stray or spoofed header cannot turn a
  working page into a 404.
- **Tolerates a malformed event** — no request object, or no headers — by returning the
  response unchanged.
- **API isolation is structural**: associated with `DefaultCacheBehavior` only, exactly like
  `spa-rewrite`. Every ALB behaviour reports `FunctionAssociations` Quantity 0.

### Cache behaviour

Both functions run on every viewer request, cache hit or miss, so the mark is evaluated
per-request while the body is served from cache. `/nonexistent-a`, `/nonexistent-b` and
`/404.html` share one cached object — the rewrite happens before the cache key is computed —
and the status is decided per request. A direct `/404.html` therefore still gets 200 even
when the cached body was last populated by a 404'd request.

The mark is a request header and `CachePolicyId` is `None`, so it does not enter the cache key
unless someone adds it to the legacy `ForwardedValues` whitelist.

## What must not happen in the meantime

- Do not describe the current behaviour as a 404. It is a 200 serving a branded document.
- Do not add `CustomErrorResponses` as a shortcut. The ALB behaviours cannot be excluded from
  it.
- Do not attach `spa-rewrite` to a wider cache behaviour. Branch 9 would rewrite API paths to
  HTML; `tests/unit/spaRewriteFunction.test.js` demonstrates that explicitly rather than
  implying the function is safe everywhere.

## Publication runbook

Two functions are published, in this order. The order matters: `spa-rewrite` setting a mark
nobody reads changes nothing, whereas associating the reader first would have it looking for a
mark that is never set — a no-op either way, but only one order leaves a coherent intermediate
state.

Configs are passed as **files**, never inline. PowerShell will not pass `\"` through to the AWS
CLI inside a double-quoted argument, and the inline form in the v2 proposal doc is the shape
that fails there.

### 1. Re-publish `spa-rewrite` with the mark

```bash
aws cloudfront describe-function --name spa-rewrite --stage DEVELOPMENT --query ETag --output text
aws cloudfront update-function --name spa-rewrite --if-match <ETag> \
  --function-config file://infra/cloudfront/function-config-v2.json \
  --function-code fileb://infra/cloudfront/spa-rewrite-v2.js
python scripts/test_cloudfront_function.py DEVELOPMENT    # 26 cases + the mark assertions
aws cloudfront publish-function --name spa-rewrite --if-match <ETag-from-update>
```

The harness is the gate, and it now checks the mark header rather than `request.uri` alone. A
build that rewrites correctly but sets no mark would otherwise pass every case and still leave
the 404 soft.

`function-config-v2.json` carries the comment `... + notfound mark (v2.1)`. That string is how
`describe-function` answers "is the marking version live?" — the previous comment ended `(v2)`.
Checking the comment is cheaper and less ambiguous than diffing the body.

### 2. Create and associate `spa-404-status`

```bash
aws cloudfront create-function --name spa-404-status \
  --function-config file://infra/cloudfront/function-config-404-status.json \
  --function-code fileb://infra/cloudfront/spa-404-status.js
aws cloudfront publish-function --name spa-404-status --if-match <ETag>
```

Then associate it as **`viewer-response` on `DefaultCacheBehavior` only**. Every ALB behaviour
reports `FunctionAssociations` Quantity 0 and must keep reporting it: that association scope is
the whole of the API-isolation argument, since `CustomErrorResponses` could not be used
precisely because it cannot be scoped.

`test-function` cannot validate this one. It replays an event the caller invents, so it would
only confirm that a response the harness built gets a status the harness asked for. The real
question is whether CloudFront carries the mark into the viewer-response event, and only a live
request answers that.

### 3. Verify against production

```bash
curl -sI https://www.vyomquant.in/nonexistent-route | head -20   # expect 404
curl -sI https://www.vyomquant.in/404.html          | head -20   # expect 200
curl -sI https://www.vyomquant.in/assets/missing.js | head -5    # expect 403 application/xml
curl -sI https://www.vyomquant.in/api/dag-tasks/    | head -5    # expect 404 application/json
```

Read `x-vq-saw-uri`, `x-vq-saw-mark` and `x-vq-origin-status` on the first two. They report
what the function actually received, which is the only direct evidence of whether the mark
propagates:

| `x-vq-saw-mark` | Meaning |
| --- | --- |
| `1` on `/nonexistent-route`, status 404 | Working as designed. |
| `(absent)`, status 200 | The mark does not survive to viewer-response. Option A is not viable as built; the soft 404 remains and nothing regressed. Reconsider Option B. |
| `1`, status still 200 | The mark arrives but the promotion did not apply — a fault in `spa-404-status`, not in the architecture. |

Remove the three diagnostic headers once the answer is recorded. They cost ~600 bytes and name
internals on every public response.

### Rollback

Rollback is per function and takes effect in roughly a minute.

- **Disown the promotion**: remove the `viewer-response` association. The site returns to the
  soft 404 immediately; `spa-404-status` can be left published and unassociated.
- **Return to v1 routing**: `update-function` with
  `--function-config file://infra/cloudfront/function-config-v1.json` and
  `--function-code fileb://infra/cloudfront/rollback/spa-rewrite-LIVE-snapshot.js`, then
  `publish-function` and an invalidation. That snapshot is the blanket `/index.html` rewrite
  that was live before BLOG-06A, and it **undoes prerendering too** — `/` would serve the empty
  shell again. It is the lever for a routing emergency, not for a 404 that is merely wrong.
