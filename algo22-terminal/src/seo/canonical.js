/**
 * src/seo/canonical.js — the ONE place this project writes down its canonical host and
 * which public routes are indexable.
 *
 * WHY THIS EXISTS: TWO DEFECTS, ONE CAUSE
 * =======================================
 * `index.html` is a single static document, and CloudFront serves it for EVERY path (the
 * SPA rewrite). So every `<meta>` in it is global, and the two SEO tags that must differ
 * per page could not.
 *
 * 1. THE HOST WAS WRONG. `canonical`, `og:url`, `twitter:url`, all nine `sitemap.xml`
 *    entries and `robots.txt`'s `Sitemap:` line named `https://vyomquant.in`. Measured
 *    2026-12-12: that URL FAILS ITS TLS HANDSHAKE. The apex resolves to GoDaddy's
 *    forwarding IPs and answers only on :80, with a 301 to `https://www.vyomquant.in`;
 *    `https://` on the apex never completes. So the canonical, the Open Graph URL and the
 *    sitemap all pointed crawlers at a URL that cannot be fetched over TLS, and the
 *    sitemap reference in robots.txt was unreachable too. See docs/canonical-domain.md.
 *
 * 2. EVERY PAGE CLAIMED THE HOMEPAGE AS ITS CANONICAL. The static tag was
 *    `<link rel="canonical" href="https://vyomquant.in/">`, so `/download`,
 *    `/marketplace` and all four `/legal/*` documents told Google they were duplicates of
 *    `/` and should be dropped from the index. That is a stronger instruction than a
 *    wrong hostname and it was aimed at every page on the site except one. The same
 *    applied to `<title>`: `document.title` was never assigned anywhere in `src/`, so all
 *    nine public pages shared one title string.
 *
 * `src/seo/RouteMetadata.jsx` rewrites those tags on each navigation from the tables
 * below. The tables are the source of truth that `tests/unit/seoCanonical.test.jsx`,
 * `scripts/validate-seo.mjs`, `public/sitemap.xml` and `public/robots.txt` are all
 * checked against, so they cannot drift apart silently.
 *
 * THE HONEST LIMIT OF A CLIENT-SIDE CANONICAL
 * ===========================================
 * This is a client-rendered SPA with no SSR and no prerender step. The canonical for a
 * route therefore exists only after the bundle has executed. Google renders JavaScript
 * and reads the post-render DOM, so this works for Googlebot — but a crawler that does
 * not execute scripts sees `index.html`'s build-time defaults, and those are the
 * HOMEPAGE's values. That is strictly better than the previous state, where even a
 * rendering crawler was told every page was a duplicate of `/`, but it is not equivalent
 * to server-rendered tags. Prerendering the nine public routes is the real fix and is a
 * separate piece of work; docs/canonical-domain.md records it as such rather than
 * implying this change delivers it.
 *
 * TITLES AND DESCRIPTIONS MIRROR THE PAGE, NOT AMBITION
 * =====================================================
 * Each entry below was written from the copy the route actually renders — `Hero.jsx`'s
 * `<h1>`, `DownloadPage.jsx`'s heading and its "early beta: not yet code-signed"
 * paragraph, `PageHeader`'s title on the marketplace, and `legal/documents.js`'s own
 * document titles. The download entry in particular does NOT claim a signed or generally
 * available installer, because the page itself does not: `index.html`'s existing comments
 * record that the same unearned claim was removed from the document title and the
 * JSON-LD `operatingSystem` field once already.
 */

/**
 * The host every canonical URL, Open Graph URL and sitemap entry must use.
 *
 * `www`, not the apex, and that is a statement about what is DEPLOYED rather than a
 * preference: `www.vyomquant.in` is a CNAME to the CloudFront distribution and returns 200
 * from S3, while the apex has no working certificate (see the header). Changing this one
 * constant is most of what an eventual apex migration needs — the rest is listed in
 * docs/canonical-domain.md.
 */
export const CANONICAL_ORIGIN = 'https://www.vyomquant.in';

