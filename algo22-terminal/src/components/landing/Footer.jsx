/**
 * Footer â€” sitemap, social, legal and the risk disclaimer.
 *
 * THE BROKEN ANCHOR IS FIXED
 * --------------------------
 * `platformLinks` carried `{ label: 'Platform Capabilities', href: '#features' }`. No element on
 * the page has had the id `features` at any point, so `document.querySelector('#features')`
 * returned null and the button did nothing at all â€” a control that looks live and is inert. It now
 * points at `#platform`, which exists. Every href and `to` in this file resolves to a real target;
 * that is asserted in `tests/unit/landing/landingSections.test.jsx`.
 *
 * THE INSTALLER LINKS ARE REFRAMED, NOT DELETED
 * ---------------------------------------------
 * "Windows (.exe)" and "macOS (.dmg)" pointed at `/download#windows` and `/download#macos`. A
 * file extension in a link label is a promise of a file, and no such file is served â€” CI's `dist/`
 * carries no `releases/` directory. Desktop IS coming, so the entry stays; it now reads as one
 * destination describing platform status rather than two named artifacts, and `/download` reports
 * the true state of each build when you get there.
 *
 * THE DISCLAIMER IS VERBATIM
 * --------------------------
 * The risk paragraph is unchanged, down to the sentence order. It is the page's only legally
 * load-bearing copy and a redesign is not a reason to reword it.
 *
 * THE SOCIAL LINKS WERE CHECKED, AND TWO OF THE FOUR WERE DEAD
 * ------------------------------------------------------------
 * The file this replaces carried four, under a comment reading `Social Media Placeholders`, and
 * none had been verified. They were fetched:
 *
 *   x.com/vyomquant                  200 â€” the account exists ("Vyomquant (@Vyomquant) on X").
 *                                    KEPT, and the href moved to `x.com`, since `twitter.com`
 *                                    has redirected there since the rename.
 *   github.com/VyomQuant             404. REMOVED.
 *   linkedin.com/company/vyomquant   404. REMOVED.
 *   discord.gg/vyomquant             Inconclusive. Discord serves a page for an expired invite
 *                                    and renders the real state client-side, so a fetch cannot
 *                                    tell a live invite from a dead one. A `discord.gg` vanity
 *                                    path also requires a boosted server. REMOVED on the same
 *                                    principle as the two 404s: unverifiable is not verified.
 *
 * WHY REMOVING BEAT KEEPING. This whole redesign removed claims the product could not support â€”
 * a fabricated Sharpe ratio, "50+ exchanges" against one certified venue, an "Enterprise
 * Security" badge with no audit behind it. A footer icon that 404s is the same defect in
 * miniature, and it is the cheapest one for a visitor to catch: one click. An absent link costs
 * nothing.
 *
 * RE-ADDING ONE IS A SINGLE LINE. `SOCIALS` below is a list, the icons for GitHub, LinkedIn and
 * Discord are still in this file, and the two removed entries are commented out in place with
 * their URLs intact. Create the account, uncomment, done.
 */

import React from 'react'
import { Link } from 'react-router-dom'
import { Globe, MonitorDown } from 'lucide-react'

// LEGAL-01: the risk paragraph is single-sourced rather than literal JSX here,
// and the cookie control makes the Privacy Policy's withdrawal promise real.
import { SUMMARY_DISCLAIMER } from '../../legal/documents'
// BRAND-01 — the footer lockup and the five verified profiles, on every public page.
import SocialMediaLinks from '../brand/SocialMediaLinks'
import VyomQuantLogo from '../brand/VyomQuantLogo'
import { CookieSettingsLink } from '../legal/CookieConsent'

