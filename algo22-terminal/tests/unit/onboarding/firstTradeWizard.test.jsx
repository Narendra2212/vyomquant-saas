/**
 * @fileoverview First Trade Wizard — the first test that mounts it.
 *
 * WHY THIS FILE EXISTS
 * ====================
 * `components/FirstTradeWizard.jsx` is the first surface a new retail account sees, and
 * `absolute-font-sizes.budget.js` says so in as many words — it is the reason §3.5 refused to
 * narrow that guard's roots. Nothing in the suite rendered it. A grep for its name across
 * `tests/` and `src/**\/__tests__/` returns only guard source-scans, so a version of this
 * component that threw on mount would have shipped green.
 *
 * It is also the component with the most state held OUTSIDE React of any in this pass: both
 * `currentStep` and `isVisible` are seeded from `localStorage` in `useState` initialisers, and
 * `currentStep` is written back on every change. That is three `localStorage` keys' worth of
 * behaviour with no test, on the onboarding path.
 *
 * WHAT THIS PINS, AND WHAT IT DELIBERATELY DOES NOT
 * =================================================
 * Characterisation only, written BEFORE the typography pass this file still has pending at 7
 * occurrences. It pins behaviour and the words a reader sees, and asserts nothing about pixel
 * sizes — those are what the pass changes, and a test that pinned `fontSize: 11` would have to
 * be deleted by the next commit. Same reasoning as `tests/unit/pages/supportCenter.test.jsx`.
 *
 * The persistence contract is the valuable half, because it is the part a reader cannot see
 * and the part most likely to break silently:
 *
 *   `algo22_wizard_completed === 'true'`  →  render nothing at all
 *   `algo22_wizard_step`                  →  the step to resume on
 *
 * NO PROVIDER IS MOUNTED, AND THAT IS A FINDING RATHER THAN A SHORTCUT
 * ===================================================================
 * `useAppState` is `() => useContext(AppStateContext)` with no default and no throw, so
 * outside a provider it returns `undefined`. This component calls it at line 21 and then
 * **never reads the result** — `appState` is assigned and unused, which `eslint` reports as
 * `no-unused-vars`. So the import is dead weight on the onboarding path. Asserted below by the
 * fact that every case here passes with no provider; if someone later makes the component
 * actually depend on app state, these tests fail and that is the correct outcome.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import FirstTradeWizard from '../../../src/components/FirstTradeWizard';

const STEP_KEY = 'algo22_wizard_step';
const DONE_KEY = 'algo22_wizard_completed';

/** The five steps, as `STEPS` declares them. */
const TITLES = ['Connect Exchange', 'Select Strategy', 'Backtest', 'Paper Trade', 'Deploy'];

