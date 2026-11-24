/**
 * PriceEvidence.test.jsx — PRICE-FWD-01: the "why this range" panel shows the server's
 * breakdown and never recomputes it.
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PriceEvidence } from '../CreatorMarketplacePanel';

const rule = { min_closed_trades: 10, min_span_days: 7 };

describe('PriceEvidence', () => {
  it('explains a backtest-only range and what each forward track still needs', () => {
    render(
      <PriceEvidence
        breakdown={{
          backtest_quality: 62,
          forward_quality: null,
          quality: 62,
          evidence_tier: 'backtest',
          forward_weight_pct: 0,
          maximum_ratio_pct: 150,
          establish_rule: rule,
          tracks: {
            paper: { fills: 8, closed_trades: 4, win_rate_pct: '50', profit_factor: '1.4', span_days: '3.5', established: false, trades_needed: 6, days_needed: '3.5', quality: null },
            testnet: { fills: 0, closed_trades: 0, established: false },
            live: { fills: 0, closed_trades: 0, established: false },
          },
        }}
      />,
    );
    const panel = screen.getByTestId('price-evidence');
    expect(panel.textContent).toContain('Quality 62/100');
    expect(panel.textContent).toContain('held at 150%');
    expect(panel.textContent).toContain('needs 6 more closed trades and 3.5 more days');
    expect(panel.textContent).toContain('Live (real money): no trades yet.');
    expect(panel.textContent).not.toContain('forward record');
  });

  it('shows an established live record and the share it carries', () => {
    render(
      <PriceEvidence
        breakdown={{
          backtest_quality: 40,
          forward_quality: 80,
          quality: 64,
          evidence_tier: 'live',
          forward_weight_pct: 60,
          maximum_ratio_pct: 250,
          establish_rule: rule,
          tracks: {
            live: { fills: 40, closed_trades: 20, win_rate_pct: '65', profit_factor: '2.1', span_days: '14', established: true, trades_needed: 0, days_needed: '0', quality: 80 },
          },
        }}
      />,
    );
    const panel = screen.getByTestId('price-evidence');
    expect(panel.textContent).toContain('forward record 80/100 (counts 60%)');
    expect(panel.textContent).toContain('20 closed trades over 14 days, win rate 65%, profit factor 2.1 — quality 80/100');
    expect(panel.textContent).toContain('real-money record');
  });
});
