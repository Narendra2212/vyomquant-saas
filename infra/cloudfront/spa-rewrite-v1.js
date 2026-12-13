// spa-rewrite v1 — THE CURRENTLY PUBLISHED FUNCTION. Rollback artifact; do not edit.
//
// Retrieved verbatim from the live distribution on 2026-12-13:
//
//     aws cloudfront get-function --name spa-rewrite --stage LIVE spa-rewrite-v1.js
//
// Function ARN : arn:aws:cloudfront::273709947018:function/spa-rewrite
// Runtime      : cloudfront-js-2.0
// Comment      : "Rewrite SPA client-side routes to index.html"
// Created      : 2026-08-15T10:03:45.103000+00:00
// Last modified: 2026-08-15T10:03:45.138000+00:00  (never changed since creation)
// Association  : distribution EEOXECPHQ8SR0, DefaultCacheBehavior, viewer-request
//
// This file exists so a rollback is a file, not a reconstruction from memory. To restore:
//
//     aws cloudfront describe-function --name spa-rewrite --stage DEVELOPMENT   # get ETag
//     aws cloudfront update-function --name spa-rewrite --if-match <ETag> \
//       --function-config '{"Comment":"Rewrite SPA client-side routes to index.html","Runtime":"cloudfront-js-2.0"}' \
//       --function-code fileb://infra/cloudfront/spa-rewrite-v1.js
//     aws cloudfront publish-function --name spa-rewrite --if-match <new ETag>
//     aws cloudfront create-invalidation --distribution-id EEOXECPHQ8SR0 --paths '/*'
//
// If CustomErrorResponses were added alongside v2, remove them in the same rollback: with v1
// restored, no extensionless path reaches the origin as a miss, so they are inert -- but
// leaving them configured means the next person reads a distribution that claims a 404
// behaviour it does not exercise.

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
