// spa-rewrite v2 — CloudFront Function, viewer-request, distribution EEOXECPHQ8SR0.
//
// NOT PUBLISHED. This file is the reviewed artifact; publishing it is an infrastructure
// change that needs approval. infra/cloudfront/spa-rewrite-v1.js holds the live code
// verbatim for rollback, and docs/cloudfront-spa-rewrite-proposal.md holds the runbook.
//
// WHAT v1 DOES, AND WHY IT IS BEING REPLACED
// -----------------------------------------
// v1 is seven lines: anything without a dot in its URI is rewritten to /index.html. That
// single rule produces three separate defects at once:
//   * every unknown path answers 200 with the SPA shell (a soft 404 to Google);
//   * prerendered per-route HTML can never be reached, because the URI is rewritten before
//     the S3 origin is consulted and CloudFront does not resolve directory indexes for
//     subpaths anyway;
//   * the apex cannot be redirected to www, because the function never reads Host.
//
// THE ORDER OF THE BRANCHES BELOW IS LOAD-BEARING
// ----------------------------------------------
// Assets first, so /assets/*, /robots.txt, /sitemap.xml and /release.json keep byte-for-byte
// v1 behaviour. Then prerendered documents. Then real application routes, which keep
// rendering from the shell exactly as today. Only then is a path treated as unknown.
//
// UNKNOWN PATHS ARE NOT REWRITTEN AT ALL, and that is deliberate: a viewer-request function
// CANNOT set a response status. Rewriting an unknown path to /404.html would serve the 404
// document with a 200 status, which is the soft-404 defect wearing a nicer page. Leaving the
// URI alone makes S3 fail to find the object, and the distribution's CustomErrorResponses
// turn that into a real 404. BOTH 403 AND 404 must be mapped there: with Origin Access
// Control and a GetObject-only bucket policy, S3 answers 403 AccessDenied for a missing key,
// not 404. See the proposal document.
//
// KEEP PRERENDERED IN STEP WITH algo22-terminal/src/seo/canonical.js. PUBLIC_PAGES there is
// the source of truth for which paths are public; this is the edge's copy of it, and
// algo22-terminal/tests/unit/spaRewriteFunction.test.js fails if the two disagree.

// Public routes that have their own prerendered document in S3.
//
// A ROUTE LISTED HERE MUST ALREADY EXIST IN THE BUCKET BEFORE THIS FUNCTION IS PUBLISHED.
// If it does not, the rewrite points at a missing key and that route serves the 404 page --
// a loud, immediate, total failure for one of the seven pages this whole exercise is meant
// to help. The runbook therefore deploys the prerendered objects FIRST, verifies them in S3,
// and only then publishes this function; in that order the window does not exist, because
// v1 never routes to these keys.
var PRERENDERED = {
  '/': '/index.html',
  '/download': '/download/index.html',
  '/marketplace': '/marketplace/index.html',
  '/legal/terms': '/legal/terms/index.html',
  '/legal/privacy': '/legal/privacy/index.html',
  '/legal/risk': '/legal/risk/index.html',
  '/legal/refund': '/legal/refund/index.html'
};

// The UNPRERENDERED shell, for application routes.
//
// THIS FILE IS WHY THE ROOT CAN BE PRERENDERED AT ALL. The prerendered homepage lands in
// `dist/index.html`, because that is the only key CloudFront's DefaultRootObject will serve
// for `/`. But v1 sent every application route to `/index.html` as well -- so prerendering
// the homepage into it would make `/app/dashboard` paint homepage markup for one frame
// before React replaced it. The build therefore copies the clean shell to `shell.html`
// BEFORE the prerender overwrites `index.html`, and application routes are sent here instead.
//
// `/` AND `/index.html` ARE BOTH LISTED ABOVE ON PURPOSE. CloudFront applies
// BOTH SPELLINGS OF THE ROOT LAND ON THE PRERENDERED HOMEPAGE, and neither depends on when
// CloudFront applies DefaultRootObject relative to this function. A viewer request for `/`
// hits the PRERENDERED map and is rewritten to `/index.html`. A viewer request that has
// already been turned into `/index.html` hits the asset branch in step 1 and passes through
// to the same object. There is deliberately no `/index.html` key in the map: the asset
// branch returns before step 4, so it would be unreachable, and an unreachable entry in the
// table the drift test compares against the sitemap is worse than no entry.
var SHELL_DOCUMENT = '/shell.html';
// Real application routes that are NOT prerendered and must keep rendering from the shell.
//
// Prefix match on a SEGMENT boundary, never a bare startsWith: '/app' must match
// '/app/dashboard' but must not match a future '/application' page. Getting that wrong
// sends a public page to the shell instead of its prerendered document, or worse, 404s it.
//
// '/legal' is here as well as in PRERENDERED because App.jsx redirects it to /legal/terms
// client-side; it has no document of its own, so it needs the shell to perform that redirect.
var SHELL_PREFIXES = [
  '/app',
  '/admin',
  '/signin',
  '/signup',
  '/reset-password',
  '/2fa',
  '/wizard',
  '/legal'
];

