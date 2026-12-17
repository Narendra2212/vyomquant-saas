/**
 * `ds/PageHeader` â€” vyomquant-ui-redesign task 6.23.
 * Requirements 1.2, 2.2, 18.4. design.md Â§5.1, Â§6.2.
 *
 * The load-bearing assertion is the first block: the reserved height does not move for
 * any combination of `subtitle` and `meta`, which is what stops a route change shifting
 * the content region (Requirement 2.2). Property P2 asserts the same invariant across
 * generated route sequences.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import {
  PAGE_HEADER_HEIGHT_PX,
  PAGE_HEADER_SECONDARY_HEIGHT_PX,
  PageHeader,
} from '../../../src/components/ds/PageHeader';

const header = () => document.querySelector('[data-ds="page-header"]');

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** The four content combinations design.md Â§5.1's "whether or not" clause names. */
const CONTENT_COMBINATIONS = Object.freeze([
  ['neither subtitle nor meta', {}],
  ['a subtitle only', { subtitle: 'Live account Â· Binance' }],
  ['meta only', { meta: 'Updated 12:04:31 UTC' }],
  ['both a subtitle and meta', { subtitle: 'Live account Â· Binance', meta: 'Updated 12:04:31' }],
]);

describe('PageHeader: the reserved block is the same height whatever it holds', () => {
  it.each(CONTENT_COMBINATIONS)('reserves 64px with %s', (_name, props) => {
    render(<PageHeader title="Portfolio" {...props} />);
    expect(header().style.height).toBe(`${PAGE_HEADER_HEIGHT_PX}px`);
    expect(PAGE_HEADER_HEIGHT_PX).toBe(64);
  });

  it('never shrinks in a flex column, so a short (zoomed-in) viewport cannot collapse it', () => {
    // Every page renders this as the first child of a `flex-col` scroll container, and
    // `overflow: hidden` lets a flex item shrink below its height. Without `flex-shrink: 0`
    // a 960x600 viewport (150% zoom on 1440x900) squeezed it to 0px and the title vanished.
    render(<PageHeader title="Portfolio" />);
    expect(header().style.flexShrink).toBe('0');
    expect(header().style.height).toBe('64px');
  });

  it('reserves the same 64px with a breadcrumb, an environment badge and actions', () => {
    render(
      <MemoryRouter>
        <PageHeader
          title="RSI Reversion"
          subtitle="4h Â· BTCUSDT"
          environment="LIVE"
          breadcrumb={[{ label: 'Strategies', to: '/app/strategies' }, { label: 'RSI Reversion' }]}
          actions={<button type="button">Deploy</button>}
          meta="Updated 12:04:31 UTC"
        />
      </MemoryRouter>,
    );
    expect(header().style.height).toBe('64px');
  });

  it('counts padding inside the reserved height, not on top of it', () => {
    render(<PageHeader title="Portfolio" />);
    expect(header().style.boxSizing).toBe('border-box');
  });

  it('clips an oversized action cluster rather than growing', () => {
    // The one thing the layout cannot control is a caller's own node, so the height is
    // held by `overflow` as well as by arrangement.
    render(<PageHeader title="Portfolio" actions={<div style={{ height: 200 }} />} />);
    expect(header().style.overflow).toBe('hidden');
    expect(header().style.height).toBe('64px');
  });

  it('cannot have its height undone by a className or a style prop', () => {
    render(
      <PageHeader title="Portfolio" className="h-auto" style={{ height: '200px', marginTop: '8px' }} />,
    );
    expect(header().style.height).toBe('64px');
    // A caller's other style properties still survive â€” only the geometry is pinned.
    expect(header().style.marginTop).toBe('8px');
    expect(header().className).toContain('h-auto');
  });
});

describe('PageHeader: the title', () => {
  it('renders the page heading as the one h1, at the page type token', () => {
    render(<PageHeader title="Trade History" />);
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toBe('Trade History');
    expect(heading.tagName).toBe('H1');
    expect(heading.className).toContain('text-page');
    expect(document.querySelectorAll('h1').length).toBe(1);
  });

  it('throws in development when the title is missing', () => {
    expect(() => render(<PageHeader />)).toThrow(/`title` is required/);
    expect(() => render(<PageHeader title="   " />)).toThrow(/`title` is required/);
  });

  it('renders no empty heading in production, and keeps the reserved height', () => {
    vi.stubEnv('DEV', false);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<PageHeader />);
    expect(document.querySelector('h1')).toBeNull();
    expect(header().style.height).toBe('64px');
    expect(spy).toHaveBeenCalled();
  });
});

