# ==============================================================================
# terraform/cloudfront.tf - CloudFront CDN & S3 Static Frontend Infrastructure
# ==============================================================================
#
# ##############################################################################
# NOTHING IN THIS DIRECTORY IS APPLIED, AND THIS FILE USED TO BE A TRAP
# ##############################################################################
#
# MEASURED, not assumed: the backend configured in providers.tf
# (s3://vyomquant-terraform-state, key prod/terraform.tfstate) HAS NO STATE OBJECT --
# a HeadObject on that key returns 404, while the bucket itself and the DynamoDB lock
# table both exist. So `terraform apply` has never run against this configuration and
# NOTHING in production is terraform-managed. Production was built by hand and by
# scripts/deploy_worker_services.py; see that script's module docstring, which already
# records the same conclusion from the other direction ("route A is terraform, which
# cannot be applied... (B) is this script").
#
# The resource names here confirm it independently: this file declares the bucket
# `vyomquant-frontend-static-${var.environment}` while the live bucket is
# `vyomquant-frontend`, and alb.tf declares `vyomquant-alb-${var.environment}` while the
# live load balancer is `vyomquant-alb`. These describe a DIFFERENT stack.
#
# WHY THAT MADE THIS FILE DANGEROUS. The live distribution (EEOXECPHQ8SR0) serves the
# frontend from S3 *and* routes five path patterns to the API's load balancer. Until this
# change, this file declared ONLY the S3 origin and ONE default_cache_behavior: no ALB
# origin, no ordered_cache_behavior, no aliases, and the CloudFront default certificate.
#
# An `apply` on empty state would merely have built a parallel stack and collided on
# existing names -- wasteful, not fatal. But the realistic way somebody adopts live
# infrastructure is `terraform import` followed by `apply`, and THAT would have
# reconciled the live distribution down to this file: deleting the ALB origin, all five
# API behaviours, all three aliases and the ACM certificate. The entire API and
# websocket surface would have stopped being reachable through the CDN, and the custom
# domain would have reverted to the CloudFront default name.
#
# So the ALB origin, the five behaviours, the aliases and the certificate are now
# DECLARED below, read from the live distribution rather than guessed. Importing is
# therefore safe with respect to routing. Applying on empty state is still not a way to
# adopt production, and the name divergences above are deliberately left alone: changing
# them would make an unapplied config look adoptable when it is not.
#
# tests/test_inf_cloudfront_declares_the_api_routing.py pins the five path patterns, so
# they cannot quietly disappear from this file again.
# ##############################################################################

locals {
  # The API's origin id, as it exists in the live distribution. Kept as a local so the
  # origin and every behaviour that targets it cannot drift apart.
  alb_origin_id = "ALB-vyomquant-backend"

  # THE PATHS THAT MUST NOT BE SERVED FROM S3, and the whole point of the note above.
  #
  # ORDER IS PRECEDENCE. CloudFront evaluates ordered_cache_behavior top to bottom and
  # takes the first match, so this list is the live distribution's order. `/openapi.json`
  # is last and exact; it is listed even though the API answers it with a 404 by design
  # (production serves no schema), because the 404 must come from the API rather than
  # from the SPA's index.html fallback -- a 200 with an HTML body is a worse answer to a
  # schema request than an honest 404.
  #
  # `/health*` and `/metrics*` are globs, not exact: ALB listener rules in alb.tf gate
  # /metrics on a bearer token and leave /health open, and both have suffixed forms
  # (/health/live, /health/ready).
  cdn_api_path_patterns = [
    "/ws/*",
    "/api/*",
    "/health*",
    "/metrics*",
    "/openapi.json",
  ]
}

# ------------------------------------------------------------------------------
# 1. Private S3 Bucket for Frontend Static Assets
# ------------------------------------------------------------------------------
resource "aws_s3_bucket" "frontend_static" {
  bucket        = "vyomquant-frontend-static-${var.environment}"
  force_destroy = var.environment != "prod"

  tags = {
    Name        = "vyomquant-frontend-static-${var.environment}"
    Environment = var.environment
    ManagedBy   = "Terraform"
  }
}