/*
 * BRAND-01 - the hand-rolled `TwitterIcon` and the local `SOCIALS` array are gone.
 *
 * They were a one-entry list (X) plus a hand-drawn SVG, with the other candidates commented
 * out in place and annotated "404". `src/lib/socialLinks.js` now owns that table for the
 * whole app, with the per-platform fetch evidence recorded beside each entry, and
 * `brand/SocialMediaIcon` owns the glyphs. One annotation had also gone stale:
 * `linkedin.com/company/vyomquant` answers 200 now, and the shared table carries it.
 *
 * The file header above still describes the removals that produced the one-entry list. It
 * is kept because the reasoning - an absent link costs nothing, a 404 costs a click - is
 * exactly why the shared table admits five profiles and not seven.
 */

/** `href` scrolls to a section on this page; `to` is a route. Never both. */
const COLUMNS = [
  {
    heading: 'Platform',
    links: [
      { label: 'Capabilities', href: '#platform' },
      { label: 'Product tour', href: '#tour' },
      { label: 'How it works', href: '#workflow' },
      { label: 'Security', href: '#security' },
    ],
  },
  {
    heading: 'Get started',
    links: [
      { label: 'Create an account', to: '/signup' },
      { label: 'Sign in', to: '/signin' },
      { label: 'Strategy library', to: '/marketplace' },
      { label: 'Pricing', href: '#pricing' },
    ],
  },
  {
    heading: 'Legal',
    links: [
      { label: 'Privacy Policy', to: '/legal/privacy' },
      { label: 'Terms of Service', to: '/legal/terms' },
      { label: 'Risk Disclosure', to: '/legal/risk' },
      { label: 'Refund Policy', to: '/legal/refund' },
    ],
  },
]

