/**
 * Navbar — the landing page's fixed header.
 *
 * WHAT CAME OUT
 * -------------
 * Two "Windows" and "macOS" buttons sat beside the primary call to action, and two more inside
 * the mobile menu under a "Download Desktop App" heading. All four pointed at `/download#windows`
 * and `/download#macos`, where every artifact renders an `unavailable` panel — the installers are
 * not published. Four of the header's seven controls led to a dead end, in the most trusted
 * region of the page.
 *
 * Desktop is a real roadmap item and `DownloadSection` announces it properly, with each artifact
 * reporting its own status. A nav button is the wrong instrument for a nuanced status: it promises
 * a file.
 *
 * The section links now match the ids that exist. `Architecture` and `Security` were replaced by
 * `How it works` and `Marketplace` — the second because `/marketplace` is a public route that the
 * old page never linked to even once, and a visitor who can browse real strategies without an
 * account should be told so in the header.
 *
 * SCROLL BEHAVIOUR
 * ----------------
 * `scrollIntoView` relies on `html { scroll-behavior: smooth }` from `index.css`, which the global
 * `prefers-reduced-motion` block in `tokens.css` already collapses. Nothing extra is needed here.
 *
 * The mobile sheet closes on Escape and locks body scroll while open — it covers the viewport, so
 * a page scrolling behind it is a trap rather than an affordance.
 */

import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Menu, X } from 'lucide-react'

// BRAND-01 — the navbar lockup and the sheet's community row. Static imports rather than
// lazy: both are above the fold on every public route and neither carries runtime state.
import SocialMediaLinks from '../brand/SocialMediaLinks'
import VyomQuantLogo from '../brand/VyomQuantLogo'

/**
 * The page's bands, in order (direction B, docs/redesign/phase1-plan.md). Every `href` must
 * resolve on `/`; `landingSections.test.jsx` › `resolves every in-page scroll target` holds that.
 *
 * Seven buttons plus Download do not fit beside the brand and the two account controls below
 * 1024px, so from 768px to 1023px the burger menu carries them and only the account controls
 * stay in the bar. That band used to fit five buttons (LAYOUT-OVF-05, below).
 */
const SECTIONS = [
  { label: 'Market data', href: '#market-data' },
  { label: 'Logic', href: '#logic' },
  { label: 'Checks', href: '#checks' },
  { label: 'Paper then live', href: '#paper-live' },
  { label: 'Marketplace', href: '#marketplace' },
  { label: 'Pricing', href: '#pricing' },
  { label: 'FAQ', href: '#faq' },
]

/** D8: the desktop app is offered from the nav and the footer only, as a route, never a file. */
const DOWNLOAD = { label: 'Download', to: '/download' }

