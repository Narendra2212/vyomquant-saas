# Proposed change to the `spa-rewrite` CloudFront Function

> ## CORRECTION (SEO-04): the object layout in this document is superseded
>
> This document originally had the prerendered homepage written to `dist/index.html` and
> application routes pointed at a separate `/shell.html`. **That was unsafe in the window
> before v2 is published**, and implementing the prerender is what exposed it.
>
> The live function (v1) rewrites every extensionless path to `/index.html`. So the moment a
> build containing a prerendered `index.html` reached S3 — with no function change at all —
> `/app/dashboard`, `/signin` and every other application route would have been served
> homepage markup. React replaces it a frame later, but a crawler following a link to
> `/signin` reads the homepage, and the visible result is the landing page flashing over the
> authenticated product. The rollback would have been re-uploading a previous build.
>
> **The layout now in `infra/cloudfront/spa-rewrite-v2.js` and `scripts/prerender.mjs`:**
>
> | Path | Object | Why |
> | :--- | :--- | :--- |
> | `/` and `/index.html` | `/home/index.html` | prerendered homepage |
> | `/download`, `/marketplace`, `/legal/*` | `/<route>/index.html` | prerendered |
> | application routes | `/index.html` | the **untouched** `vite build` shell |
> | unknown | *(unchanged URI)* | origin miss → `CustomErrorResponses` → 404 |
>
> `dist/index.html` is never written by the prerender. There is no `shell.html`. **The
> artifact is therefore inert under v1**: every extensionless path still resolves to the same
> untouched shell, production behaviour is byte-for-byte unchanged, and the documents are
> switched on by publishing v2 rather than by uploading them.
>
> Two consequences worth stating:
>
> 1. **The staged rollout is now a property of the file layout, not a procedure.** Deploying
>    the prerendered objects first is no longer something to remember — it is what happens.
> 2. **The root is handled before the asset branch** in v2. `/index.html` contains a dot, so
>    if CloudFront applies `DefaultRootObject` before the function runs, the asset branch
>    would pass the homepage straight through to the shell and leave the most important page
>    on the site unprerendered. Handling both spellings of the root first makes the ordering
>    irrelevant rather than betting on it.
>
> `tests/unit/spaRewriteFunction.test.js` (59 cases) and
> `tests/unit/prerenderedHtml.test.js` (17 cases) pin both properties. The rest of this
> document — the 403-vs-404 reasoning, the apex-redirect warning, the rollback commands — is
> unchanged and still accurate.


**Status: PROPOSAL. Not applied.** Changing a CloudFront Function is a production
infrastructure change and needs explicit approval. Everything below was read back from the
live account (`273709947018`) on 2026-12-13; nothing here has been deployed.

## What is deployed today

Distribution `EEOXECPHQ8SR0`, default cache behaviour, **viewer-request** function
`arn:aws:cloudfront::273709947018:function/spa-rewrite` (runtime `cloudfront-js-2.0`,
created 2026-08-15, never modified):

```js
function handler(event) {
    var request = event.request;
    var uri = request.uri;
    // Check if the URI has a file extension (e.g. .js, .css, .svg, .png, .ico, .json)
    if (uri.indexOf('.') !== -1) {
        return request;
    }
    // Rewrite all SPA client-side routes to /index.html
    request.uri = '/index.html';
    return request;
}
```

There are **no** `CustomErrorResponses` on the distribution, and `DefaultRootObject` is
`index.html`. So those seven lines are the entire routing policy for every extensionless
path on `www.vyomquant.in`, `app.vyomquant.in` and `vyomquant.in`.

## Three consequences, all of them SEO-relevant

### 1. Every unknown path returns HTTP 200 (soft 404)

`/nonexistent-xyz` is extensionless, so it is rewritten to `/index.html` and S3 answers
200. Measured: every one of `/`, `/download`, `/marketplace`, the four `/legal/*`,
`/signin`, `/signup`, `/app/dashboard` **and** `/nonexistent-xyz` returns `200 text/html`.

Google treats a soft 404 as a quality problem: the page is crawled, indexed as a duplicate
of the shell, and counted against the site. It also means a typo'd inbound link looks fine
to monitoring.

### 2. Prerendered per-route HTML can never be served