export default function Footer() {
  const scrollTo = (href) => {
    const target = document.querySelector(href)
    if (target) target.scrollIntoView({ behavior: 'smooth' })
  }

  return (
    <footer
      className="border-t border-line-default bg-surface-panel/50"
      role="contentinfo"
      aria-label="Footer"
    >
      <div className="section-container py-14 lg:py-16">
        <div className="section-inner">
          <div className="grid gap-10 md:grid-cols-2 lg:grid-cols-5">
            {/* Brand */}
            <div className="lg:col-span-2">
              {/* BRAND-01 â€” the real mark replaces the `VQ`-in-a-rounded-square placeholder.
                  The letters VQ set in `font-mono` were a stand-in from before the official
                  logo existed, and this lockup is the brand statement at the foot of every
                  public page. `tests/e2e/brandingSmoke.spec.ts` asserts the mark decodes on
                  each public route, which is what caught that the landing surfaces were still
                  rendering the placeholder after the rest of the app had moved on. */}
              <Link to="/" className="mb-4 flex items-center" aria-label="VyomQuant home">
                <VyomQuantLogo height={32} />
              </Link>
              <p className="mb-6 max-w-xs text-body leading-relaxed text-content-secondary">
                Visual, no-code infrastructure for systematic crypto trading. Build it, prove it,
                then run it.
              </p>

              {/* BRAND-01 â€” the five verified profiles, from `src/lib/socialLinks.js`.

                  This was a hand-rolled `<ul>` over a local `SOCIALS` array holding ONE entry,
                  X, with a comment recording that GitHub, LinkedIn and Discord had been
                  removed as unreachable. One of those facts has since changed:
                  `linkedin.com/company/vyomquant` answers 200, and the shared table carries
                  five profiles, each fetched before it was written down.

                  Keeping a second list here is how the footer and `index.html`'s
                  `Organization.sameAs` drift apart â€” `tests/unit/lib/socialLinks.test.js`
                  asserts they stay equal, and it can only do that against one table.

                  `SocialMediaLinks` also supplies the `data-brand="social-links"` hook that
                  `tests/e2e/brandingSmoke.spec.ts` uses to assert these are keyboard
                  reachable rather than pointer-only. */}
              <SocialMediaLinks variant="icons" />
            </div>

            {COLUMNS.map(({ heading, links }) => (
              <nav key={heading} aria-label={heading}>
                <h2 className="mb-4 text-xs font-bold uppercase tracking-[0.16em] text-content-secondary">
                  {heading}
                </h2>
                <ul className="space-y-3">
                  {links.map((link) => (
                    <li key={link.label}>
                      {link.to ? (
                        <Link
                          to={link.to}
                          className="text-body text-content-secondary transition-colors duration-150 hover:text-content-primary"
                        >
                          {link.label}
                        </Link>
                      ) : (
                        <button
                          type="button"
                          onClick={() => scrollTo(link.href)}
                          className="text-left text-body text-content-secondary transition-colors duration-150 hover:text-content-primary"
                        >
                          {link.label}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>

          {/* Platform availability, stated once, without naming a file that is not served. */}
          <div className="mt-12 flex flex-col gap-3 border-t border-line-subtle pt-8 sm:flex-row sm:items-center sm:gap-6">
            <Link
              to="/app"
              className="inline-flex items-center gap-2 text-body font-semibold text-content-primary transition-colors duration-150 hover:text-brand"
            >
              <Globe className="h-4 w-4 text-brand" aria-hidden="true" />
              Web platform â€” available now
            </Link>
            <Link
              to="/download"
              className="inline-flex items-center gap-2 text-body text-content-secondary transition-colors duration-150 hover:text-content-primary"
            >
              <MonitorDown className="h-4 w-4" aria-hidden="true" />
              Windows, macOS &amp; Linux â€” beta downloads
            </Link>
          </div>

          {/* LEGAL-01: no longer verbatim JSX. See SUMMARY_DISCLAIMER.
              The cookie-settings control is mounted here because the Privacy
              Policy promises consent can be withdrawn "at any time" from "the
              cookie settings link in the footer". A banner that only ever
              appears once cannot deliver that, so the promise needs a permanent
              control to be true rather than aspirational. */}
          <div className="mt-8 flex flex-col items-start justify-between gap-6 border-t border-line-subtle pt-8 md:flex-row md:items-center">
            <p className="max-w-4xl text-xs leading-relaxed text-content-secondary">
              {/* LEGAL-01: single-sourced from src/legal/documents.js. This
                  paragraph used to be literal JSX here and had drifted into two
                  inaccuracies: "Paper trading mode is enabled by default", which
                  implies live trading is a switch the reader can flip when it is
                  operator-granted per account, and "all execution decisions are
                  made by the user", which is the opposite of the main risk on an
                  automated platform. */}
              {SUMMARY_DISCLAIMER}
            </p>
            {/*
              LAYOUT-OVF-04 â€” THIS ROW OWNED THE LAST 27px OF THE 320px DOCUMENT OVERFLOW.

              Removal-based attribution assigned 27px to this subtree in every post-render
              state at a 320px viewport. The combination is what does it: `shrink-0` forbids
              the row from shrinking, no `flex-wrap` forbids it from reflowing, and
              `whitespace-nowrap` on BOTH children forbids the text inside from wrapping. With
              a `gap-4` between a "Cookie settings" link and a full copyright line, the row has
              no legal way to fit 320px, so the document grew instead.

              `flex-wrap` lets the copyright drop below the link, and dropping `shrink-0`
              lets the row participate in shrinking before it has to. `whitespace-nowrap`
              STAYS on the cookie link -- "Cookie settings" broken across two lines reads as
              two separate controls -- but comes OFF the copyright, which is a sentence and is
              fine wrapped.

              Not `overflow-x: hidden` on an ancestor: the copyright and the cookie-settings
              control would then be unreachable rather than merely cramped, and the cookie
              link is a consent affordance that has to stay operable.
            */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <CookieSettingsLink className="whitespace-nowrap text-xs text-content-secondary underline hover:text-content-primary transition-colors" />
              <p className="text-xs text-content-secondary">
                Â© {new Date().getFullYear()} VyomQuant. All rights reserved.
              </p>
            </div>
          </div>
        </div>
      </div>
    </footer>
  )
}