/**
 * The share image every page falls back to, and the sentence describing it.
 *
 * WHY A DEFAULT AND NOT A PER-PAGE IMAGE FOR EACH ROUTE. There is exactly one social
 * preview asset in `public/assets/branding/` -- `vyomquant-og-image.png`, 1200x630 --
 * so inventing nine `image:` entries pointing at files that do not exist would produce
 * nine broken share cards, which is worse than one correct repeated card. Each page may
 * override `image`/`imageAlt` the moment a real asset exists for it; until then the brand
 * card is the honest answer.
 *
 * `index.html` already carries these as build-time defaults, including `og:image:width`
 * and `og:image:height`, which are NOT managed per route because the dimensions belong to
 * the asset rather than to the page. A route that overrides `image` with a differently
 * sized asset must update those too -- `validate-seo.mjs` checks the pair is declared.
 */
export const DEFAULT_SHARE_IMAGE = '/assets/branding/vyomquant-og-image.png';
export const DEFAULT_SHARE_IMAGE_ALT =
  'VyomQuant — Build it. Trade it. Earn from it.';

/**
 * The Open Graph locale.
 *
 * ABSENT BEFORE THIS, and the absence is not harmless: with no `og:locale`, Open Graph
 * consumers assume `en_US`. This product is operated by Aerora Dynamics Private Limited,
 * prices in rupees and states Indian legal terms, so `en_US` was a wrong default rather
 * than a missing nicety. `<html lang="en">` is the document language and stays as it is --
 * it declares the language, not the territory, and the two are different claims.
 */
export const OG_LOCALE = 'en_IN';

/**
 * Path prefixes that must never be indexed and never appear in the sitemap.
 *
 * Mirrors the `Disallow:` lines in `public/robots.txt`; `seoCanonical.test.js` asserts the
 * two agree, so adding a private area to one without the other fails the suite. `/api` is
 * here because CloudFront proxies it to the ALB on this same origin, so it is a crawlable
 * path on this hostname even though no React route serves it.
 */
export const PRIVATE_PATH_PREFIXES = Object.freeze([
  '/app',
  '/admin',
  '/api',
  '/reset-password',
  '/2fa',
  '/wizard',
]);

/**
 * Paths that only redirect, and the canonical path they resolve to.
 *
 * `/legal` renders nothing — `App.jsx` declares `<Navigate to="/legal/terms" replace />` —
 * so its canonical is the document it lands on. Without this it would fall through to
 * "unknown path" and emit no canonical at all for a URL that is linked and crawlable.
 */
export const CANONICAL_REDIRECTS = Object.freeze({
  '/legal': '/legal/terms',
});

/**
 * Every public page, its metadata, and whether it belongs in the sitemap.
 *
 * `sitemap: null` means INDEXABLE BUT NOT ADVERTISED. `/signin` and `/signup` are the only
 * two: they are reachable, they get a correct self-referencing canonical so they cannot be
 * folded into the homepage, and they are deliberately absent from `sitemap.xml` because a
 * sitemap is a list of pages worth ranking and an authentication form is not one. They
 * keep their `robots.txt` crawl permission, so this removes a claim rather than adding a
 * block — a `Disallow` would also hide the canonical from the crawler that needs to read
 * it.
 *
 * `changefreq` and `priority` are carried over unchanged from the sitemap this replaces.
 */
