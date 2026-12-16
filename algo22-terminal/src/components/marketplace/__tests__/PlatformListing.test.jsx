/**
 * PlatformListing.test.jsx — migration 092: the "Platform listed" badge follows the server's
 * `listing_source`, and the disclosures panel renders only what the server published.
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  ListingDisclosures,
  PlatformListedBadge,
  disclosureRows,
} from '../PlatformListing';

describe('PlatformListedBadge', () => {
  it('marks a platform listing', () => {
    render(<PlatformListedBadge listing={{ listing_source: 'platform' }} />);
    expect(screen.getByText('Platform listed')).toBeTruthy();
  });

  it('renders nothing for a creator listing, even one whose alias is VyomQuant', () => {
    const { container } = render(
      <PlatformListedBadge listing={{ listing_source: 'creator', creator_alias: 'VyomQuant' }} />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing when the server sent no source', () => {
    const { container } = render(<PlatformListedBadge listing={{}} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('ListingDisclosures', () => {
  const published = {
    supported_pairs: ['BTC/USDT'],
    supported_exchanges: ['binance'],
    min_recommended_capital: '100',
    max_recommended_capital: null,
    capital_currency: 'USD',
    declared_max_drawdown_pct: '7.125',
    risk_classification: 'moderate',
    max_leverage: '1',
    leverage_disclosure: 'Spot only.',
    strategy_limitations: 'Loses in sideways markets.',
    investor_disclosures: 'Backtest results, not live trading.',
  };

  it('renders every published field', () => {
    render(<ListingDisclosures disclosures={published} />);
    expect(screen.getByText('BTC/USDT')).toBeTruthy();
    expect(screen.getByText('Binance')).toBeTruthy();
    expect(screen.getByText('From 100 USD')).toBeTruthy();
    expect(screen.getByText('7.13%')).toBeTruthy();
    expect(screen.getByText('Moderate')).toBeTruthy();
    expect(screen.getByText('1x')).toBeTruthy();
    expect(screen.getByText('Loses in sideways markets.')).toBeTruthy();
    expect(screen.getByText('Backtest results, not live trading.')).toBeTruthy();
  });

  it('omits absent fields instead of filling them in', () => {
    expect(disclosureRows({ supported_pairs: ['ETH/USDT'] })).toEqual([['Trading pairs', 'ETH/USDT']]);
    expect(disclosureRows({ risk_classification: 'unknown-class' })).toEqual([]);
  });

  it('renders nothing when there are no disclosures', () => {
    const { container } = render(<ListingDisclosures disclosures={null} />);
    expect(container.innerHTML).toBe('');
  });
});