resource "aws_s3_bucket_public_access_block" "frontend_static" {
  bucket = aws_s3_bucket.frontend_static.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "frontend_static" {
  bucket = aws_s3_bucket.frontend_static.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "frontend_static" {
  bucket = aws_s3_bucket.frontend_static.id

  versioning_configuration {
    status = "Enabled"
  }
}

# ------------------------------------------------------------------------------
# 2. CloudFront Origin Access Control (OAC)
# ------------------------------------------------------------------------------
resource "aws_cloudfront_origin_access_control" "frontend" {
  name                              = "vyomquant-frontend-oac-${var.environment}"
  description                       = "OAC for VyomQuant Static Frontend S3 Bucket"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# S3 Bucket Policy granting read permissions to CloudFront OAC
resource "aws_s3_bucket_policy" "frontend_static" {
  bucket = aws_s3_bucket.frontend_static.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "AllowCloudFrontServicePrincipalReadOnly"
        Effect = "Allow"
        Principal = {
          Service = "cloudfront.amazonaws.com"
        }
        Action   = "s3:GetObject"
        Resource = "${aws_s3_bucket.frontend_static.arn}/*"
        Condition = {
          StringEquals = {
            "AWS:SourceArn" = aws_cloudfront_distribution.frontend.arn
          }
        }
      }
    ]
  })
}

