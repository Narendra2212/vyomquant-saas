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

```js
// spa-rewrite v2
//
// Three jobs, in this order: canonicalise the host, serve prerendered HTML for the known
// public routes, and send genuinely unknown paths to a real 404. Everything else keeps the
// v1 behaviour of rewriting to /index.html so client-side routing is untouched.
//
// KEEP THIS LIST IN STEP WITH algo22-terminal/src/seo/canonical.js. PUBLIC_PAGES there is
// the source of truth for which paths are public; this is the edge's copy of it.
var PRERENDERED = {
  '/': '/index.html',
  '/download': '/download/index.html',
  '/marketplace': '/marketplace/index.html',
  '/legal/terms': '/legal/terms/index.html',
  '/legal/privacy': '/legal/privacy/index.html',
  '/legal/risk': '/legal/risk/index.html',
  '/legal/refund': '/legal/refund/index.html'
};

// Paths that are real application routes but are NOT prerendered: they render
// client-side from the shell exactly as they do today. Prefix match on a segment
// boundary. /app and /admin are authenticated; /api, /ws, /health, /metrics and
// /openapi.json never reach this behaviour at all (they have their own ALB behaviours).
var SHELL_PREFIXES = [
  '/app', '/admin', '/signin', '/signup', '/reset-password', '/2fa', '/wizard', '/legal'
];

function isShellRoute(uri) {
  for (var i = 0; i < SHELL_PREFIXES.length; i++) {
    var p = SHELL_PREFIXES[i];
    if (uri === p || uri.indexOf(p + '/') === 0) { return true; }
  }
  return false;
}

function handler(event) {
  var request = event.request;
  var uri = request.uri;

  // 1. Anything with a file extension is an asset. Unchanged from v1, and first so that
  //    /assets/*, /robots.txt, /sitemap.xml and /release.json keep their exact behaviour.
  if (uri.indexOf('.') !== -1) {
    return request;
  }

  // 2. Normalise a trailing slash so '/download/' and '/download' resolve identically,
  //    matching normalisePath() in src/seo/canonical.js.
  if (uri.length > 1 && uri.charAt(uri.length - 1) === '/') {
    uri = uri.substring(0, uri.length - 1);
  }

  // 3. Prerendered public routes get their own document.
  if (PRERENDERED[uri]) {
    request.uri = PRERENDERED[uri];
    return request;
  }

  // 4. Real application routes keep rendering from the shell.
  if (isShellRoute(uri)) {
    request.uri = '/index.html';
    return request;
  }

  // 5. Anything else is genuinely unknown. Serve the shell from a path that the
  //    distribution maps to a 404 response, so the status code is honest. See
  //    "The 404 half" below -- this line alone is not sufficient.
  request.uri = '/404.html';
  return request;
}
```

### The 404 half needs more than the function

A viewer-request function can rewrite a URI but **cannot set a response status**. Returning
a real 404 therefore needs one of:

- **(a) A `CustomErrorResponse`** mapping S3's 404 to `/404.html` with
  `ResponseCode: 404`. The function would then simply *not* rewrite unknown paths (delete
  step 5 and let them 404 at the origin), and CloudFront would serve `/404.html` with a 404
  status. **This is the recommended option**: one distribution setting, no second function,
  and `404.html` can be a prerendered copy of the app's existing `NotFound` component.
- **(b) A viewer-**response** function** that rewrites the status for responses whose
  request URI was flagged. More moving parts, and it needs a second function association.

Option (a) also means the function keeps working unchanged if the prerender list grows.

### Host canonicalisation, if the apex is ever pointed at CloudFront

Add, before step 1:

```js
  var host = request.headers.host && request.headers.host.value;
  if (host === 'vyomquant.in') {
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: { location: { value: 'https://www.vyomquant.in' + request.uri } }
    };
  }
```

**Do not add this while the apex still resolves to GoDaddy forwarding.** Today the apex
never reaches CloudFront, so the branch would be dead code; once DNS moves, GoDaddy's own
301 goes away and this takes over. Adding both at once risks a redirect loop.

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
# 1. Snapshot the live function first.
aws cloudfront get-function --name spa-rewrite --stage LIVE spa-rewrite-v1.js
aws cloudfront describe-function --name spa-rewrite --stage LIVE   # note the ETag

# 2. Update and publish.
aws cloudfront update-function \
  --name spa-rewrite \
  --if-match <ETag> \
  --function-config '{"Comment":"SPA routing: prerendered public routes, shell routes, 404","Runtime":"cloudfront-js-2.0"}' \
  --function-code fileb://spa-rewrite-v2.js
aws cloudfront publish-function --name spa-rewrite --if-match <new-ETag>

# 3. If taking option (a) for the 404 half, add the custom error response to the
#    distribution config (get-distribution-config, edit, update-distribution).

# 4. Invalidate.
aws cloudfront create-invalidation --distribution-id EEOXECPHQ8SR0 --paths '/*'
```

**Verify after, not before:** every path in `PRERENDERED` returns 200 with its own
`<title>`; `/app/dashboard` and `/signin` still return 200 and still render client-side;
`/nonexistent-xyz` returns **404**; `/assets/*`, `/robots.txt` and `/sitemap.xml` are
unchanged; and `/api/health` still reaches the ALB.
