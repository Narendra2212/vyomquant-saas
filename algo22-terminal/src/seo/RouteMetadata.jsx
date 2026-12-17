/**
 * src/seo/RouteMetadata.jsx — per-route `<title>`, description, canonical and Open Graph.
 *
 * WHAT IT REPLACES
 * ================
 * Nothing. There was no per-route metadata at all: `document.title` is never assigned
 * anywhere else in `src/`, and `index.html`'s single `<link rel="canonical">` pointed at
 * the homepage for every path CloudFront served it on — which is all of them. So nine
 * public pages shared one title, one description, and one canonical that named a tenth
 * page. See `src/seo/canonical.js` for the measurements behind that.
 *
 * WHY IT MUTATES THE DOCUMENT HEAD DIRECTLY
 * =========================================
 * No `react-helmet` and no new dependency. The tags being managed already EXIST in
 * `index.html` with build-time defaults, so the work is to rewrite four or five
 * attributes on navigation, not to own the head. `design/theme.jsx` already updates
 * `<meta name="theme-color">` the same way, so this is the established pattern here
 * rather than a new one.
 *
 * Renders `null`. Mounted once in `App.jsx` beside `PageViewTracker`, OUTSIDE `<Routes>`,
 * so it survives navigation instead of remounting per route.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * ================================
 * It does not invent a canonical for an unknown path. `canonicalUrlFor` returns `null`
 * for a private route or a `NotFound` address, and this component then REMOVES the
 * canonical rather than falling back to `/`. Declaring a 404 or a dashboard to be a
 * duplicate of the landing page is the defect being fixed, and a fallback would reinstate
 * it in a quieter form.
 */

import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

import {
  OG_LOCALE,
  canonicalUrlFor,
  isPrivatePath,
  pageMetaFor,
  shareImageFor,
} from './canonical.js';

/** index.html's build-time values, captured once so they can be restored. */
let defaults = null;

function captureDefaults() {
  if (defaults !== null) return defaults;
  defaults = {
    title: document.title,
    description: readMeta('name', 'description'),
  };
  return defaults;
}

function readMeta(attribute, value) {
  const el = document.head.querySelector(`meta[${attribute}="${value}"]`);
  return el === null ? '' : el.getAttribute('content') || '';
}

/**
 * Set a `<meta>` tag's content, creating the tag only if it is genuinely absent.
 *
 * `index.html` already declares every tag this component writes, so the create branch is
 * a safety net for a future tag rather than the normal path.
 */
function setMeta(attribute, value, content) {
  let el = document.head.querySelector(`meta[${attribute}="${value}"]`);
  if (el === null) {
    el = document.createElement('meta');
    el.setAttribute(attribute, value);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function removeMeta(attribute, value) {
  const el = document.head.querySelector(`meta[${attribute}="${value}"]`);
  if (el !== null) el.remove();
}

/** Point `<link rel="canonical">` at `url`, or remove it when there is no canonical. */
function setCanonical(url) {
  let link = document.head.querySelector('link[rel="canonical"]');
  if (url === null) {
    if (link !== null) link.remove();
    return;
  }
  if (link === null) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', url);
}

/**
 * Apply every metadata tag for one pathname. Exported for tests, which assert on the
 * resulting head rather than on this function's internals.
 *
 * @param {string} pathname
 */
export function applyRouteMetadata(pathname) {
  const fallback = captureDefaults();
  const meta = pageMetaFor(pathname);
  const canonical = canonicalUrlFor(pathname);

  // A known public page gets its own title and description; anything else keeps
  // index.html's, which is the only honest default for a page this table does not
  // describe. `NotFound` and the authenticated shell are both in that group.
  const title = meta === null ? fallback.title : meta.title;
  const description = meta === null ? fallback.description : meta.description;

  document.title = title;
  setMeta('name', 'description', description);
  setMeta('name', 'title', title);

  setCanonical(canonical);

  // og:url and twitter:url track the canonical exactly. When there is no canonical they
  // are removed too: a share card for a 404 or a dashboard should not advertise the
  // homepage's URL alongside that page's title.
  if (canonical === null) {
    removeMeta('property', 'og:url');
    removeMeta('property', 'twitter:url');
  } else {
    setMeta('property', 'og:url', canonical);
    setMeta('property', 'twitter:url', canonical);
  }

  setMeta('property', 'og:title', title);
  setMeta('property', 'og:description', description);
  setMeta('property', 'twitter:title', title);
  setMeta('property', 'twitter:description', description);

  /*
   * THE SHARE IMAGE, AND WHY IT IS SET HERE RATHER THAN LEFT TO index.html.
   *
   * `index.html` already carries a correct absolute `og:image`, so this is not fixing a
   * broken card today -- all nine public pages share one accurate brand image. What it
   * fixes is that the image was the ONE part of the card no route could influence, while
   * `og:title`, `og:description` and `og:url` were all per-route. The blog's frontmatter
   * schema already declares `image` and `imageAlt` per article, so the first published
   * article would have had a title and description of its own beside a brand image it
   * could not replace.
   *
   * Set unconditionally, including on unknown and private paths -- see `shareImageFor`
   * for why that differs from the canonical's deliberate `null`.
   */
  const share = shareImageFor(pathname);
  setMeta('property', 'og:image', share.url);
  setMeta('property', 'og:image:alt', share.alt);
  setMeta('property', 'twitter:image', share.url);
  setMeta('property', 'twitter:image:alt', share.alt);

  /*
   * `og:locale` was absent entirely, and an absent locale is not a neutral one: Open Graph
   * consumers fall back to `en_US`. This product is operated by an Indian company, prices
   * in rupees and states Indian legal terms, so the inherited default was wrong rather
   * than merely missing. Written once per navigation alongside everything else so the tag
   * cannot drift out of the set that is maintained.
   */
  setMeta('property', 'og:locale', OG_LOCALE);

  /*
   * `noindex` on the private areas, and ONLY on an affirmative match.
   *
   * `robots.txt` already disallows all of these, so this is a second line rather than the
   * first — and the ordering matters: a crawler that obeys the Disallow never fetches the
   * page and never sees this tag, so the tag earns its place only for a path that becomes
   * crawlable later (a robots.txt edit, or a link from elsewhere).
   *
   * FAIL-SAFE BY CONSTRUCTION, because the cost of getting this wrong is deindexing the
   * site. The tag is added only when `isPrivatePath` says yes, and removed in every other
   * case including unknown paths. An unrecognised route is therefore left indexable-by-
   * default rather than noindexed on a guess, and `isPrivatePath` matches on segment
   * boundaries so a future `/application` page cannot inherit `/app`'s rule.
   */
  if (isPrivatePath(pathname)) {
    setMeta('name', 'robots', 'noindex, nofollow');
  } else {
    removeMeta('name', 'robots');
  }
}

/** Reset the captured defaults. Tests only; the real page captures once per load. */
export function resetMetadataDefaultsForTests() {
  defaults = null;
}

export default function RouteMetadata() {
  const { pathname } = useLocation();

  useEffect(() => {
    applyRouteMetadata(pathname);
  }, [pathname]);

  return null;
}