describe('PageHeader: the breadcrumb', () => {
  const trail = [
    { label: 'Strategies', to: '/app/strategies' },
    { label: 'RSI Reversion' },
  ];

  it('links every entry but the last, which is the current page', () => {
    render(
      <MemoryRouter>
        <PageHeader title="Strategy" breadcrumb={trail} />
      </MemoryRouter>,
    );
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(nav).toBeTruthy();

    const link = screen.getByRole('link', { name: 'Strategies' });
    expect(link.getAttribute('href')).toBe('/app/strategies');

    const current = screen.getByText('RSI Reversion');
    expect(current.getAttribute('aria-current')).toBe('page');
    expect(current.tagName).not.toBe('A');
  });

  it('never links the last entry even when it carries a route', () => {
    render(
      <MemoryRouter>
        <PageHeader
          title="Strategy"
          breadcrumb={[{ label: 'Strategies', to: '/app/strategies' }, { label: 'RSI', to: '/app/x' }]}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('link', { name: 'RSI' })).toBeNull();
  });

  it('renders outside a router without failing', () => {
    // A primitive that hard-fails without a router cannot be rendered in isolation.
    render(<PageHeader title="Strategy" breadcrumb={trail} />);
    expect(screen.getByRole('link', { name: 'Strategies' }).getAttribute('href')).toBe(
      '/app/strategies',
    );
  });

  it('drops an entry whose label has not arrived rather than inventing one', () => {
    render(
      <MemoryRouter>
        <PageHeader
          title="Strategy"
          breadcrumb={[{ label: 'Strategies', to: '/app/strategies' }, { label: undefined }]}
        />
      </MemoryRouter>,
    );
    expect(screen.getAllByRole('listitem').length).toBe(1);
    // The surviving entry becomes the current page and stops being a link.
    expect(screen.queryByRole('link', { name: 'Strategies' })).toBeNull();
    expect(screen.getByText('Strategies').getAttribute('aria-current')).toBe('page');
  });

  it('renders no navigation region at all when there is no trail', () => {
    render(<PageHeader title="Portfolio" />);
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});

describe('PageHeader: the environment badge', () => {
  it('renders the badge inline for a named environment', () => {
    render(<PageHeader title="Live Trading" environment="LIVE" />);
    const badge = document.querySelector('[data-environment]');
    expect(badge.getAttribute('data-environment')).toBe('LIVE');
    expect(badge.getAttribute('data-environment-variant')).toBe('chip');
  });

  it('distinguishes an omitted environment from a null one', () => {
    // Omitted: this page is not about one environment, so there is nothing to badge.
    const { unmount } = render(<PageHeader title="Marketplace" />);
    expect(document.querySelector('[data-environment]')).toBeNull();
    unmount();

    // `null`: the server did not report one, which is a state and not an absence.
    render(<PageHeader title="Portfolio" environment={null} />);
    expect(document.querySelector('[data-environment]').getAttribute('data-environment')).toBe(
      'UNCONFIRMED',
    );
  });
});

describe('PageHeader: the right-hand cluster', () => {
  it('renders actions and meta', () => {
    render(
      <PageHeader
        title="Portfolio"
        actions={<button type="button">Refresh</button>}
        meta={<span>Updated 12:04:31 UTC</span>}
      />,
    );
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
    expect(screen.getByText('Updated 12:04:31 UTC')).toBeTruthy();
  });
});


// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// Requirement 2.2, as amended â€” the mobile secondary row (MOBILE-RO-02)
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

describe('PageHeader: the mobile secondary row', () => {
  const secondaryOf = (container) => container.querySelector('[data-ds="page-header-secondary"]');

  it('reserves its height whether or not it has content', () => {
    // THE ASSERTION THE WHOLE AMENDMENT RESTS ON. `App.jsx`'s `ShellRouteFallback` renders
    // `<PageHeader title={â€¦} />` with no `secondary`; the resolved page may render one with
    // it. If the row's PRESENCE or HEIGHT depended on content, those two would differ by
    // 40px and every mobile route transition would shift â€” the exact defect Requirement 2.2
    // exists to prevent, reintroduced by the fix for it.
    const bare = render(<PageHeader title="Dashboard" />);
    const withContent = render(<PageHeader title="Dashboard" secondary={<span>Updated 12:04</span>} />);

    const a = secondaryOf(bare.container);
    const b = secondaryOf(withContent.container);

    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a.style.height).toBe(`${PAGE_HEADER_SECONDARY_HEIGHT_PX}px`);
    expect(b.style.height).toBe(a.style.height);
    expect(b.style.boxSizing).toBe(a.style.boxSizing);
    expect(b.style.overflow).toBe(a.style.overflow);
  });

  it('matches the ShellRouteFallback geometry exactly, prop-for-prop', () => {
    // `ShellRouteFallback` renders ONLY a title. Asserting against that exact call rather
    // than a hand-copied number is what stops the two drifting: there is no second constant
    // to keep in sync.
    const fallback = render(<PageHeader title="Trade History" />);
    const resolved = render(
      <PageHeader
        title="Trade History"
        subtitle="Recent fills"
        meta={<span>128 fills</span>}
        secondary={<span>Updated 12:04 UTC</span>}
        environment="paper"
      />,
    );

    expect(secondaryOf(fallback.container).style.height)
      .toBe(secondaryOf(resolved.container).style.height);

    // And the PRIMARY block is still exactly 64px in both, unchanged by the amendment.
    expect(fallback.container.querySelector('[data-ds="page-header"]').style.height)
      .toBe(`${PAGE_HEADER_HEIGHT_PX}px`);
    expect(resolved.container.querySelector('[data-ds="page-header"]').style.height)
      .toBe(`${PAGE_HEADER_HEIGHT_PX}px`);
  });

  it('is hidden from tablet width upward, so desktop and tablet are unchanged', () => {
    // `md:hidden` â€” Tailwind's `md` is 768px, which is `token.breakpoint.tablet` and the
    // same floor `shell/ResponsiveGate` uses for the read-only tier.
    const { container } = render(<PageHeader title="Dashboard" secondary={<span>x</span>} />);
    /*
     * MOBILE-RO-05. This asserted `md:hidden` and now asserts `lg:hidden`. A deliberate
     * amendment, not a test bent to fit the code.
     *
     * At `md:` the row vanished at exactly 768px while the page's controls moved back into
     * the 64px primary row, and they do not fit there until about 820px. The measured result
     * was the LIVE badge drawn on top of the environment chip group across that 52px band,
     * caught only once the fixture matrix's probe was widened from the `<h1>` to every
     * header leaf.
     *
     * The property this case protects is unchanged: the row must not exist at widths with
     * room for the controls on one line. Only the width where that becomes true has moved.
     */
    expect(secondaryOf(container).className).toContain('lg:hidden');
    expect(secondaryOf(container).className).not.toContain('md:hidden');
  });

  it('keeps the title and environment badge in the PRIMARY row, not the secondary one', () => {
    // The product decision: title and trading environment stay in the fixed block. A trader
    // must not have to read a second row to learn whether this is live money.
    const { container } = render(
      <PageHeader title="Live Trading" environment="live" secondary={<span>ctx</span>} />,
    );
    expect(container.querySelector('[data-ds="page-header"] h1').textContent).toBe('Live Trading');
    expect(secondaryOf(container).querySelector('h1')).toBeNull();
  });

  it('does not duplicate meta or actions into the secondary row', () => {
    // An earlier draft re-rendered `meta` here. `standing-prose` counts RENDERED text via
    // `textContent`, which includes `display:none` subtrees, so the duplicate counted twice
    // and pushed three pages over budgets under an active reduction ratchet. `actions` was
    // never duplicated because React mounts a `display:none` subtree regardless, and two
    // live instances of a request-issuing control is not a cosmetic risk.
    const { container } = render(
      <PageHeader
        title="Portfolio"
        meta={<span>Updated 12:04:31 UTC</span>}
        actions={<button type="button">Refresh</button>}
      />,
    );
    expect(screen.getAllByText('Updated 12:04:31 UTC')).toHaveLength(1);
    expect(container.querySelectorAll('button')).toHaveLength(1);
    expect(secondaryOf(container).textContent).toBe('');
  });

  /*
   * MOBILE-RO-03. This case previously asserted `truncate`, and the change is a deliberate
   * contract amendment rather than a test bent to fit the code.
   *
   * The row now hosts a CONTROL as well as a value — the Dashboard's environment and
   * equity-period selectors move here below `md` — and an ellipsis is the wrong failure for
   * a control. A truncated chip group is one a trader cannot reach; a scrolled one is one
   * they must scroll to. The property the row actually has to keep is that a long value
   * must not widen the DOCUMENT, and `overflow-x-auto` keeps that just as `truncate` did:
   * both contain the overflow inside this box.
   *
   * The reserved HEIGHT is what the route-transition contract depends on, and that is
   * asserted separately and is unchanged.
   */
  it('contains a long secondary value inside its own box rather than widening the document', () => {
    const { container } = render(
      <PageHeader title="Signal Trace" secondary={<span>{'x'.repeat(400)}</span>} />,
    );
    const cell = secondaryOf(container).firstElementChild;
    // Scrolls rather than truncating, so a control placed here stays reachable.
    expect(cell.className).toContain('overflow-x-auto');
    expect(cell.className).not.toContain('truncate');
    // Still cannot push the row — and therefore the page — sideways.
    expect(cell.className).toContain('min-w-0');
    expect(secondaryOf(container).style.overflow).toBe('hidden');
  });
});