describe('First Trade Wizard: what a new account sees, and what it remembers', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('mounts for a fresh account and opens on step one', () => {
    render(<FirstTradeWizard />);

    expect(screen.getByText('First Trade Wizard')).toBeDefined();
    expect(document.body.textContent).toMatch(/Step 1 of 5/);
    // The active-step panel names the step and its purpose, not just a number.
    expect(document.body.textContent).toMatch(/Connect Exchange/);
    expect(document.body.textContent).toMatch(/Link Binance or Bybit/);
  });

  it('shows every step in the tracker, not only the active one', () => {
    render(<FirstTradeWizard />);

    // A progress tracker that only named the current step would not tell a new account what
    // the path is, which is the one thing it exists to do.
    for (const title of TITLES) {
      expect(document.body.textContent, `${title} is missing from the tracker`).toContain(title);
    }
  });

  it('renders nothing at all once the wizard has been completed', () => {
    localStorage.setItem(DONE_KEY, 'true');

    const { container } = render(<FirstTradeWizard />);

    // `if (!isVisible) return null` — asserted on the container rather than on a query, so an
    // empty render is distinguished from a render that merely hides the heading.
    expect(container.firstChild).toBeNull();
    expect(document.body.textContent).not.toMatch(/First Trade Wizard/);
  });

  it('resumes on the persisted step rather than restarting', () => {
    localStorage.setItem(STEP_KEY, '3');

    render(<FirstTradeWizard />);

    expect(document.body.textContent).toMatch(/Step 3 of 5/);
    expect(document.body.textContent).toMatch(/Verify historical performance/);
  });

  it('advances a step and writes the new position back', () => {
    render(<FirstTradeWizard />);

    fireEvent.click(screen.getByText(/Complete Step/));

    expect(document.body.textContent).toMatch(/Step 2 of 5/);
    expect(document.body.textContent).toMatch(/Choose a template or use AI/);
    // The write is the half a reader cannot see, so it is asserted directly.
    expect(localStorage.getItem(STEP_KEY)).toBe('2');
  });

  it('offers Finish Setup on the last step, not another Complete Step', () => {
    localStorage.setItem(STEP_KEY, '5');

    render(<FirstTradeWizard />);

    expect(screen.getByText(/Finish Setup/)).toBeDefined();
    expect(document.body.textContent).not.toMatch(/Complete Step/);
  });

  it('finishing on the last step records completion and calls back', () => {
    localStorage.setItem(STEP_KEY, '5');
    const onComplete = vi.fn();

    const { container } = render(<FirstTradeWizard onComplete={onComplete} />);
    fireEvent.click(screen.getByText(/Finish Setup/));

    expect(localStorage.getItem(DONE_KEY)).toBe('true');
    expect(container.firstChild).toBeNull();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('dismissing early also records completion, so it does not reappear', () => {
    const onComplete = vi.fn();

    const { container } = render(<FirstTradeWizard onComplete={onComplete} />);
    // The close control is the only button besides the advance button; it carries an icon and
    // no text, so it is reached positionally rather than by label.
    const buttons = container.querySelectorAll('button');
    fireEvent.click(buttons[0]);

    expect(localStorage.getItem(DONE_KEY)).toBe('true');
    expect(container.firstChild).toBeNull();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('does not require an AppState provider, because it never reads one', () => {
    // `useAppState()` returns `undefined` outside a provider and line 21 assigns it without
    // reading it. Every case above renders with no provider, which is the proof; this case
    // states the claim so that a future change making the component actually depend on app
    // state fails here with a readable reason rather than failing eight tests at once.
    expect(() => render(<FirstTradeWizard />)).not.toThrow();
  });

  // ---------------------------------------------------------------------------
  // The persisted step reaches an array index, and used to do so unvalidated
  // ---------------------------------------------------------------------------
  //
  // These four cases are a regression set, not hypotheticals. Written as part of this file,
  // the first of them FAILED against the unfixed component with
  // `TypeError: Cannot read properties of undefined (reading 'title')` thrown from
  // `FirstTradeWizard.jsx:175`, which is `STEPS[currentStep - 1].title`.
  //
  // `localStorage` is writable by anything on this origin and it persists, so a bad value
  // broke the first screen a new account sees on every later visit with no in-app recovery.

  it.each([
    ['a non-numeric string', 'not-a-number'],
    ['a step past the end', '99'],
    ['a zero', '0'],
    ['a negative step', '-3'],
  ])('treats %s as step one rather than crashing', (_label, stored) => {
    localStorage.setItem(STEP_KEY, stored);

    render(<FirstTradeWizard />);

    expect(screen.getByText('First Trade Wizard')).toBeDefined();
    expect(document.body.textContent).toMatch(/Step 1 of 5/);
    expect(document.body.textContent).toMatch(/Connect Exchange/);
  });

  it('still honours a valid persisted step, so the clamp is not a blanket reset', () => {
    // The other direction. A clamp that sent every value to 1 would pass all four cases above
    // and silently destroy resume behaviour, which is the point of persisting at all.
    localStorage.setItem(STEP_KEY, '4');

    render(<FirstTradeWizard />);

    expect(document.body.textContent).toMatch(/Step 4 of 5/);
    expect(document.body.textContent).toMatch(/Simulate with live data/);
  });
});
