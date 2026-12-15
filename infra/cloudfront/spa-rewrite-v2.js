// spa-rewrite v2 - CloudFront Function, viewer-request, distribution EEOXECPHQ8SR0.
//
// NOT PUBLISHED. Rollout, rationale and rollback: docs/cloudfront-spa-rewrite-proposal.md.
// spa-rewrite-v1.js holds the live code verbatim.
//
// 10,240-BYTE CAP, COMMENTS INCLUDED. Only invariants a future editor could break by accident
// are inline; everything else is in the proposal doc.
//
// FOUR RULES THAT MUST NOT BE BROKEN:
//  1. Branch order is NOT assets-first. The root and the canonical redirect match URIs
//     containing a dot, so they run before the asset passthrough.
//  2. Unknown paths are NOT rewritten. A viewer-request function cannot set a status, so
//     rewriting to /404.html serves it with a 200 - the soft 404 this replaces. Let S3 miss
//     and CustomErrorResponses answer. BOTH 403 AND 404 must map there: under Origin Access
//     Control S3 answers 403 for a missing key.
//  3. A route mapped here MUST already exist in the bucket, or it serves the 404 page.
//  4. PRERENDERED must stay in step with src/seo/canonical.js; the tests fail if it drifts.

// Static public routes, each with its own prerendered document.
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

// Reverse of PRERENDERED: document key -> the clean URL it backs. These keys answer 200 today
// because v1 only rewrites dotless URIs, so they are orphaned duplicates; one hop retires
// them. BOTH ROOT SPELLINGS ARE EXCLUDED: redirecting /index.html to / can bounce forever,
// since DefaultRootObject may rewrite / first. Branch 1 rewrites them. /404.html is the error
// target and has no clean URL.
var CANONICAL_URL_FOR_DOCUMENT = {
  '/home/index.html': '/',
  '/download/index.html': '/download',
  '/marketplace/index.html': '/marketplace',
  '/legal/terms/index.html': '/legal/terms',
  '/legal/privacy/index.html': '/legal/privacy',
  '/legal/risk/index.html': '/legal/risk',
  '/legal/refund/index.html': '/legal/refund'
};

// BLOG ROUTING IS COMPUTED, NOT ENUMERATED, AND THAT IS A HARD CONSTRAINT. One article costs
// ~230 bytes across the two maps above against 324 bytes of headroom, so an enumerated design
// admitted exactly ONE article. The rule costs a fixed amount for any number.
//
// SLUG_PATTERN is the whole security boundary here. Lowercase alphanumerics in
// hyphen-separated groups and nothing else, which rejects BY CONSTRUCTION: no dots so no
// traversal ('..'), no slashes so no nested paths ('a/b'), no '%' so no encoded traversal,
// and empty, edge-hyphen and uppercase slugs all fail. Mirrors the validator in
// src/lib/blog/schema.js; the tests assert the two agree.
var BLOG_ROOT = '/blog';
var BLOG_PREFIX = '/blog/';
var SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// BLOG DOCUMENT ROUTING IS OFF UNTIL THE DOCUMENTS EXIST. prerender.mjs iterates
// SITEMAP_PAGES and /blog is deliberately absent (no published articles), so
// dist/blog/index.html is never built. Routing to it would 404 a route that WORKS today, by
// the exact rule this header states: a mapped route must already exist in the bucket. While
// false, blog paths are shell routes -- what v1 does now. Flip it in the SAME change that
// adds blog paths to SITEMAP_PAGES and verifies the objects in S3. See the proposal doc.
var BLOG_PRERENDERED = false;

// The shell. UNCHANGED FROM v1, and that is the safety property: the prerendered homepage
// lives at /home/index.html instead of overwriting this, which is why the artifact could be
// deployed before this function and stay inert.
var SHELL_DOCUMENT = '/index.html';

// Client-rendered application routes. SEGMENT-BOUNDARY prefix match, never a bare startsWith:
// '/app' must match '/app/dashboard' but not a future '/application'. '/legal' is here as well
// as in PRERENDERED because App.jsx redirects it to /legal/terms client-side.
var SHELL_PREFIXES = [
  '/app', '/admin', '/signin', '/signup', '/reset-password', '/2fa', '/wizard', '/legal'
];

var CANONICAL_HOST = 'www.vyomquant.in';
var APEX_HOST = 'vyomquant.in';

// APEX REDIRECT IS OFF UNTIL DNS MOVES. The apex resolves to GoDaddy forwarding IPs that
// already 301 to www, so CloudFront never sees it and this branch is dead code. Enabling it
// while that forward is live is how a redirect loop gets built. Flip this in the SAME change
// that points the apex records at the distribution.
var REDIRECT_APEX = false;

function isShellRoute(uri) {
  for (var i = 0; i < SHELL_PREFIXES.length; i++) {
    var prefix = SHELL_PREFIXES[i];
    if (uri === prefix || uri.indexOf(prefix + '/') === 0) { return true; }
  }
  return false;
}