# ------------------------------------------------------------------------------
# 3. Security Headers & CORS Policy for CDN Responses
# ------------------------------------------------------------------------------
resource "aws_cloudfront_response_headers_policy" "security_headers" {
  name = "vyomquant-frontend-security-headers-${var.environment}"

  # â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  # CSP-RO-01 â€” Content-Security-Policy-Report-Only, AND WHY IT IS A CUSTOM HEADER
  #
  # CloudFront's `security_headers_config.content_security_policy` block emits the
  # ENFORCING `Content-Security-Policy` header and has no report-only form, so a
  # report-only policy has to go through `custom_headers_config`. That is not a
  # workaround: CloudFront will carry any header name here verbatim, and
  # `Content-Security-Policy-Report-Only` is an ordinary response header.
  #
  # THE ENFORCED POLICY IS NOT TOUCHED BY THIS. The frontend enforces a CSP from a
  # <meta> tag in `algo22-terminal/index.html`, and this file does NOT declare
  # `content_security_policy` under `security_headers_config` â€” deliberately.
  # Two enforced policies INTERSECT rather than merge, so adding an enforcing
  # header here would silently tighten the meta policy to whichever of the two is
  # narrower per directive, which is how a CDN change breaks an application. A
  # report-only header is additive and blocks nothing, so the two coexist: the
  # meta tag keeps enforcing exactly what it enforces today, and this header
  # reports what the same policy plus the header-only directives WOULD do.
  #
  # WINDOW 1 IS THE ENFORCED POLICY VERBATIM, PLUS WHAT A META TAG CANNOT EXPRESS.
  # Every origin below is copied from the live enforced policy without subtraction
  # â€” including the analytics origins, `*.supabase.co` and `*.vyomquant.com`. The
  # point of the first observation window is to validate header delivery, the
  # report collector, and `frame-ancestors`, so any difference between the two
  # streams is attributable to the MECHANISM and not to an origin change. Removal
  # candidates are evidence-backed and scheduled for window 2 in
  # `docs/security/CSP_REPORT_ONLY.md`; none of them is applied here, because
  # tightening and instrumenting at the same time makes the resulting report
  # stream uninterpretable.
  #
  # THE THREE DIRECTIVES THAT ONLY EXIST BECAUSE THIS IS A HEADER:
  #   * `frame-ancestors 'none'` â€” the actual clickjacking control, and the one the
  #     HTML spec has browsers IGNORE on a meta tag. This is the single largest
  #     security gain available here and the reason INF-02 asked for a header.
  #   * `upgrade-insecure-requests` â€” also header-only in practice for this estate.
  #   * `report-to csp-endpoint` â€” meta policies cannot report at all, which is why
  #     the enforced policy has never produced a single violation report.
  #
  # `tests/unit/guards/csp-report-only.test.js` asserts this header's origin set is
  # a SUPERSET of the enforced meta policy's, so window 1 cannot become stricter
  # than production by accident.
  #
  # NOT DEPLOYED BY THIS FILE. `terraform/DO-NOT-APPLY.md` records that this
  # configuration does not describe the running estate â€” a plan is 101 to add, 1 to
  # destroy, including a second CloudFront distribution and the live ALB's security
  # group. This block is the reviewed, declarative source of the header; attaching
  # it to the live distribution is a separate, separately-authorised operator step
  # documented in `docs/security/CSP_REPORT_ONLY.md`.
  # â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  custom_headers_config {
    items {
      header   = "Content-Security-Policy-Report-Only"
      override = true
      value = join("; ", [
        "default-src 'self'",
        "script-src 'self' https://js.sentry-cdn.com https://www.googletagmanager.com https://www.clarity.ms https://checkout.razorpay.com",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' data: https://fonts.gstatic.com",
        "img-src 'self' data: blob: https://www.googletagmanager.com https://*.google-analytics.com https://*.clarity.ms",
        "connect-src 'self' https://*.vyomquant.com wss://*.vyomquant.com https://vyomquant.in https://*.vyomquant.in wss://vyomquant.in wss://*.vyomquant.in https://*.supabase.co wss://*.supabase.co https://*.sentry.io https://*.clarity.ms https://www.googletagmanager.com https://*.google-analytics.com https://api.razorpay.com https://lumberjack.razorpay.com",
        "frame-src https://checkout.razorpay.com https://api.razorpay.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "upgrade-insecure-requests",
        "report-to csp-endpoint",
      ])
    }

    # The Reporting API destination `report-to` above names. SAME ORIGIN, through
    # the `/api/*` cache behaviour this distribution already has, so no CORS
    # preflight is needed from inside the very policy being measured and no new
    # DNS or distribution is involved. The collector is
    # `backend_app/routers/security.py::collect_csp_report`, which accepts both the
    # Reporting API envelope shape and the legacy `report-uri` shape because
    # browser support is split.
    #
    # `report-to` is paired with `Reporting-Endpoints` (the current spelling) and
    # NOT with a `Report-To` JSON header (the obsolete one). Safari supports
    # neither and reports to `report-uri`; that is a known, documented gap in
    # window 1 rather than a reason to add a deprecated header.
    items {
      header   = "Reporting-Endpoints"
      override = true
      value    = "csp-endpoint=\"https://app.vyomquant.in/api/security/csp-report\""
    }
  }

  cors_config {
    access_control_allow_credentials = false

    access_control_allow_headers {
      items = ["*"]
    }

    access_control_allow_methods {
      items = ["GET", "HEAD", "OPTIONS"]
    }

    access_control_allow_origins {
      items = ["*"]
    }

    origin_override = true
  }

  security_headers_config {
    content_type_options {
      override = true
    }

    frame_options {
      frame_option = "DENY"
      override     = true
    }

    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }

    # â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    # HSTS-01 â€” `include_subdomains` AND `preload` ARE BOTH OFF, ON EVIDENCE.
    #
    # They were both `true`. They are not harmless defaults: they are enforcement
    # choices about every name under `vyomquant.in`, and `preload` is effectively
    # one-way (removal from the browser-baked list takes months of release trains).
    # `docs/HSTS-SUBDOMAIN-READINESS.md` carries the full audit; the two findings
    # that decide it:
    #
    #   1. THE APEX HAS NO WORKING HTTPS. Measured against live DNS:
    #      `vyomquant.in` resolves to 15.197.225.128 / 3.33.251.168 â€” NOT this
    #      distribution â€” and `https://vyomquant.in/` fails the TLS handshake
    #      outright ("could not create SSL/TLS secure channel"), while
    #      `http://vyomquant.in/` answers 403. `src/seo/canonical.js` records the
    #      same thing from the SEO side, which is why the canonical host is `www`.
    #      Preload REQUIRES the apex itself to serve HSTS over HTTPS and to
    #      redirect HTTP to HTTPS on the same host. This estate fails that
    #      precondition, so a submission would be rejected â€” and if it were ever
    #      accepted, `https://vyomquant.in` would become the only scheme browsers
    #      would try against a host that cannot complete TLS, making the apex
    #      permanently unreachable rather than merely redirect-dependent.
    #
    #   2. `includeSubDomains` WOULD BIND NAMES THAT DO NOT EXIST YET.
    #      `api.vyomquant.in` and `supabase.vyomquant.in` are both referenced in
    #      this repository and both currently NXDOMAIN. Asserting HTTPS-only over
    #      the whole subtree in advance means the first time either is created as
    #      an HTTP-only internal endpoint, it is unreachable from any browser that
    #      has seen this header, with no way to opt that one name out.
    #
    # PRODUCTION SERVES NO HSTS HEADER TODAY â€” verified by fetching both
    # `https://www.vyomquant.in/` and `https://app.vyomquant.in/`, where
    # `Strict-Transport-Security` is absent along with every other security
    # header. So this block does not preserve an existing behaviour; whatever it
    # says is what HSTS would become on first apply. A one-year max-age scoped to
    # the exact host that serves it is the defensible starting point.
    #
    # TO TURN EITHER ON: give the apex a real HTTPS listener on this distribution
    # (it is already an alias, and the ACM certificate at
    # arn:aws:acm:us-east-1:273709947018:certificate/0ccf9401-â€¦ already covers the
    # apex as a SAN), re-run the audit in `docs/HSTS-SUBDOMAIN-READINESS.md`, and
    # flip `include_subdomains` first â€” on its own, for at least one max-age
    # window â€” before `preload` is even considered.
    # â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = false
      override                   = true
      preload                    = false
    }

    xss_protection {
      mode_block = true
      override   = true
      protection = true
    }
  }
}

