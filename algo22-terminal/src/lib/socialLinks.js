/**
 * lib/socialLinks.js — the one place a VyomQuant social profile URL is written down.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS MODULE EXISTS AT ALL
 * ═══════════════════════════════════════════════════════════════════════════
 * `components/landing/Footer.jsx` used to carry the social list inline, and its own header
 * records what that cost: four hand-written hrefs, none verified, and TWO OF THEM 404ed —
 * `github.com/VyomQuant` and `linkedin.com/company/vyomquant` as it spelled it. A footer icon
 * that 404s is the cheapest defect on the whole page for a visitor to catch: one click.
 *
 * The profiles are now rendered in six places (the landing footer and its community section,
 * the landing mobile menu, the sign-in / sign-up screens, the shell sidebar and the structured
 * data in `index.html`). Six inline copies of five URLs is thirty chances to mistype one, and a
 * mistyped social URL fails silently — it looks exactly like a working link until it is
 * clicked. So the URLs live here, once, and every surface reads this table.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * EVERY URL BELOW WAS FETCHED. THIS IS WHAT CAME BACK.
 * ═══════════════════════════════════════════════════════════════════════════
 * The old footer's rule is kept verbatim — "unverifiable is not verified" — so each entry
 * records the evidence rather than an assertion:
 *
 *   Instagram  instagram.com/vyomquant        200, document title `vyomquant • Instagram photos
 *                                             and videos`. A missing handle serves Instagram's
 *                                             "Sorry, this page isn't available." VERIFIED.
 *   X          x.com/vyomquant                200, title `Vyomquant (@Vyomquant) on X`, 102
 *                                             posts, bio "AI-Powered Crypto Algorithmic Trading
 *                                             Platform". VERIFIED. `x.com`, not `twitter.com`,
 *                                             which has redirected since the rename.
 *   YouTube    youtube.com/@vyomquant         200, title `Vyom Quant - YouTube`. A missing
 *                                             handle serves a 404 page. VERIFIED.
 *   LinkedIn   linkedin.com/company/vyomquant 200, title `Vyomquant | LinkedIn`, industry
 *                                             "Financial Services", tagline "Build it .trade
 *                                             it", with posts dated 3d and 4d about paper
 *                                             trading and Signal Trace — this product.
 *                                             VERIFIED, and it is the URL the old footer
 *                                             removed as a 404: the page exists NOW.
 *   Reddit     reddit.com/user/vyomquant      200 on both `www` and `old.reddit.com`. Reddit
 *                                             answers 404 for a handle that does not exist, so
 *                                             the status code is the evidence; the page body is
 *                                             client-rendered, so no title string could be read
 *                                             back to corroborate it. VERIFIED ON STATUS ALONE
 *                                             — a weaker proof than the four above, recorded
 *                                             here as weaker rather than written up as equal.
 *
 * NOT ADDED, AND THE REASON IS THE SAME ONE AS LAST TIME. `github.com/VyomQuant` (404) and
 * `discord.gg/vyomquant` (unverifiable — Discord serves a page for an expired invite and
 * renders the real state client-side) are still absent. Nothing here was restored on the
 * strength of a plausible-looking handle.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * `verified: false` HIDES AN ENTRY. IT DOES NOT RENDER A DEAD ICON.
 * ═══════════════════════════════════════════════════════════════════════════
 * {@link socialProfiles} is what every component reads, and it filters on `verified` and on a
 * non-empty `url`. So the way to stage a profile that does not exist yet is to add it here with
 * `verified: false` — it stays in this table, documented and ready, and renders nowhere until
 * someone flips the flag. The alternative that this codebase has already been bitten by is an
 * entry that renders and 404s.
 *
 * All five entries are `verified: true` today, which makes that filter look inert. It is not:
 * `tests/unit/lib/socialLinks.test.js` asserts an unverified entry is excluded, so the
 * mechanism is held by a test rather than by the absence of a counter-example.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY `src/lib/` AND NOT `src/config/socialLinks.ts`
 * ═══════════════════════════════════════════════════════════════════════════
 * Two reasons, both mechanical:
 *
 *   1. `src/config.js` is an existing MODULE, not a directory. Creating `src/config/` beside it
 *      gives the specifier `../config` two plausible resolutions. Vite would pick the file and
 *      the app would work, which is the problem — it is a trap that works until a bundler or a
 *      test runner resolves directories first.
 *   2. This bundle is JavaScript. There is no `tsconfig.json`, no `typescript` dependency and
 *      no `.ts` file under `src/`, so a `.ts` module here would be the first one and would need
 *      a toolchain decision made for it.
 *
 * `src/lib/` is where this codebase keeps pure data-and-derivation modules — the root
 * `no-colour-literals` was widened to at task 23.3 for exactly that class of file. This module
 * holds a frozen table and three pure functions, reads nothing and renders nothing.
 */