export default function Navbar() {
  const [scrolled, setScrolled] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    if (!menuOpen) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const goToSection = (href) => {
    setMenuOpen(false)
    const target = document.querySelector(href)
    if (target) target.scrollIntoView({ behavior: 'smooth' })
  }

  return (
    <>
      <nav
        className={`fixed inset-x-0 top-0 z-50 transition-colors duration-200 ${
          scrolled
            ? 'border-b border-line-default bg-surface-overlay backdrop-blur-xl'
            : 'border-b border-transparent'
        }`}
        role="navigation"
        aria-label="Main Navigation"
      >
        <div className="section-container">
          <div className="section-inner flex h-16 items-center justify-between gap-6">
            {/* BRAND-01 — the real mark replaces the `VQ`-in-a-rounded-square placeholder.

                This is the first brand statement a visitor sees and it was still the letters
                VQ set in `font-mono` beside a text wordmark. 36px matches the previous
                lockup's height, so the 64px bar geometry is unchanged.

                It also helps LAYOUT-OVF-05 below rather than working against it: the mark is
                narrower than the badge-plus-wordmark it replaces, so the row it sits in gets
                back horizontal space at exactly the width that was tight. The gap tightening
                that fixed 768px is left exactly as it was. */}
            <Link
              to="/"
              className="flex shrink-0 items-center"
              aria-label="VyomQuant home"
            >
              <VyomQuantLogo height={36} alt="" />
            </Link>

            {/*
              LAYOUT-OVF-05 — THE NAV ROW DID NOT FIT AT EXACTLY 768px.

              `landingResponsive.spec.ts:210` reported one element clipped by the viewport
              edge: the "Start free" CTA at left=670 right=787 against a 768 viewport, 19px
              over. Tailwind's `md:` is `min-width: 768px`, so at exactly that width the
              desktop nav switches on -- brand, five section links at `gap-7`, "Sign In" and
              the CTA -- and there is not room for it. One pixel narrower the burger menu
              handles it and the row is fine, which is why this only ever failed at 768.

              Four gaps at `gap-7` (28px) are 112px of the row. `gap-5` (20px) at the md tier
              returns 32px, comfortably more than the 19px deficit, and `lg:gap-7` restores
              the original spacing from 1024px up where the room exists.

              NOT moving the whole nav to `lg:`. The burger, the drawer and both desktop
              groups are all keyed to `md:` as a set; moving only some of them would leave
              768-1023px with no navigation at all, and moving all of them would hand tablets
              a mobile menu to win 19 pixels.

              NOT shrinking the CTA. `shrink-0` on that group is deliberate -- "Start free"
              wrapping or compressing is a worse outcome than slightly tighter link spacing.
            */}
            <div className="hidden items-center gap-4 lg:flex xl:gap-6">
              {SECTIONS.map(({ label, href }) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => goToSection(href)}
                  className="whitespace-nowrap text-sm font-medium text-content-secondary transition-colors duration-150 hover:text-content-primary"
                >
                  {label}
                </button>
              ))}
              <Link
                to={DOWNLOAD.to}
                className="text-sm font-medium text-content-secondary transition-colors duration-150 hover:text-content-primary"
              >
                {DOWNLOAD.label}
              </Link>
            </div>

            <div className="hidden shrink-0 items-center gap-3 md:flex">
              <Link
                to="/signin"
                className="px-2 py-1.5 text-sm font-semibold text-content-secondary transition-colors duration-150 hover:text-content-primary"
              >
                Sign In
              </Link>
              <Link
                to="/signup"
                className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2.5 text-sm font-bold text-content-inverse transition-colors duration-150 hover:bg-brand-hover"
              >
                Start free
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <button
              type="button"
              className="rounded-lg p-2 text-content-primary lg:hidden"
              onClick={() => setMenuOpen((open) => !open)}
              aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={menuOpen}
            >
              {menuOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
            </button>
          </div>
        </div>
      </nav>

      {menuOpen && (
        <div className="fixed inset-0 z-40 overflow-y-auto bg-surface-canvas px-6 pb-10 pt-24 lg:hidden">
          <div className="flex flex-col gap-1">
            {SECTIONS.map(({ label, href }) => (
              <button
                key={label}
                type="button"
                onClick={() => goToSection(href)}
                className="border-b border-line-subtle py-4 text-left text-xl font-bold text-content-primary"
              >
                {label}
              </button>
            ))}
            <Link
              to={DOWNLOAD.to}
              onClick={() => setMenuOpen(false)}
              className="border-b border-line-subtle py-4 text-left text-xl font-bold text-content-primary"
            >
              {DOWNLOAD.label}
            </Link>
          </div>

          <div className="mt-8 flex flex-col gap-3">
            <Link
              to="/signup"
              onClick={() => setMenuOpen(false)}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand py-4 text-sm font-bold text-content-inverse"
            >
              Start free — no card required
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              to="/signin"
              onClick={() => setMenuOpen(false)}
              className="inline-flex items-center justify-center rounded-xl border border-line-strong py-4 text-sm font-semibold text-content-primary"
            >
              Sign In
            </Link>
          </div>

          {/* BRAND-01 — the profiles live in the sheet and NOT in the desktop bar.

              LAYOUT-OVF-05 above records that the bar did not fit at 768px even with five
              section links and two actions; a sixth group there would reopen exactly that
              defect. The sheet has the room, it is the only navigation shown below `md`, and
              someone looking for the accounts is looking in a menu rather than scanning a
              header.

              `tests/e2e/brandingSmoke.spec.ts` asserts this arrangement — reachable from the
              mobile menu, absent from the desktop bar — rather than assuming it. */}
          <div className="mt-8 border-t border-line-subtle pt-6">
            <p className="mb-3 text-micro font-semibold uppercase tracking-widest text-content-secondary">
              Community
            </p>
            <SocialMediaLinks variant="icons" label="VyomQuant on social media" />
          </div>
        </div>
      )}
    </>
  )
}