# ------------------------------------------------------------------------------
# 4. CloudFront Distribution Configuration
# ------------------------------------------------------------------------------
resource "aws_cloudfront_distribution" "frontend" {
  enabled             = true
  is_ipv6_enabled     = true
  comment             = "VyomQuant Static Frontend CDN (${var.environment})"
  default_root_object = "index.html"
  price_class         = "PriceClass_100"

  # The hostnames served. Empty by default so an unconfigured apply claims nothing.
  aliases = var.cloudfront_aliases

  origin {
    domain_name              = aws_s3_bucket.frontend_static.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.frontend.id
    origin_id                = "S3-${aws_s3_bucket.frontend_static.bucket}"
  }

  # THE API ORIGIN. Absent until this change; see the header note for what its absence
  # would have cost on an import-then-apply.
  #
  # `http-only` matches the live distribution: CloudFront reaches the load balancer over
  # plain HTTP on port 80. That hop is inside AWS but it is NOT encrypted, and raising it
  # to https-only needs an HTTPS listener on the ALB with a certificate it can present --
  # alb.tf declares one only behind `enable_custom_domain`. Recorded rather than silently
  # "improved", because flipping this without that listener breaks every request.
  origin {
    domain_name = aws_lb.main.dns_name
    origin_id   = local.alb_origin_id

    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_protocol_policy   = "http-only"
      origin_ssl_protocols     = ["TLSv1", "TLSv1.1", "TLSv1.2"]
      # BT-08: 60 s (the AWS maximum without a quota increase). At 30 s a backtest at the
      # 10,000-bar cap (~30 s of compute) completed and persisted server-side while the
      # browser received CloudFront's 504 - the user saw a failure for a run that succeeded.
      origin_read_timeout      = 60
      origin_keepalive_timeout = 5
    }
  }

  # One behaviour per API path pattern, generated from the single list in `locals` so a
  # path cannot be added to one place and forgotten in the other. All five are identical
  # apart from the pattern, which is exactly how they are in the live distribution.
  #
  # cache_policy_id 4135ea2d-â€¦ is the AWS managed CachingDisabled policy, and
  # origin_request_policy_id b689b0a8-â€¦ is AllViewerExceptHostHeader. Both are REQUIRED
  # rather than incidental:
  #   * CachingDisabled, because caching an authenticated API response at the edge serves
  #     one tenant's data to another. There is no safe TTL for /api/*.
  #   * AllViewerExceptHostHeader, because it forwards the Authorization header (without
  #     it the API sees no credential and answers 401 for everyone) and the WebSocket
  #     upgrade headers, while leaving Host as the origin's own so the ALB routes to the
  #     right target group.
  dynamic "ordered_cache_behavior" {
    for_each = local.cdn_api_path_patterns

    content {
      path_pattern     = ordered_cache_behavior.value
      target_origin_id = local.alb_origin_id

      allowed_methods = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
      cached_methods  = ["GET", "HEAD"]

      compress               = true
      viewer_protocol_policy = "redirect-to-https"

      cache_policy_id          = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
      origin_request_policy_id = "b689b0a8-53d0-40ab-baf2-68738e2966ac"
    }
  }

  default_cache_behavior {
    allowed_methods  = ["GET", "HEAD", "OPTIONS"]
    cached_methods   = ["GET", "HEAD"]
    target_origin_id = "S3-${aws_s3_bucket.frontend_static.bucket}"

    viewer_protocol_policy     = "redirect-to-https"
    compress                   = true
    min_ttl                    = 0
    default_ttl                = 86400
    max_ttl                    = 31536000
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security_headers.id

    forwarded_values {
      query_string = false

      cookies {
        forward = "none"
      }
    }
  }

  # SPA Routing Fallback: Map 404 & 403 errors to index.html for client-side routing
  custom_error_response {
    error_code            = 404
    response_code         = 200
    response_page_path    = "/index.html"
    error_caching_min_ttl = 10
  }

  custom_error_response {
    error_code            = 403
    response_code         = 200
    response_page_path    = "/index.html"
    error_caching_min_ttl = 10
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  # The default CloudFront certificate covers *.cloudfront.net only. Serving the custom
  # aliases needs an ACM certificate IN US-EAST-1 (see variables.tf for why it is a
  # variable and not a resource). The two are mutually exclusive, so this switches on
  # whether a certificate was supplied rather than declaring both.
  viewer_certificate {
    cloudfront_default_certificate = var.cloudfront_certificate_arn == ""

    acm_certificate_arn      = var.cloudfront_certificate_arn == "" ? null : var.cloudfront_certificate_arn
    ssl_support_method       = var.cloudfront_certificate_arn == "" ? null : "sni-only"
    minimum_protocol_version = var.cloudfront_certificate_arn == "" ? null : "TLSv1.2_2021"
  }

  # An alias without a matching certificate is refused by CloudFront at apply time with a
  # message that does not name the cause. Caught here instead, where it can say so.
  lifecycle {
    precondition {
      condition     = length(var.cloudfront_aliases) == 0 || var.cloudfront_certificate_arn != ""
      error_message = "cloudfront_aliases is set but cloudfront_certificate_arn is empty. CloudFront cannot serve a custom hostname on the default *.cloudfront.net certificate; supply a us-east-1 ACM certificate ARN."
    }
  }

  tags = {
    Environment = var.environment
    ManagedBy   = "Terraform"
  }
}