/**
 * `platform` is the key `brand/SocialMediaIcon.jsx` resolves its glyph by. It is deliberately
 * not derived from `name`: the display name is copy and may change ("X" was "Twitter"), while
 * the glyph key is a contract between this table and that component.
 *
 * `handle` is what the profile calls itself on its own platform, which is why Reddit's carries
 * the `u/` prefix and the rest carry `@`. It is rendered beside the icon wherever there is room
 * for it and is part of the accessible name everywhere.
 */
export const SOCIAL_PROFILES = Object.freeze([
  Object.freeze({
    platform: 'instagram',
    name: 'Instagram',
    handle: '@vyomquant',
    url: 'https://www.instagram.com/vyomquant/',
    verified: true,
  }),
  Object.freeze({
    platform: 'x',
    name: 'X',
    handle: '@vyomquant',
    url: 'https://x.com/vyomquant',
    verified: true,
  }),
  Object.freeze({
    platform: 'youtube',
    name: 'YouTube',
    handle: '@vyomquant',
    url: 'https://www.youtube.com/@vyomquant',
    verified: true,
  }),
  Object.freeze({
    platform: 'reddit',
    name: 'Reddit',
    handle: 'u/vyomquant',
    url: 'https://www.reddit.com/user/vyomquant/',
    verified: true,
  }),
  Object.freeze({
    platform: 'linkedin',
    name: 'LinkedIn',
    handle: 'VyomQuant',
    url: 'https://www.linkedin.com/company/vyomquant/',
    verified: true,
  }),
])

/**
 * The profiles that may be rendered: verified, with a real destination.
 *
 * A FUNCTION rather than a frozen constant, so a caller cannot accidentally hold a stale list
 * across a hot reload, and so the filter is readable at the one place it is applied.
 *
 * @returns {ReadonlyArray<typeof SOCIAL_PROFILES[number]>}
 */
export function socialProfiles() {
  return SOCIAL_PROFILES.filter(
    (profile) => profile.verified === true && typeof profile.url === 'string' && profile.url !== '',
  )
}

/**
 * The accessible name for one profile link.
 *
 * Both the platform AND the handle, because a row of five links named only "Instagram",
 * "X", "YouTube"… tells a screen-reader user which network but not whose account — and on a
 * page that also links to the Razorpay checkout and to Google Fonts, "whose" is the part that
 * matters. Used as `aria-label` and as `title`, so the pointer tooltip and the announced name
 * are the same string.
 *
 * @param {{name: string, handle: string}} profile
 * @returns {string}
 */
export function socialLinkLabel(profile) {
  return `VyomQuant on ${profile.name} — ${profile.handle}`
}

/**
 * The three share destinations, for a page URL and title.
 *
 * X, LinkedIn and Reddit only. Instagram has no web share intent at all (it accepts no URL
 * parameter, so a "share to Instagram" control would be a button that opens instagram.com), and
 * YouTube is not a sharing target. Inventing endpoints for those two is exactly the fabricated
 * control this codebase keeps removing, so there are three here and not five.
 *
 * Every parameter is `encodeURIComponent`-escaped. The inputs are a `window.location.href` and a
 * `document.title`, which are attacker-influencable on a page with a reflected query string, and
 * an unescaped `&` in a title would silently truncate the shared URL.
 *
 * @param {string} url The canonical URL to share. Required; no default is guessed.
 * @param {string} title The share text.
 * @returns {Array<{platform: string, name: string, url: string}>}
 */
export function shareTargets(url, title) {
  const u = encodeURIComponent(url)
  const t = encodeURIComponent(title)
  return [
    { platform: 'x', name: 'X', url: `https://x.com/intent/tweet?url=${u}&text=${t}` },
    {
      platform: 'linkedin',
      name: 'LinkedIn',
      url: `https://www.linkedin.com/sharing/share-offsite/?url=${u}`,
    },
    { platform: 'reddit', name: 'Reddit', url: `https://www.reddit.com/submit?url=${u}&title=${t}` },
  ]
}

export default SOCIAL_PROFILES
