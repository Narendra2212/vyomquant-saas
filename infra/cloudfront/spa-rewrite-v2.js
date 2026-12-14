// spa-rewrite v2 — CloudFront Function, viewer-request, distribution EEOXECPHQ8SR0.
//
// NOT PUBLISHED. This file is the reviewed artifact; publishing it is an infrastructure
// change that needs approval. infra/cloudfront/spa-rewrite-v1.js holds the live code
// verbatim for rollback, and docs/cloudfront-spa-rewrite-proposal.md holds the runbook.
//
// WHAT v1 DOES, AND WHY IT IS BEING REPLACED
// -----------------------------------------
// v1 rewrites anything without a dot in its URI to /index.html. That one rule means every
// unknown path answers 200 with the SPA shell (a soft 404), prerendered per-route HTML can
// never be reached, and the apex cannot be redirected because Host is never read.
//
// THE ORDER OF THE BRANCHES BELOW IS LOAD-BEARING, and it is NOT assets-first: the root and
// the canonical redirect must run before the asset branch because both match URIs that
// contain a dot. Assets then pass through, so /assets/*, /robots.txt, /sitemap.xml and
// /release.json keep byte-for-byte v1 behaviour. Then prerendered documents, then real
// application routes, which keep rendering from the shell. Only then is a path unknown.
//
// UNKNOWN PATHS ARE NOT REWRITTEN AT ALL, deliberately: a viewer-request function cannot set
// a response status, so rewriting to /404.html would serve the 404 document with a 200 --
// the soft-404 defect wearing a nicer page. Leaving the URI alone makes S3 fail to find the
// object and CustomErrorResponses turn that into a real 404. BOTH 403 AND 404 must be mapped
// there: with Origin Access Control and a GetObject-only bucket policy, S3 answers 403
// AccessDenied for a missing key. See the proposal document.
//
// KEEP PRERENDERED IN STEP WITH algo22-terminal/src/seo/canonical.js. PUBLIC_PAGES there is
// the source of truth for which paths are public; this is the edge's copy of it, and
// algo22-terminal/tests/unit/spaRewriteFunction.test.js fails if the two disagree.

// Public routes that have their own prerendered document in S3.
//
// A ROUTE LISTED HERE MUST ALREADY EXIST IN THE BUCKET BEFORE THIS FUNCTION IS PUBLISHED,
// or the rewrite points at a missing key and that page serves the 404 document. The runbook
// therefore deploys the objects first, verifies them in S3, and publishes this afterwards;
// in that order no window exists, because v1 never routes to these keys.
var PRERENDERED = {
  '/': '/home/index.html',
  '/index.html': '/home/index.html',
  '/download': '/download/index.html',
  '/marketplace': '/marketplace/index.html',
  '/legal/terms': '/legal/terms/index.html',
  '/legal/privacy': '/legal/privacy/index.html',
  '/legal/risk': '/legal/risk/index.html',
  '/legal/refund': '/legal/refund/index.html'
};

// Reverse of PRERENDERED: an S3 document key -> the one clean URL that should serve it.
// These keys answer 200 today, because v1 only rewrites dotless URIs, so they are orphaned
// duplicates of the seven pages this exercise exists to get indexed. One hop retires them.
//
// BOTH ROOT SPELLINGS ARE EXCLUDED ON PURPOSE: redirecting `/index.html` to `/` can bounce
// forever, since DefaultRootObject may rewrite `/` to `/index.html` before this function
// runs. Branch 1 rewrites them instead. `/404.html` is excluded as the error target with no
// clean URL. See docs/cloudfront-spa-rewrite-proposal.md.
var CANONICAL_URL_FOR_DOCUMENT = {
  '/home/index.html': '/',
  '/download/index.html': '/download',
  '/marketplace/index.html': '/marketplace',
  '/legal/terms/index.html': '/legal/terms',
  '/legal/privacy/index.html': '/legal/privacy',
  '/legal/risk/index.html': '/legal/risk',
  '/legal/refund/index.html': '/legal/refund'
};