// Hostnames this distribution answers on. Only used by the redirect branch below.
var CANONICAL_HOST = 'www.vyomquant.in';
var APEX_HOST = 'vyomquant.in';

// APEX REDIRECT IS OFF UNTIL DNS MOVES.
//
// The apex currently resolves to GoDaddy forwarding IPs, which already 301 to
// https://www.vyomquant.in, so CloudFront never sees a request for it and this branch would
// be dead code. Turning it on while GoDaddy's forward is also live is how a redirect loop
// gets built. Flip this to true in the SAME change that points the apex A/AAAA records at
// the distribution, not before.
var REDIRECT_APEX = false;

function isShellRoute(uri) {
  for (var i = 0; i < SHELL_PREFIXES.length; i++) {
    var prefix = SHELL_PREFIXES[i];
    if (uri === prefix || uri.indexOf(prefix + '/') === 0) {
      return true;
    }
  }
  return false;
}

function handler(event) {
  var request = event.request;
  var uri = request.uri;

  // 1. Assets pass through untouched. First, so nothing below can affect them.
  if (uri.indexOf('.') !== -1) {
    return request;
  }

  // 2. Normalise a trailing slash, so '/download/' and '/download' resolve to one document.
  //    Matches normalisePath() in src/seo/canonical.js, which collapses the same pair into
  //    one canonical URL -- the edge and the app must agree or they produce two URLs for
  //    one page.
  if (uri.length > 1 && uri.charAt(uri.length - 1) === '/') {
    uri = uri.substring(0, uri.length - 1);
  }

  // 3. Apex -> www, once DNS points the apex here. Disabled by default; see REDIRECT_APEX.
  //    Placed after normalisation so the redirect target is already canonical, and before
  //    any rewrite so the browser is redirected rather than silently served the www content
  //    under the apex hostname.
  if (REDIRECT_APEX) {
    var hostHeader = request.headers && request.headers.host;
    var host = hostHeader ? hostHeader.value : '';
    if (host === APEX_HOST) {
      return {
        statusCode: 301,
        statusDescription: 'Moved Permanently',
        headers: {
          location: { value: 'https://' + CANONICAL_HOST + uri },
          'cache-control': { value: 'max-age=3600' }
        }
      };
    }
  }

  // 4. Prerendered public documents.
  if (Object.prototype.hasOwnProperty.call(PRERENDERED, uri)) {
    request.uri = PRERENDERED[uri];
    return request;
  }

  // 5. Real application routes render from the CLEAN shell, NOT from the prerendered
  //    homepage. v1 sent these to /index.html, which is exactly where the prerendered
  //    homepage now lands -- so leaving this as /index.html would make /app/dashboard paint
  //    homepage markup for a frame before React replaced it. See SHELL_DOCUMENT above.
  if (isShellRoute(uri)) {
    request.uri = SHELL_DOCUMENT;
    return request;
  }

  // 6. Genuinely unknown. Pass the URI through UNCHANGED so the origin fails to find it and
  //    the distribution's CustomErrorResponses produce a real 404. Do not rewrite here --
  //    see the header comment on why a rewrite would only reproduce the soft 404.
  return request;
}