A prerender step would emit `dist/download/index.html` and so on. CloudFront with an S3
origin does **not** resolve directory indexes for subpaths — only `DefaultRootObject` at
the root — so `/download` would 404 at S3. And it never even gets that far: the function
rewrites the URI to `/index.html` before the origin is consulted.

So **prerendering is blocked on this function**, not on the build. That is why the
prerender work is scoped behind this proposal rather than shipped against it.

### 3. The apex cannot be redirected to `www`

All three hostnames are aliases on one distribution with one behaviour, and the function
never looks at `Host`. Host canonicalisation has to happen here or not at all.

## Proposed replacement

**The function is `infra/cloudfront/spa-rewrite-v2.js`. Publish that file, not a listing
from this document.**

This section used to inline a draft copy of the code. That copy went stale and contradicted
the real artifact in four ways at once -- it mapped `'/'` to `/index.html` (the inverted
design that was rejected precisely because it changes production the moment the prerendered
objects land in the bucket), it put the asset branch first, it omitted the `/index.html`
root alias, and its step 5 rewrote unknown paths to `/404.html`, which is the soft-404
defect this whole proposal exists to remove. Anyone following the stale listing would have
published a function that undid the design. A runbook that carries its own copy of the code
is a second source of truth, so it no longer carries one.

`algo22-terminal/tests/unit/spaRewriteFunction.test.js` covers the artifact with 72 cases
and fails if `PRERENDERED` and `src/seo/canonical.js` disagree.

### Blog routing is computed, and it had to be

One article costs about **230 bytes** across `PRERENDERED` and `CANONICAL_URL_FOR_DOCUMENT`
(115 each, for a 41-character slug). Before this change the function was 9,916 bytes against
the 10,240-byte limit, leaving **324 bytes** — so an enumerated design admitted **exactly one
article**, or two with very short slugs. A twenty-article archive would have needed roughly
2.3 kB more than the function is permitted to contain.

So `/blog/<slug>` is resolved by a rule costing a fixed amount for any number of articles:

```
/blog                      -> /blog/index.html
/blog/<slug>               -> /blog/<slug>/index.html
/blog/<slug>/index.html    -> 301 /blog/<slug>
```

`SLUG_PATTERN` (`/^[a-z0-9]+(?:-[a-z0-9]+)*$/`) is the entire security boundary for that
branch. It admits lowercase alphanumerics in hyphen-separated groups and nothing else, which
rejects by construction: `..` and `.` cannot pass because dots are not in the class, so
traversal is impossible; `a/b` cannot pass because slashes are not either, so nested article
paths are impossible; `%2e%2e` has no `%`; and empty strings, edge hyphens, double hyphens and
uppercase all fail. Anything rejected falls through to the unknown branch and is passed
through unchanged, so the origin misses and `CustomErrorResponses` produce a real 404 — it is
never guessed at and never mapped to a different article.

The same pattern is declared independently in `src/lib/blog/schema.js`, because a CloudFront
Function cannot import anything. A slug the build accepts but the edge rejects is an article
that 404s in production; a slug the edge accepts but the build rejects is a URL pointing at an
object that was never generated. `spaRewriteFunction.test.js` asserts the two patterns agree
over a shared case list rather than assuming it.

### `BLOG_PRERENDERED` — why blog documents are not routed yet

**Publishing v2 with blog document routing enabled would break a route that currently works.**

`scripts/prerender.mjs` iterates `SITEMAP_PAGES`, and `/blog` is deliberately absent from it:
there are no published articles, and advertising an empty publication is the thin-content
pattern this work exists to avoid. So `dist/blog/index.html` is never built and never reaches
S3.

With document routing on, `/blog` would be rewritten to that missing key. Under Origin Access
Control S3 answers **403** for a missing key, `CustomErrorResponses` would map it to
`/404.html`, and the blog index would serve the 404 page. Today, under v1, `/blog` reaches the
shell and React renders the blog home correctly. So the regression would be introduced *by
publishing the fix* — which is exactly the hazard rule 3 in the function header states: a
route mapped here must already exist in the bucket.

`BLOG_PRERENDERED = false` makes v2 publishable **now**. While it is false, `/blog` and every
`/blog/<slug>` are treated as shell routes, which is byte-for-byte what v1 does with them
today, and an invalid slug reaches the app's own not-found view rather than an edge 404 — so
the site has one not-found experience rather than two.