/** Whether a URI is anywhere under the blog, valid slug or not. */
function isBlogRoute(uri) {
  return uri === BLOG_ROOT || uri.indexOf(BLOG_PREFIX) === 0;
}

/** The S3 document for a clean blog URL, or null. Single source for the prefix rule. */
function blogDocumentFor(uri) {
  if (!BLOG_PRERENDERED) { return null; }
  if (uri === BLOG_ROOT) { return BLOG_ROOT + '/index.html'; }
  if (uri.indexOf(BLOG_PREFIX) !== 0) { return null; }
  var slug = uri.substring(BLOG_PREFIX.length);
  if (!SLUG_PATTERN.test(slug)) { return null; }
  return BLOG_PREFIX + slug + '/index.html';
}

/** The clean blog URL for a document key, or null. The inverse of blogDocumentFor. */
function blogCanonicalFor(uri) {
  if (!BLOG_PRERENDERED) { return null; }
  if (uri === BLOG_ROOT + '/index.html') { return BLOG_ROOT; }
  if (uri.indexOf(BLOG_PREFIX) !== 0) { return null; }
  var tail = uri.substring(BLOG_PREFIX.length);
  var cut = tail.indexOf('/index.html');
  if (cut < 1 || cut + 11 !== tail.length) { return null; }
  var slug = tail.substring(0, cut);
  if (!SLUG_PATTERN.test(slug)) { return null; }
  return BLOG_PREFIX + slug;
}

function redirectTo(path) {
  return {
    statusCode: 301,
    statusDescription: 'Moved Permanently',
    headers: {
      location: { value: 'https://' + CANONICAL_HOST + path },
      'cache-control': { value: 'max-age=3600' }
    }
  };
}

function handler(event) {
  var request = event.request;
  var uri = request.uri;

  // 1. The root, BEFORE the asset branch. /index.html contains a dot, so if
  //    DefaultRootObject already rewrote /, the asset branch would pass the homepage
  //    straight through unprerendered. Rewritten, never redirected - see the maps above.
  if (uri === '/' || uri === '/index.html') {
    request.uri = PRERENDERED['/'];
    return request;
  }

  // 2. A document asked for by its own S3 key redirects to the clean URL it backs. MUST
  //    precede the asset branch: every such key contains a dot. Absolute Location
  //    consolidates host and path in one hop; independent of REDIRECT_APEX. Cannot loop -
  //    the targets are rewritten by branches 1, 6 and 7, and a rewrite does not re-enter.
  if (Object.prototype.hasOwnProperty.call(CANONICAL_URL_FOR_DOCUMENT, uri)) {
    return redirectTo(CANONICAL_URL_FOR_DOCUMENT[uri]);
  }
  var blogClean = blogCanonicalFor(uri);
  if (blogClean !== null) {
    return redirectTo(blogClean);
  }

  // 3. Assets pass through untouched, so /assets/*, /robots.txt, /sitemap.xml, /rss.xml,
  //    /release.json and /404.html keep byte-for-byte v1 behaviour. /api/* and the
  //    WebSocket path never reach this behaviour - they have their own ALB behaviours.
  if (uri.indexOf('.') !== -1) {
    return request;
  }

  // 4. Normalise a trailing slash so '/download/' and '/download' resolve to one document,
  //    matching normalisePath() in src/seo/canonical.js. The edge and the app must agree or
  //    they produce two URLs for one page.
  if (uri.length > 1 && uri.charAt(uri.length - 1) === '/') {
    uri = uri.substring(0, uri.length - 1);
  }

  // 5. Apex -> www once DNS points here. Disabled by default; see REDIRECT_APEX. After
  //    normalisation so the target is already canonical.
  if (REDIRECT_APEX) {
    var hostHeader = request.headers && request.headers.host;
    if ((hostHeader ? hostHeader.value : '') === APEX_HOST) {
      return redirectTo(uri);
    }
  }

  // 6. Static prerendered documents.
  if (Object.prototype.hasOwnProperty.call(PRERENDERED, uri)) {
    request.uri = PRERENDERED[uri];
    return request;
  }

  // 7. Blog, by rule. After the static map so an exact mapping always wins, and before the
  //    shell so an article is never served the SPA shell with homepage metadata.
  var blogDocument = blogDocumentFor(uri);
  if (blogDocument !== null) {
    request.uri = blogDocument;
    return request;
  }

  // 8. Application routes render from the CLEAN shell, not the prerendered homepage - v1
  //    sent these to /index.html, which is where the prerendered homepage now lands, so
  //    leaving it would paint homepage markup over /app/dashboard for a frame.
  //
  //    Blog routes join them while BLOG_PRERENDERED is false, so /blog renders client-side
  //    as it does under v1 rather than 404ing on a document the build does not produce.
  if (isShellRoute(uri) || (!BLOG_PRERENDERED && isBlogRoute(uri))) {
    request.uri = SHELL_DOCUMENT;
    return request;
  }

  // 9. Genuinely unknown. Pass through UNCHANGED so the origin misses and
  //    CustomErrorResponses produce a real 404. A rewrite here reproduces the soft 404.
  return request;
}