// The UNPRERENDERED shell, for application routes.
//
// THIS IS `/index.html`, UNCHANGED FROM v1, AND THAT IS THE SAFETY PROPERTY.
//
// The prerendered homepage lives at `/home/index.html` rather than overwriting the shell, so
// under v1 every extensionless path still resolves to this untouched shell and nothing routes
// to the new documents. That is what let the artifact ship before this function: deployed and
// verified in S3 first, switched on afterwards. An earlier revision inverted it (homepage into
// `/index.html`, app routes to a separate `/shell.html`) and changed production on upload.
//
// BOTH SPELLINGS OF THE ROOT map to the prerendered homepage, handled BEFORE the asset branch:
// if DefaultRootObject runs first the function sees `/index.html`, which contains a dot and
// would pass through to the unprerendered shell. Handling both first makes the order
// irrelevant. See scripts/prerender.mjs::outputPathFor and the proposal document.
var SHELL_DOCUMENT = '/index.html';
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

  // 1. The root, BEFORE the asset branch. `/index.html` contains a dot, so if
  //    DefaultRootObject has already rewritten `/` by the time this runs, the asset branch
  //    below would pass it straight through to the shell and the homepage would never serve
  //    its prerendered document. See SHELL_DOCUMENT above.
  if (uri === '/' || uri === '/index.html') {
    request.uri = PRERENDERED['/'];
    return request;
  }

  // 2. A prerendered document asked for by its own S3 key redirects to the clean URL it
  //    backs. MUST precede the asset branch: every such key contains a dot and would
  //    otherwise pass through and serve the duplicate. Absolute Location consolidates host
  //    and path in ONE hop; independent of REDIRECT_APEX. Cannot loop -- the targets are
  //    rewritten by branches 1 and 6, and a rewrite does not re-enter this function.
  if (Object.prototype.hasOwnProperty.call(CANONICAL_URL_FOR_DOCUMENT, uri)) {
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: {
        location: { value: 'https://' + CANONICAL_HOST + CANONICAL_URL_FOR_DOCUMENT[uri] },
        'cache-control': { value: 'max-age=3600' }
      }
    };
  }

  // 3. Assets pass through untouched, so /assets/*, /robots.txt, /sitemap.xml and
  //    /release.json keep byte-for-byte v1 behaviour.
  if (uri.indexOf('.') !== -1) {
    return request;
  }

  // 3. Normalise a trailing slash, so '/download/' and '/download' resolve to one document.
  //    Matches normalisePath() in src/seo/canonical.js, which collapses the same pair into
  //    one canonical URL -- the edge and the app must agree or they produce two URLs for
  //    one page.
  if (uri.length > 1 && uri.charAt(uri.length - 1) === '/') {
    uri = uri.substring(0, uri.length - 1);
  }

  // 4. Apex -> www, once DNS points the apex here. Disabled by default; see REDIRECT_APEX.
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

  // 5. Prerendered public documents.
  if (Object.prototype.hasOwnProperty.call(PRERENDERED, uri)) {
    request.uri = PRERENDERED[uri];
    return request;
  }

  // 6. Real application routes render from the CLEAN shell, NOT from the prerendered
  //    homepage. v1 sent these to /index.html, which is exactly where the prerendered
  //    homepage now lands -- so leaving this as /index.html would make /app/dashboard paint
  //    homepage markup for a frame before React replaced it. See SHELL_DOCUMENT above.
  if (isShellRoute(uri)) {
    request.uri = SHELL_DOCUMENT;
    return request;
  }

  // 7. Genuinely unknown. Pass the URI through UNCHANGED so the origin fails to find it and
  //    the distribution's CustomErrorResponses produce a real 404. Do not rewrite here --
  //    see the header comment on why a rewrite would only reproduce the soft 404.
  return request;
}