export const PUBLIC_PAGES = Object.freeze([
  {
    path: '/',
    // The homepage keeps index.html's existing title and description verbatim. Both were
    // written and reviewed against what this product actually does (see index.html's
    // "Primary SEO Meta Tags" comment on why "institutional" and "AI" are absent), and
    // rewording them here would relitigate that without cause.
    title: 'VyomQuant — Build, Backtest & Automate Crypto Trading Strategies',
    description:
      'Design systematic crypto trading strategies on a visual canvas, backtest them on '
      + 'vectorbt, rehearse in paper trading, then automate them on your own exchange '
      + 'account. Paper trading is the default. Free tier, no card required.',
    sitemap: { changefreq: 'weekly', priority: '1.0' },
  },
  {
    path: '/download',
    title: 'Download VyomQuant Terminal — Windows, macOS & Linux Beta',
    description:
      'The VyomQuant desktop terminal for Windows, macOS and Linux, published by Aerora '
      + 'Dynamics. An early beta: not yet code-signed, so your operating system will warn '
      + 'you on first launch.',
    sitemap: { changefreq: 'monthly', priority: '0.8' },
  },
  {
    path: '/marketplace',
    title: 'Strategy Marketplace — VyomQuant',
    description:
      'Browse systematic crypto trading strategies published by other VyomQuant traders, '
      + 'with their backtested performance, and subscribe to the ones you want to follow.',
    sitemap: { changefreq: 'daily', priority: '0.8' },
  },
  {
    path: '/legal/terms',
    title: 'Terms of Service — VyomQuant',
    description:
      'The terms governing use of VyomQuant, operated by Aerora Dynamics Private Limited.',
    sitemap: { changefreq: 'yearly', priority: '0.3' },
  },
  {
    path: '/legal/privacy',
    title: 'Privacy Policy — VyomQuant',
    description:
      'What VyomQuant collects, the legal basis for it, how analytics consent works, and '
      + 'the rights you can exercise over your data.',
    sitemap: { changefreq: 'yearly', priority: '0.3' },
  },
  {
    path: '/legal/risk',
    title: 'Risk Disclosure — VyomQuant',
    description:
      'The risks of algorithmic and leveraged crypto trading, and what VyomQuant does and '
      + 'does not guarantee about strategy performance.',
    sitemap: { changefreq: 'yearly', priority: '0.3' },
  },
  {
    path: '/legal/refund',
    title: 'Refund and Cancellation Policy — VyomQuant',
    description:
      'How VyomQuant subscription cancellations and refunds are handled, including what is '
      + 'and is not refundable.',
    sitemap: { changefreq: 'yearly', priority: '0.3' },
  },
  {
    path: '/signin',
    title: 'Sign in — VyomQuant',
    description:
      'Sign in to your VyomQuant account to reach your strategies, backtests and paper '
      + 'trading runs.',
    sitemap: null,
  },
  {
    path: '/signup',
    title: 'Create a VyomQuant account',
    description:
      'Create a free VyomQuant account. Paper trading is the default and no card is '
      + 'required.',
    sitemap: null,
  },
]);

/** Lookup by canonical path, built once. */
const PAGES_BY_PATH = new Map(PUBLIC_PAGES.map((page) => [page.path, page]));

/**
 * Reduce a `location.pathname` to the form used as a map key.
 *
 * Strips a trailing slash so `/download/` and `/download` cannot produce two canonicals
 * for one page, which is the duplicate this function exists to prevent. `/` is returned
 * unchanged, because there the slash IS the path.
 *
 * @param {unknown} pathname
 * @returns {string}
 */
export function normalisePath(pathname) {
  if (typeof pathname !== 'string' || pathname === '') return '/';
  const withLeadingSlash = pathname.startsWith('/') ? pathname : `/${pathname}`;
  if (withLeadingSlash === '/') return '/';
  return withLeadingSlash.replace(/\/+$/, '') || '/';
}

/**
 * Whether a path is in a private area that must not be indexed.
 *
 * Prefix match on a SEGMENT boundary, so `/app` and `/app/dashboard` match while a future
 * public `/application` route would not — a plain `startsWith('/app')` would silently
 * deindex it.
 *
 * @param {unknown} pathname
 * @returns {boolean}
 */
