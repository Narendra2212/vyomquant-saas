/**
 * LandingPage — the public surface at `/`.
 *
 * PHASE 1A OF THE REDESIGN (docs/redesign/phase1-plan.md, IDENTITY.md D11)
 * -----------------------------------------------------------------------
 * The page follows one strategy graph. The hero shows it whole; chapters 2 to 5 each open on a
 * still crop of its lanes and explain one part: where prices come from, the blocks, the checks,
 * and the paper-then-live sequence. Everything those chapters say was already on the page in
 * `ProofStrip`, `TrustSection`, `ProductTour`, `WorkflowSection` and `HowItWorks`, and moved word
 * for word (`docs/redesign/inventory/landing.md` maps every line). The first four files were then
 * deleted, having no importers left; `HowItWorks.jsx` became chapter 5.
 *
 * Earlier history (sections removed for false claims: `ModernTradingSection`'s TWAP, Iceberg and
 * FIX; `Waitlist`; `FounderSection`) is in git, and the assertions that keep those claims off the
 * page are in `tests/unit/landing/landingSections.test.jsx`.
 *
 * `Pricing` is carried over untouched. Its INR tiers match
 * `backend_app/core/subscription_engine.py` and
 * `tests/unit/landing_page_pricing_crash_regression.test.jsx` pins them.
 *
 * `main` with `id="main-content"` gives the page a single landmark and a skip target.
 */

import React, { useEffect } from 'react'

import { useTheme } from '../../design/theme'

import Navbar from './Navbar'
import Hero from './Hero'
import ChapterMarketData from './ChapterMarketData'
import ChapterLogic from './ChapterLogic'
import ChapterChecks from './ChapterChecks'
import HowItWorks from './HowItWorks'
import MarketplaceSection from './MarketplaceSection'
import CreatorSection from './CreatorSection'
import SecuritySection from './SecuritySection'
import DownloadSection from './DownloadSection'
import Pricing from './Pricing'
import FAQ from './FAQ'
import FinalCTA from './FinalCTA'
import Footer from './Footer'

/**
 * Eleven bands (docs/redesign/inventory/landing.md, "Target structure"). The hero's graph is the
 * outline: chapters 2 to 5 follow its lanes from market data to the order, then the marketplace,
 * then the safety, availability, price and question bands that keep their own place.
 */
export default function LandingPage() {
  // IDENTITY.md D2: `/` opens dark for a visitor with no saved choice, and leaving it hands the
  // theme back to the system preference. `public/theme-boot.js` covers a full load; this covers
  // arriving or leaving through the router.
  const { syncToRoute } = useTheme()
  useEffect(() => {
    syncToRoute()
    return () => syncToRoute()
  }, [syncToRoute])

  return (
    <div className="min-h-screen bg-surface-canvas">
      <Navbar />
      <main id="main-content">
        <Hero />
        <ChapterMarketData />
        <ChapterLogic />
        <ChapterChecks />
        {/* Chapter 5, "Paper, then live": the one sequence, with every plan gate. */}
        <HowItWorks />
        {/* Chapter 6: Discover → Subscribe → Deploy, then the creator's side of the same market. */}
        <MarketplaceSection />
        <CreatorSection />
        <SecuritySection />
        {/* Availability. Kept whole on `/` for now: `/download` does not yet carry every install
            warning and checksum line this band does (phase1-plan.md Q2), so moving it would
            drop safety text. */}
        <DownloadSection />
        <Pricing />
        <FAQ />
        <FinalCTA />
      </main>
      <Footer />
    </div>
  )
}
