// spa-404-status - CloudFront Function, VIEWER-RESPONSE, distribution EEOXECPHQ8SR0.
//
// Turns the interim soft 404 into a real one. spa-rewrite (viewer-request) rewrites unknown
// navigation to /404.html and marks the request; this reads that mark and sets the status.
// Full comparison and the rejected options: docs/cloudfront-404-architecture.md.
//
// WHY THIS CAN WORK AT ALL. A viewer-response function does NOT execute when the origin
// returns 400 or higher. Leaving unknown paths to miss gives S3 a 403, so no viewer-response
// would ever run. The rewrite to a document that EXISTS makes the origin return 200, which is
// the precondition for this function - the interim soft 404 is its prerequisite, not a
// detour around it.
//
// IT FAILS SAFE, AND THAT IS THE WHOLE DEPLOYMENT ARGUMENT. If the mark does not reach this
// event, every branch below is skipped and the response is returned untouched: HTTP 200 with
// the branded page, exactly what production serves today. The worst outcome of publishing
// this is no change, never a regression. That is what makes it safe to prove in production
// rather than on a scratch distribution.
//
// DIAGNOSTIC HEADERS ARE DELIBERATE. Whether a request header set in viewer-request reaches
// viewer-response is not documented clearly enough to bet a release on, and `test-function`
// cannot answer it because it only replays an event the caller invents. So this reports what
// it actually saw. They are cheap, they are not secret, and they are how the first production
// request after publication tells us whether the mechanism works. Remove them once the
// behaviour is confirmed and recorded in the architecture doc.

var MARK_HEADER = 'x-vq-notfound';
var NOT_FOUND_DOCUMENT = '/404.html';

function handler(event) {
    var request = event.request;
    var response = event.response;
    var headers = (request && request.headers) || {};

    // What this event actually exposes. Read before deciding anything, so a failed
    // deployment is diagnosable from one curl instead of guesswork.
    var sawUri = (request && request.uri) || '(none)';
    var sawMark = headers[MARK_HEADER] ? headers[MARK_HEADER].value : '(absent)';

    response.headers['x-vq-saw-uri'] = { value: sawUri };
    response.headers['x-vq-saw-mark'] = { value: sawMark };
    response.headers['x-vq-origin-status'] = { value: String(response.statusCode) };

    // Only ever promote a 200 to a 404. If the origin already failed, or the response is a
    // redirect, leave it alone - rewriting a 301 or a 503 into a 404 would hide a real fault.
    if (response.statusCode !== 200) {
        return response;
    }

    // The mark is the only discriminator. `request.uri` here reads /404.html for BOTH a
    // rewritten unknown route and a direct request for the error page, so keying on the URI
    // would make /404.html itself return 404 - which the brief requires it not to.
    if (sawMark === '1') {
        response.statusCode = 404;
        response.statusDescription = 'Not Found';
        // Keep the branded body. Only the status line changes.
        response.headers['x-vq-softnotfound'] = { value: 'promoted' };
    }

    return response;
}