export function isPrivatePath(pathname) {
  const path = normalisePath(pathname);
  return PRIVATE_PATH_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

/**
 * The canonical PATH for a location, or `null` when there is no honest answer.
 *
 * `null` for anything not in `PUBLIC_PAGES`: a private route, or an address that renders
 * `NotFound`. Returning `/` for those is the failure mode this replaces — it is what told
 * Google that every page was the homepage — and declaring a 404 to be a duplicate of the
 * landing page is worse than declaring nothing.
 *
 * @param {unknown} pathname
 * @returns {string | null}
 */
export function canonicalPathFor(pathname) {
  const path = normalisePath(pathname);
  const redirected = CANONICAL_REDIRECTS[path];
  const target = redirected === undefined ? path : redirected;
  return PAGES_BY_PATH.has(target) ? target : null;
}

/**
 * The absolute canonical URL for a location, or `null`.
 *
 * Always `CANONICAL_ORIGIN` + path, so a page reached on `app.vyomquant.in` — which serves
 * this identical bundle, measured by a matching ETag — still names `www` as canonical and
 * the two hostnames consolidate instead of competing as duplicates.
 *
 * @param {unknown} pathname
 * @returns {string | null}
 */
export function canonicalUrlFor(pathname) {
  const path = canonicalPathFor(pathname);
  if (path === null) return null;
  return path === '/' ? `${CANONICAL_ORIGIN}/` : `${CANONICAL_ORIGIN}${path}`;
}

/**
 * Title and description for a location, or `null` if it is not a known public page.
 *
 * @param {unknown} pathname
 * @returns {{path: string, title: string, description: string} | null}
 */
export function pageMetaFor(pathname) {
  const path = canonicalPathFor(pathname);
  if (path === null) return null;
  const page = PAGES_BY_PATH.get(path);
  return { path, title: page.title, description: page.description };
}

/**
 * The absolute share-image URL and alt text for a location.
 *
 * ALWAYS RETURNS AN IMAGE, including for an unknown path or a private route. That is
 * deliberate and differs from `canonicalUrlFor`, which returns `null` there: a canonical
 * is a claim about which URL is authoritative, and claiming one for a 404 is the defect
 * this module exists to fix. A share image is not a claim about identity -- it is what
 * renders when someone pastes the link into Slack. Removing it there would leave a blank
 * card on the very pages most likely to be shared while someone reports a problem.
 *
 * The URL is absolute because Open Graph consumers are not required to resolve a relative
 * `og:image` against the document, and several do not.
 *
 * @param {unknown} pathname
 * @returns {{url: string, alt: string}}
 */
export function shareImageFor(pathname) {
  const path = canonicalPathFor(pathname);
  const page = path === null ? undefined : PAGES_BY_PATH.get(path);
  const image = page && page.image ? page.image : DEFAULT_SHARE_IMAGE;
  const alt = page && page.imageAlt ? page.imageAlt : DEFAULT_SHARE_IMAGE_ALT;
  return { url: `${CANONICAL_ORIGIN}${image}`, alt };
}

/**
 * The pages that belong in `sitemap.xml`, in declaration order.
 *
 * Derived rather than listed a second time, so `public/sitemap.xml` has exactly one
 * source and the test comparing them is meaningful.
 */
export const SITEMAP_PAGES = Object.freeze(
  PUBLIC_PAGES.filter((page) => page.sitemap !== null).map((page) =>
    Object.freeze({
      path: page.path,
      url: page.path === '/' ? `${CANONICAL_ORIGIN}/` : `${CANONICAL_ORIGIN}${page.path}`,
      changefreq: page.sitemap.changefreq,
      priority: page.sitemap.priority,
    }),
  ),
);

/** Where `robots.txt` must point. Asserted against the file itself. */
export const SITEMAP_URL = `${CANONICAL_ORIGIN}/sitemap.xml`;

export default {
  CANONICAL_ORIGIN,
  CANONICAL_REDIRECTS,
  DEFAULT_SHARE_IMAGE,
  DEFAULT_SHARE_IMAGE_ALT,
  OG_LOCALE,
  shareImageFor,
  PRIVATE_PATH_PREFIXES,
  PUBLIC_PAGES,
  SITEMAP_PAGES,
  SITEMAP_URL,
  canonicalPathFor,
  canonicalUrlFor,
  isPrivatePath,
  normalisePath,
  pageMetaFor,
};
