/**
 * Phase 3d (B7): an empty canvas offers the next step.
 *
 * - Two actions: "Add a data block" opens the library on Market Data and focuses that section's
 *   first add button (the keyboard path from 3a); "Start from a template" links to the F1 quick
 *   start, `/app/strategies?templates=1`.
 * - The DATA sentence stays, word for word, under the actions.
 * - Review mode keeps its own sentence and offers neither action.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ReactFlowProvider } from 'reactflow';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn(), patch: vi.fn() },
}));

vi.mock('../../src/apiClient', () => ({
  default: mockClient,
  get: (...args) => mockClient.get(...args),
  post: (...args) => mockClient.post(...args),
  put: (...args) => mockClient.put(...args),
  del: (...args) => mockClient.del(...args),
  patch: (...args) => mockClient.patch(...args),
}));

import { REVIEW_MODE_MIN_WIDTH_PX, StrategyBuilderCanvas } from '../../src/pages/StrategyBuilder';
import ResponsiveGate, { VIEWPORT } from '../../src/components/shell/ResponsiveGate';
import { UndoRedoProvider } from '../../src/contexts/UndoRedoContext';
import { ValidationProvider } from '../../src/contexts/ValidationContext';
import { resetRegistryClient } from '../../src/lib/registryClient';
import { resetOverlayRegistry } from '../../src/components/ds/overlayRegistry';
import {
  descriptor,
  installBuilderStubs,
  registryPayload,
  renderBuilder,
  served,
  waitForRegistry,
} from './helpers/registryFixture';

const BLOCKS = [
  descriptor('ohlcv_feed', 'DATA', { display_name: 'OHLCV Feed' }),
  descriptor('sma', 'INDICATOR', { display_name: 'SMA' }),
];

const DATA_SENTENCE =
  'Drag a block from the palette to start. A strategy needs a DATA block — its '
  + 'symbol and timeframe are the market this strategy trades.';

const originalWidth = window.innerWidth;

beforeEach(() => {
  installBuilderStubs();
  resetOverlayRegistry();
  mockClient.get.mockReset();
  mockClient.get.mockResolvedValue(served(registryPayload({ blocks: BLOCKS })));
  resetRegistryClient();
});

afterEach(() => {
  cleanup();
  resetRegistryClient();
  resetOverlayRegistry();
  window.innerWidth = originalWidth;
});

const empty = () => screen.getByTestId('canvas-empty');
const dataSection = () =>
  screen.getAllByTestId('palette-category').find((section) => section.dataset.categoryId === 'DATA');

describe('Phase 3d: the empty canvas', () => {
  it('offers both actions above the DATA sentence, which is unchanged', async () => {
    renderBuilder();
    await waitForRegistry('ready');

    const actions = within(screen.getByTestId('canvas-empty-actions'));
    expect(actions.getByRole('button', { name: 'Add a data block' })).toBeTruthy();
    const link = actions.getByRole('link', { name: 'Start from a template' });
    expect(link.getAttribute('href')).toBe('/app/strategies?templates=1');

    expect(empty().textContent).toContain(DATA_SENTENCE);
    // The actions come first in reading order.
    const text = empty().textContent;
    expect(text.indexOf('Add a data block')).toBeLessThan(text.indexOf('A strategy needs a DATA block'));

    // The layer lets drags through to the canvas; only the actions row takes the pointer.
    expect(empty().style.pointerEvents).toBe('none');
    expect(screen.getByTestId('canvas-empty-actions').style.pointerEvents).toBe('auto');
  });

  it('offers no "Add a data block" until the registry has loaded', async () => {
    let release;
    mockClient.get.mockReset();
    mockClient.get.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    renderBuilder();
    expect(screen.getByRole('link', { name: 'Start from a template' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a data block' })).toBeNull();

    release(served(registryPayload({ blocks: BLOCKS })));
    await waitForRegistry('ready');
    expect(screen.getByRole('button', { name: 'Add a data block' })).toBeTruthy();
  });

  it('opens the library on Market Data and focuses its first add button', async () => {
    renderBuilder();
    await waitForRegistry('ready');

    // Close the library, collapse Market Data and search it out of view: the action undoes all three.
    fireEvent.click(screen.getByTestId('palette-trigger'));
    expect(screen.getByTestId('palette').dataset.open).toBe('false');
    fireEvent.click(screen.getByTestId('palette-trigger'));
    fireEvent.click(within(dataSection()).getAllByRole('button')[0]);
    expect(within(dataSection()).queryAllByTestId('palette-block-add')).toHaveLength(0);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'sma' } });
    await waitFor(() => expect(dataSection()).toBeUndefined());
    fireEvent.click(screen.getByTestId('palette-trigger'));
    expect(screen.getByTestId('palette').dataset.open).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: 'Add a data block' }));

    await waitFor(() => {
      expect(screen.getByTestId('palette').dataset.open).toBe('true');
      const add = within(dataSection()).getAllByTestId('palette-block-add')[0];
      expect(document.activeElement).toBe(add);
    });
    expect(screen.getByRole('searchbox').value).toBe('');

    // The arrival marker that draws a ring after a pointer click lasts until the button blurs.
    const add = document.activeElement;
    expect(add.dataset.arrived).toBe('true');
    fireEvent.blur(add);
    expect(add.dataset.arrived).toBeUndefined();
  });

  it('adds the block with Enter from where the action left focus, and the empty state goes', async () => {
    renderBuilder();
    await waitForRegistry('ready');

    fireEvent.click(screen.getByRole('button', { name: 'Add a data block' }));
    await waitFor(() => expect(document.activeElement?.dataset.testid).toBe('palette-block-add'));
    fireEvent.keyDown(document.activeElement, { key: 'Enter' });

    await waitFor(() => expect(screen.queryByTestId('canvas-empty')).toBeNull());
  });

  it('follows the template link to the quick start', async () => {
    render(
      <MemoryRouter initialEntries={['/app/builder']}>
        <Routes>
          <Route
            path="/app/builder"
            element={(
              <ReactFlowProvider>
                <UndoRedoProvider>
                  <ValidationProvider>
                    <StrategyBuilderCanvas />
                  </ValidationProvider>
                </UndoRedoProvider>
              </ReactFlowProvider>
            )}
          />
          <Route path="/app/strategies" element={<p data-testid="strategies-route">strategies</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await waitForRegistry('ready');
    fireEvent.click(screen.getByRole('link', { name: 'Start from a template' }));
    expect(screen.getByTestId('strategies-route')).toBeTruthy();
  });

  it('keeps review mode to its own sentence, with neither action', async () => {
    window.innerWidth = VIEWPORT.TABLET.min + 32;
    render(
      <MemoryRouter>
        <ResponsiveGate pathname="/app/builder">
          <ReactFlowProvider>
            <UndoRedoProvider>
              <ValidationProvider>
                <StrategyBuilderCanvas />
              </ValidationProvider>
            </UndoRedoProvider>
          </ReactFlowProvider>
        </ResponsiveGate>
      </MemoryRouter>,
    );
    await waitForRegistry('ready');
    expect(screen.getByTestId('builder-shell').dataset.reviewMode).toBe('true');

    expect(empty().textContent).toBe(
      'This strategy has no blocks to review. Open it on a screen at least '
        + `${REVIEW_MODE_MIN_WIDTH_PX}px wide to build one.`,
    );
    expect(screen.queryByTestId('canvas-empty-actions')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a data block' })).toBeNull();
  });
});