The flag is modelled on `REDIRECT_APEX` in the same file: an off-by-default switch whose
prerequisite is written down next to it, asserted by the test suite, and flipped in the same
change that satisfies the prerequisite.

**Flip it only in the change that:**

1. adds the blog paths to `SITEMAP_PAGES` (which requires at least one published article),
2. runs `npm run prerender` and confirms `dist/blog/index.html` and each
   `dist/blog/<slug>/index.html` exist and are non-empty,
3. verifies those objects are present in `s3://vyomquant-frontend/` after the sync.

The prefix rule itself stays fully tested while the flag is off: the suite forces
`BLOG_PRERENDERED` to true in an isolated evaluation and drives `blogDocumentFor` /
`blogCanonicalFor` against the same slug set, because a rule that is only exercised after a
flag flip is a rule nobody has tested.

### Where the headroom came from

Reclaiming space was a prerequisite, not housekeeping. The function went from 9,916 to
**9,540 bytes — 700 free** — while *gaining* the blog branch, by moving explanatory prose into
this document. What stayed inline is limited to invariants a future editor could break by
accident: the branch-order warning, the root-spelling exclusion, the segment-boundary rule for
shell prefixes, and the `REDIRECT_APEX` warning. The size limit is asserted by the test suite,
so this cannot regress silently.

### Branch order, which is load-bearing

1. **The root**, both `/` and `/index.html`, rewritten to `/home/index.html`. First, because
   CloudFront may apply `DefaultRootObject` before the function runs, and `/index.html`
   contains a dot -- so the asset branch would otherwise pass the homepage straight through
   unprerendered.
2. **Canonical redirect** for a prerendered document requested by its own S3 key: 301 to the
   clean URL it backs. Also before the asset branch, for the same dot-in-the-URI reason. See
   below.
3. **Assets** pass through untouched, so `/assets/*`, `/robots.txt`, `/sitemap.xml`,
   `/release.json` and `/404.html` keep byte-for-byte v1 behaviour.
4. **Trailing slash** normalised, matching `normalisePath()` in `src/seo/canonical.js`.
5. **Apex to `www`**, gated behind `REDIRECT_APEX`, which is `false` until DNS moves.
6. **Prerendered documents** for the seven public routes.
7. **Application routes** render from the untouched shell at `/index.html`.
8. **Unknown paths are passed through unchanged**, deliberately -- see the 404 half below.

### The reachable `.html` duplicates, and the redirect that retires them

Found by verifying production after the `b9a39f65` deploy, and worth recording because the
prediction was wrong. The prerendered documents were expected to return **403** while v1 was
still published, on the reasoning that v1 would keep them unreachable. They return **200**.

v1 only rewrites URIs *without* a dot. `/home/index.html` contains one, so it is never
rewritten, reaches S3, finds a real object and is served. Every prerendered document has
been publicly fetchable since the artifact landed in the bucket.

This is not an outage and did not change any existing route: `/`, `/app/dashboard`,
`/signin`, `/download` and `/marketplace` all still serve the 4,430-byte shell with an empty
`#root`, verified. The documents are orphans -- each self-canonicalises to its clean URL,
nothing links to them, and no sitemap entry names them -- so the practical indexing exposure
is close to nil. But they duplicate the seven pages this work exists to get indexed, so v2
retires them with one hop via `CANONICAL_URL_FOR_DOCUMENT`.

Two exclusions carry the risk:

- **`/index.html` is never redirected.** `DefaultRootObject` may hand the function
  `/index.html` for a request to `/`, so redirecting it to `/` can bounce the homepage
  forever. Both root spellings are *rewritten* instead, which the client never sees.
- **`/404.html` is never redirected.** It is the `CustomErrorResponses` target and has no
  clean URL to point at.

The `Location` is absolute (`https://www.vyomquant.in/...`) so one hop fixes hostname and
path together, which matters because `app.vyomquant.in` is an alias on this distribution.
This is independent of `REDIRECT_APEX`.

### The 404 half needs more than the function

A viewer-request function can rewrite a URI but **cannot set a response status**. Returning
a real 404 therefore needs one of:

