/**
 * brand/SocialMediaLinks.jsx — the row (or list) of official profile links.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ONE COMPONENT, THREE SHAPES, BECAUSE THE SURFACES NEED THREE AND NOT THREE COMPONENTS
 * ═══════════════════════════════════════════════════════════════════════════
 * The profiles appear on six surfaces with genuinely different space budgets, and the
 * alternative to one `variant` prop is six near-copies of the same `<ul>` — which is the
 * duplication that let `Footer.jsx` ship two dead social links in the first place.
 *
 *   `icons`   A bordered icon row. The landing footer's "Follow VyomQuant" block, the
 *             authentication screens, the landing mobile menu. Five 32px targets in 190px.
 *   `compact` The same row, unbordered and smaller. The shell sidebar's community strip,
 *             which has 216px of track to work with and must not read as a second nav.
 *   `list`    One row per profile, icon + platform + handle. The community section, where
 *             there is room to say which account each icon leads to rather than relying on
 *             a tooltip.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT EVERY VARIANT GETS, WITHOUT THE CALLER ASKING
 * ═══════════════════════════════════════════════════════════════════════════
 *   * `target="_blank"` with `rel="noopener noreferrer"`. `noopener` is the load-bearing half:
 *     without it the opened tab gets a live `window.opener` handle back into this origin.
 *     `noreferrer` also suppresses the `Referer`, so the five platforms are not told which
 *     page of this app a visitor left from.
 *   * An `aria-label` AND a `title` carrying the same string — `socialLinkLabel`'s "VyomQuant
 *     on Instagram — @vyomquant". Platform and handle, because five links named only by
 *     platform say which network but not whose account.
 *   * A real `<a href>`, so middle-click, Ctrl-click and "copy link address" work, and so the
 *     link is in the tab order with no `tabindex` of its own. `tokens.css:186` applies
 *     `:focus-visible` once to `a, button, input, …`, so the keyboard ring is inherited rather
 *     than declared per call site — the arrangement `pages/AuthPage.jsx` moved sixteen controls
 *     onto.
 *   * `transition-colors` on colour only. `DESIGN_SYSTEM_V2.md` caps motion at 120-180ms on
 *     colour and opacity; nothing here animates geometry, so a hover cannot reflow a footer.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * IT CAN RENDER NOTHING, AND THAT IS THE POINT
 * ═══════════════════════════════════════════════════════════════════════════
 * The list comes from `socialProfiles()`, which filters on `verified`. If every profile were
 * withdrawn tomorrow this returns `null` — no empty `<ul>`, no orphan heading, no "Follow us"
 * label with nothing under it. Callers that render a heading of their own check the same
 * predicate before rendering it; `brand/SocialMediaSection.jsx` does.
 */

import { socialLinkLabel, socialProfiles } from '../../lib/socialLinks'

import SocialMediaIcon from './SocialMediaIcon'

/**
 * Per-variant chrome. Declared as a table rather than branched inline so the three shapes are
 * readable side by side and a fourth cannot be added without appearing here.
 *
 * `icons` and `compact` size their hit area at 32px and 28px. 32 is the smaller of the two
 * targets WCAG 2.2's Target Size (Minimum) accepts for a spaced control, and these are spaced
 * (`gap-2.5` / `gap-1.5`); the sidebar's 28px row is below it, which is why that variant is
 * only used where the same destinations are also reachable from the footer at full size.
 */
const VARIANTS = Object.freeze({
  icons: Object.freeze({
    list: 'flex flex-wrap items-center gap-2.5',
    link:
      'flex h-8 w-8 items-center justify-center rounded-lg border border-line-default '
      + 'text-content-secondary transition-colors duration-150 hover:border-brand/40 '
      + 'hover:bg-brand-wash hover:text-brand',
    glyph: 16,
  }),
  compact: Object.freeze({
    list: 'flex items-center gap-1.5',
    link:
      'flex h-7 w-7 items-center justify-center rounded-md text-content-secondary '
      + 'transition-colors hover:bg-surface-raised hover:text-brand',
    glyph: 14,
  }),
  list: Object.freeze({
    list: 'grid gap-2 sm:grid-cols-2 lg:grid-cols-3',
    link:
      'group flex items-center gap-3 rounded-xl border border-line-default bg-surface-panel '
      + 'px-4 py-3 transition-colors duration-150 hover:border-brand/40 hover:bg-surface-raised',
    glyph: 20,
  }),
})

/**
 * The official VyomQuant profile links.
 *
 * @param {Object} props
 * @param {'icons'|'compact'|'list'} [props.variant]
 * @param {string} [props.label] The `<ul>`'s accessible name. Defaults to a name that says
 *   what the list IS; a caller with a visible heading should pass that heading's text so the
 *   two agree, or `null` to leave the naming to an `aria-labelledby` on an ancestor.
 * @param {string} [props.className] Appended to the `<ul>`.
 */
export default function SocialMediaLinks({
  variant = 'icons',
  label = 'VyomQuant social profiles',
  className = '',
}) {
  const profiles = socialProfiles()
  if (profiles.length === 0) return null

  const chrome = VARIANTS[variant] ?? VARIANTS.icons
  const detailed = variant === 'list'

  return (
    <ul
      aria-label={label ?? undefined}
      data-brand="social-links"
      data-variant={variant}
      className={`${chrome.list} ${className}`.trim()}
    >
      {profiles.map((profile) => {
        const name = socialLinkLabel(profile)
        return (
          <li key={profile.platform}>
            <a
              href={profile.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={name}
              title={name}
              data-social-platform={profile.platform}
              className={chrome.link}
            >
              <SocialMediaIcon
                platform={profile.platform}
                size={chrome.glyph}
                className={detailed ? 'shrink-0 text-brand' : undefined}
              />
              {/* The `list` variant is the only one with room for the words. The other two
                  carry the same information in the link's accessible name, which is why
                  they are not icon-only in the sense that matters. */}
              {detailed ? (
                <span className="flex min-w-0 flex-col" aria-hidden="true">
                  <span className="truncate text-body font-semibold text-content-primary">
                    {profile.name}
                  </span>
                  <span className="truncate font-mono text-micro text-content-secondary">
                    {profile.handle}
                  </span>
                </span>
              ) : null}
            </a>
          </li>
        )
      })}
    </ul>
  )
}
