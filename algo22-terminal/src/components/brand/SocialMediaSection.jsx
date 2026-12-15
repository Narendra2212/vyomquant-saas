/**
 * brand/SocialMediaSection.jsx — the landing page's community block.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT IT CLAIMS, AND WHAT IT DELIBERATELY DOES NOT
 * ═══════════════════════════════════════════════════════════════════════════
 * `components/landing/LandingPage.jsx` records that three sections were deleted from this page
 * for making claims the product could not support, and `Hero.jsx` records a fabricated Sharpe
 * ratio that went the same way. A "community" section is the easiest place on a marketing page
 * to reintroduce that defect: follower counts, member numbers, "join 10,000 traders".
 *
 * **There is not a single figure in this section.** No follower count, no subscriber count, no
 * member total, no "active community" claim. This repository contains no such number and none
 * of the five platforms exposes one that could be read honestly at build time. What the copy
 * says is what the accounts actually publish — updates, educational posts, announcements — and
 * each destination is one that was fetched and resolved (see `lib/socialLinks.js` for the
 * per-platform evidence).
 *
 * The subtitle is the brief's, kept close to verbatim because it describes the accounts
 * accurately: the LinkedIn page's recent posts are about paper trading and Signal Trace, and
 * the X bio reads "AI-Powered Crypto Algorithmic Trading Platform | Analytics • Automation •
 * Strategy Deployment".
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHERE IT SITS, AND WHY NOT HIGHER
 * ═══════════════════════════════════════════════════════════════════════════
 * Between `FAQ` and `FinalCTA`. `LandingPage.jsx` sets the page's logic out: "Pricing sits
 * after every claim it has to justify, and the FAQ absorbs the objections that survive
 * pricing." A follow prompt is the lowest-commitment action on the page, so it belongs after
 * the highest-commitment one has been offered and before the closing call to action — a visitor
 * who has read to the FAQ and is not going to sign up today is exactly the one worth keeping in
 * contact with. Putting it any higher would make it compete with `Hero`'s single primary
 * action, which is the six-CTA defect that hero was rebuilt to remove.
 *
 * `id="community"` matches the anchor `Navbar` and `Footer` scroll to, and
 * `tests/unit/landing/landingSections.test.jsx` asserts every in-page target resolves to a real
 * element — a footer link to a section that does not exist is the inert control that test was
 * written for.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * IT REMOVES ITSELF RATHER THAN RENDERING AN EMPTY HEADING
 * ═══════════════════════════════════════════════════════════════════════════
 * `socialProfiles()` filters on `verified`. With none verified this returns `null`, so there is
 * no "Join the VyomQuant Community" heading over an empty box — the failure
 * `landingSections.test.jsx` exists to catch, described in its header as "a section that MOUNTS
 * SUCCESSFULLY AND RENDERS NOTHING".
 */

import { socialProfiles } from '../../lib/socialLinks'

import ShareLinks from './ShareLinks'
import SocialMediaLinks from './SocialMediaLinks'
import VyomQuantLogo from './VyomQuantLogo'

const HEADING = 'Join the VyomQuant Community'
const SUBTITLE =
  'Connect with our community for algorithmic trading insights, platform updates, educational '
  + 'content and product announcements.'

export default function SocialMediaSection() {
  if (socialProfiles().length === 0) return null

  return (
    <section
      id="community"
      className="border-t border-line-default bg-surface-canvas py-20 lg:py-24"
      aria-labelledby="community-heading"
    >
      <div className="section-container">
        <div className="section-inner">
          <div className="mx-auto max-w-3xl text-center">
            {/* The mark, not a generic `Users` glyph. This is the one section on the page whose
                subject IS the brand's own presence, so the brand is what heads it. */}
            <VyomQuantLogo height={56} className="mb-6" alt="" />
            <h2
              id="community-heading"
              className="text-3xl font-black tracking-tight text-content-primary sm:text-4xl"
            >
              {HEADING}
            </h2>
            <p className="mx-auto mt-4 max-w-2xl text-lg leading-relaxed text-content-secondary">
              {SUBTITLE}
            </p>
          </div>

          {/* `label` repeats the visible heading rather than inventing a second name for the
              same list, so the `<ul>`'s accessible name and the `<h2>` above it agree. */}
          <SocialMediaLinks
            variant="list"
            label={HEADING}
            className="mx-auto mt-10 max-w-4xl"
          />

          <div className="mt-10 flex justify-center border-t border-line-subtle pt-8">
            <ShareLinks />
          </div>
        </div>
      </div>
    </section>
  )
}