- **(a) A `CustomErrorResponse`** mapping **both 403 and 404** to `/404.html` with
  `ResponseCode: 404`. With Origin Access Control and a `GetObject`-only bucket policy, S3
  answers **403 AccessDenied** for a missing key rather than 404, so mapping only 404 would
  leave every unknown path on the 403 — confirmed empirically against this bucket. The
  function already does *not* rewrite unknown paths (branch 8), so this setting is the whole
  remaining change. **This is the recommended option**: one distribution setting, no second
  function,
  and `404.html` can be a prerendered copy of the app's existing `NotFound` component.
- **(b) A viewer-**response** function** that rewrites the status for responses whose
  request URI was flagged. More moving parts, and it needs a second function association.

Option (a) also means the function keeps working unchanged if the prerender list grows.

### Host canonicalisation, if the apex is ever pointed at CloudFront

Nothing to add: the branch is already in the artifact, gated behind `REDIRECT_APEX`. Flip
that one flag to `true`.

**Flip it in the same change that points the apex A/AAAA records at the distribution, not
before.** Today the apex resolves to GoDaddy forwarding IPs that already 301 to
`https://www.vyomquant.in`, so CloudFront never sees an apex request and the branch is dead
code. Enabling it while GoDaddy's forward is also live is how a redirect loop gets built.
`infra/dns-apex-migration.md` holds the DNS half.

`app.vyomquant.in` is deliberately **not** redirected: it may be used operationally to
reach the authenticated app, and breaking it to win a duplicate-content point is the wrong
trade. The self-referencing canonicals shipped in PR #507 already consolidate it onto
`www` for indexing purposes.

## Deployment requirements for prerendering

Beyond the function, prerendering needs the deploy workflow to upload the per-route
documents. `06-frontend-deploy.yml` currently `aws s3 sync`s `dist/`, which would carry
`dist/download/index.html` to `s3://vyomquant-frontend/download/index.html` automatically —
so **no workflow change is needed** provided the prerender step writes into `dist/` before
the sync. The CloudFront invalidation already uses `/*`.

## Rollback

CloudFront Functions are versioned and the current code is recorded verbatim at the top of
this document. Rollback is `aws cloudfront update-function` with the v1 body followed by
`publish-function`, then an invalidation. No S3 change is involved, and the prerendered
documents are inert while v1 is live because v1 never routes to them.

## Exact commands, for whoever approves this

```bash
# 0. The artifact must fit. CloudFront Functions cap the code at 10,240 bytes, COMMENTS
#    INCLUDED, and this file runs close to it -- confirm before spending an ETag.
wc -c infra/cloudfront/spa-rewrite-v2.js   # must be < 10240

# 1. Snapshot the live function first.
aws cloudfront get-function --name spa-rewrite --stage LIVE spa-rewrite-live-snapshot.js
diff spa-rewrite-live-snapshot.js infra/cloudfront/spa-rewrite-v1.js   # expect no output
aws cloudfront describe-function --name spa-rewrite --stage LIVE   # note the ETag

# 2. Update and publish.
aws cloudfront update-function \
  --name spa-rewrite \
  --if-match <ETag> \
  --function-config '{"Comment":"SPA routing: prerendered public routes, shell routes, 404","Runtime":"cloudfront-js-2.0"}' \
  --function-code fileb://infra/cloudfront/spa-rewrite-v2.js
aws cloudfront publish-function --name spa-rewrite --if-match <new-ETag>

# 3. If taking option (a) for the 404 half, add the custom error response to the
#    distribution config (get-distribution-config, edit, update-distribution).

# 4. Invalidate.
aws cloudfront create-invalidation --distribution-id EEOXECPHQ8SR0 --paths '/*'
```

**Verify after, not before:**

| Request | Expected |
| --- | --- |
| every path in `PRERENDERED` | 200 with its **own** `<title>`, not the homepage's |
| `/app/dashboard`, `/signin` | 200, shell, still renders client-side |
| `/nonexistent-xyz` | **404**, not 200 |
| `/home/index.html` | **301** to `https://www.vyomquant.in/` |
| `/download/index.html` | **301** to `https://www.vyomquant.in/download` |
| `/index.html` | 200 homepage — **not** a redirect, and not a loop |
| `/404.html` | 200, served directly, not redirected |
| `/assets/*`, `/robots.txt`, `/sitemap.xml`, `/release.json` | unchanged |
| `/api/health` | still reaches the ALB |

The `/index.html` row is the one that matters most: if it redirects, the homepage is in a
loop and the function must be rolled back immediately.
