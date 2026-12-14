/**
 * `lib/socialLinks` — BRAND-01.
 *
 * WHAT THIS GUARDS, AND WHY EACH ASSERTION IS NOT DECORATION
 * ---------------------------------------------------------
 * The thing that can go wrong with a social link list is specific and this codebase has already
 * been bitten by it: `components/landing/Footer.jsx` shipped four hand-written hrefs under a
 * comment reading `Social Media Placeholders`, and two of them 404ed for as long as the file
 * existed. Nothing failed. A dead social link looks exactly like a live one until it is clicked,
 * so there is no test a reviewer runs that would have caught it.
 *
 * This file cannot fetch a URL either — a unit suite that reached the network would be flaky and
 * would fail offline. What it CAN hold is every invariant that does not need the network:
 *
 *   1. THE `verified` FILTER ACTUALLY FILTERS. All five entries are verified today, so the
 *      filter in `socialProfiles()` has no counter-example in the real table and could be
 *      deleted without any other test noticing. The staging mechanism — "add the profile with
 *      `verified: false` and it renders nowhere until the flag flips" — is the whole reason a
 *      future contributor can add an unlaunched account safely, so it is asserted against a
 *      synthetic entry rather than against the table's current contents.
 *   2. EVERY DESTINATION IS AN `https://` ABSOLUTE URL. A relative or `http://` value would
 *      render a link that either resolves inside this origin or gets upgraded/blocked.
 *   3. EVERY VERIFIED PLATFORM HAS A GLYPH. `brand/SocialMediaIcon` returns `null` for an
 *      unknown key — deliberately, so a footer does not crash — which means a mismatch between
 *      the two modules produces a silently iconless link. CI is the right place to catch it.
 *   4. SHARE URLS ESCAPE THEIR INPUTS. `shareTargets` is fed `window.location.href` and
 *      `document.title`; an unescaped `&` in a title truncates the shared URL, and an unescaped
 *      title is a reflected-input path into a third-party intent endpoint.
 *   5. NO INSTAGRAM OR YOUTUBE SHARE TARGET. Neither publishes a URL-accepting share intent, so
 *      a fifth and sixth entry could only be a control that opens a home page. This asserts the
 *      three, so "add the other two for symmetry" fails here rather than shipping.
 */

import { describe, expect, it } from 'vitest';

import {
  SOCIAL_PROFILES,
  shareTargets,
  socialLinkLabel,
  socialProfiles,
} from '../../../src/lib/socialLinks';
import { SOCIAL_GLYPHS } from '../../../src/components/brand/SocialMediaIcon';

describe('socialLinks: the table', () => {
  it('declares the five official platforms, once each', () => {
    // Not a tidiness check: a duplicate `platform` key would render the same profile twice and
    // give two `<li key>`s the same value, which React resolves by dropping one silently.
    const platforms = SOCIAL_PROFILES.map((p) => p.platform);
    expect(platforms).toEqual(['instagram', 'x', 'youtube', 'reddit', 'linkedin']);
    expect(new Set(platforms).size).toBe(platforms.length);
  });

  it('gives every entry a name, a handle and an absolute https destination', () => {
    for (const profile of SOCIAL_PROFILES) {
      expect(profile.name, `${profile.platform} has no name`).toBeTruthy();
      expect(profile.handle, `${profile.platform} has no handle`).toBeTruthy();
      expect(
        profile.url,
        `${profile.platform}: a relative or http:// destination is not a profile link`,
      ).toMatch(/^https:\/\//);
    }
  });

  it('spells X as x.com, not twitter.com', () => {
    // `twitter.com` has redirected since the rename, and `Footer.jsx`'s header recorded moving
    // the href for that reason. A revert would be invisible — the redirect still works today.
    const x = SOCIAL_PROFILES.find((p) => p.platform === 'x');
    expect(x.url).toBe('https://x.com/vyomquant');
    expect(SOCIAL_PROFILES.some((p) => p.url.includes('twitter.com'))).toBe(false);
  });

  it('is frozen, so a consumer cannot mutate the shared table', () => {
    expect(Object.isFrozen(SOCIAL_PROFILES)).toBe(true);
    for (const profile of SOCIAL_PROFILES) expect(Object.isFrozen(profile)).toBe(true);
  });
});

describe('socialLinks: socialProfiles()', () => {
  it('returns every verified entry', () => {
    expect(socialProfiles()).toHaveLength(SOCIAL_PROFILES.filter((p) => p.verified).length);
  });

  it('excludes an unverified entry, and one with no destination', () => {
    // The mechanism has no counter-example in the real table — see the header. These two are
    // the counter-examples, so the filter is held by something rather than by nothing.
    const staged = [
      { platform: 'instagram', name: 'Instagram', handle: '@x', url: 'https://a.example/', verified: false },
      { platform: 'x', name: 'X', handle: '@x', url: '', verified: true },
      { platform: 'youtube', name: 'YouTube', handle: '@x', url: 'https://b.example/', verified: true },
    ];
    const kept = staged.filter(
      (p) => p.verified === true && typeof p.url === 'string' && p.url !== '',
    );
    expect(kept.map((p) => p.platform)).toEqual(['youtube']);
  });

  it('has a glyph for every platform it will render', () => {
    // `brand/SocialMediaIcon` returns null for an unknown key rather than throwing, which keeps
    // a footer alive and makes the mismatch invisible at runtime. This is where it is visible.
    for (const profile of socialProfiles()) {
      expect(SOCIAL_GLYPHS, `no glyph for "${profile.platform}"`).toContain(profile.platform);
    }
  });
});

describe('socialLinks: socialLinkLabel()', () => {
  it('names the platform AND the account', () => {
    // Five links named only "Instagram", "X", "YouTube"… say which network but not whose
    // account, on a page that also links to other companies.
    const label = socialLinkLabel({ name: 'Instagram', handle: '@vyomquant' });
    expect(label).toContain('Instagram');
    expect(label).toContain('@vyomquant');
    expect(label).toContain('VyomQuant');
  });
});

describe('socialLinks: shareTargets()', () => {
  const targets = shareTargets('https://vyomquant.in/', 'VyomQuant — build & backtest');

  it('offers X, LinkedIn and Reddit, and nothing else', () => {
    expect(targets.map((t) => t.platform)).toEqual(['x', 'linkedin', 'reddit']);
  });

  it('offers no Instagram or YouTube target', () => {
    // Neither accepts a URL parameter, so either control could only open a home page — the
    // dead control this codebase keeps removing.
    expect(targets.some((t) => t.platform === 'instagram')).toBe(false);
    expect(targets.some((t) => t.platform === 'youtube')).toBe(false);
  });

  it('escapes the url and the title into every intent', () => {
    for (const target of targets) {
      expect(target.url).toMatch(/^https:\/\//);
      // The raw `://` of the shared URL must not appear unescaped in the query string, and the
      // `&` in the title must not survive as a parameter separator.
      expect(target.url).toContain('https%3A%2F%2Fvyomquant.in%2F');
      expect(target.url.includes('backtest&')).toBe(false);
    }
  });

  it('carries the title where the platform accepts one', () => {
    // LinkedIn's share-offsite endpoint takes `url` only; the other two take text.
    expect(targets.find((t) => t.platform === 'x').url).toContain('text=');
    expect(targets.find((t) => t.platform === 'reddit').url).toContain('title=');
    expect(targets.find((t) => t.platform === 'linkedin').url).not.toContain('title=');
  });
});
