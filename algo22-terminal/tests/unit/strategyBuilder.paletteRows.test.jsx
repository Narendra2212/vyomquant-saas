/**
 * strategyBuilder.paletteRows.test.jsx — Phase 3a: compact palette rows, named ports, and the
 * keyboard path to a block.
 *
 * - B1: a palette entry is one compact row; its description and named ports are one click away
 *   behind a disclosure, and still in the DOM when folded.
 * - B2: a port chip names its port (`close · PRICE_SERIES`), and a canvas node with two or more
 *   ports on a side labels each handle with its registry name.
 * - B3 (Q3): Enter or Space on a row adds the block through the drop's own insertion path, and
 *   review mode refuses it exactly as it refuses a drop.
 *
 * The axios instance is the only stub; the palette, canvas and registry client are shipped code.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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

import { StrategyBuilderCanvas } from '../../src/pages/StrategyBuilder';
import { NodeCard, PORT_ROW_PX, portTop, handleOffset } from '../../src/components/builder/NodeCard';
import ResponsiveGate, { VIEWPORT } from '../../src/components/shell/ResponsiveGate';
import { UndoRedoProvider } from '../../src/contexts/UndoRedoContext';
import { ValidationProvider } from '../../src/contexts/ValidationContext';
import { resetRegistryClient } from '../../src/lib/registryClient';
import { resetOverlayRegistry } from '../../src/components/ds/overlayRegistry';
import {
  descriptor,
  installBuilderStubs,
  paletteEntry,
  registryPayload,
  renderBuilder,
  served,
  waitForRegistry,
} from './helpers/registryFixture';

const FEED_OUTPUTS = [
  { port: 'frame', type: 'OHLCV_FRAME' },
  { port: 'open', type: 'PRICE_SERIES' },
  { port: 'high', type: 'PRICE_SERIES' },
  { port: 'low', type: 'PRICE_SERIES' },
  { port: 'close', type: 'PRICE_SERIES' },
  { port: 'volume', type: 'SCALAR_SERIES' },
];

const BLOCKS = [
  descriptor('ohlcv_feed', 'DATA', {
    display_name: 'OHLCV Feed',
    description: 'Validated candles for one market and timeframe.',
    outputs: FEED_OUTPUTS,
  }),
  descriptor('sma', 'INDICATOR', { display_name: 'SMA' }),
];

const nodeCount = () => screen.getByTestId('status-strip').textContent;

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
});

describe('B1: a palette entry is a compact row with its details one click away', () => {
  it('folds the description and the ports behind a disclosure, without deleting them', async () => {
    renderBuilder();
    await waitForRegistry('ready');

    const feed = paletteEntry('ohlcv_feed');
    const toggle = within(feed).getByTestId('palette-block-toggle');
    const details = within(feed).getByTestId('palette-block-details');

    // The row says what a scan needs: the name, the id and how many ports each side.
    expect(within(feed).getByTestId('palette-block-add').textContent).toContain('OHLCV Feed');
    expect(within(feed).getByTestId('palette-block-ports').textContent).toBe('out 6');

    // Folded: present in the DOM, hidden, and announced as collapsed.
    expect(details.hidden).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(details.id);
    expect(details.textContent).toContain('Validated candles for one market and timeframe.');

    fireEvent.click(toggle);
    expect(details.hidden).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(toggle);
    expect(details.hidden).toBe(true);
  });
});

describe('B2: a port chip names its port', () => {
  it('reads `close · PRICE_SERIES`, from the registry, with the direction once per list', async () => {
    renderBuilder();
    await waitForRegistry('ready');

    const chips = [...paletteEntry('ohlcv_feed').querySelectorAll('[data-testid="port-chip"]')];
    expect(chips.map((chip) => chip.textContent)).toEqual(
      FEED_OUTPUTS.map(({ port, type }) => `${port} · ${type}`),
    );
    const list = screen.getAllByRole('list', { name: 'Output ports', hidden: true })[0];
    expect(list.parentElement.textContent.startsWith('out')).toBe(true);
  });
});

describe('B2: a canvas node labels its handles when a side has two or more ports', () => {
  const renderCard = (inputs, outputs) => {
    const seen = { in: [], out: [] };
    render(
      <NodeCard
        id="n1"
        data={{ category: 'DATA', label: 'Card', block_id: 'card', inputs, outputs }}
        renderInputPort={(port, index, total, color, top) => {
          seen.in.push({ port: port.port, top });
          return null;
        }}
        renderOutputPort={(port, index, total, color, top) => {
          seen.out.push({ port: port.port, top });
          return null;
        }}
      />,
    );
    return seen;
  };

  it('draws one named row per port and centres each handle on its own row', () => {
    const seen = renderCard([], FEED_OUTPUTS);
    const labels = screen.getAllByTestId('node-port-label');
    expect(labels.map((label) => label.textContent)).toEqual(FEED_OUTPUTS.map(({ port }) => port));
    expect(labels.every((label) => label.dataset.portDirection === 'out')).toBe(true);
    // The rows are decoration for sighted users: each handle already names its port.
    expect(screen.getByTestId('node-port-rows').getAttribute('aria-hidden')).toBe('true');
    // Last row sits on the bottom padding; each earlier row is one row higher.
    expect(seen.out.at(-1).top).toBe(`calc(100% - ${8 + PORT_ROW_PX / 2}px)`);
    expect(seen.out[0].top).toBe(`calc(100% - ${8 + 5 * PORT_ROW_PX + PORT_ROW_PX / 2}px)`);
  });

  it('leaves a single port unlabelled, at its evenly spaced offset', () => {
    const seen = renderCard([{ port: 'series', type: 'PRICE_SERIES' }], [{ port: 'value', type: 'SCALAR_SERIES' }]);
    expect(screen.queryByTestId('node-port-rows')).toBeNull();
    expect(seen.in[0].top).toBe(handleOffset(0, 1));
    expect(seen.out[0].top).toBe(handleOffset(0, 1));
  });

  it('labels only the side that has two or more ports', () => {
    const seen = renderCard(
      [{ port: 'left', type: 'SCALAR_SERIES' }, { port: 'right', type: 'SCALAR_SERIES' }],
      [{ port: 'out', type: 'BOOLEAN_SERIES' }],
    );
    const labels = screen.getAllByTestId('node-port-label');
    expect(labels.map((label) => [label.dataset.portDirection, label.textContent])).toEqual([
      ['in', 'left'],
      ['in', 'right'],
    ]);
    expect(seen.in[1].top).toBe(portTop(1, 2, 2));
    expect(seen.out[0].top).toBe('50%');
  });
});

describe('B3: Enter on a palette row adds the block', () => {
  it('creates and selects the node through the drop path, and says so', async () => {
    renderBuilder();
    await waitForRegistry('ready');
    expect(nodeCount()).toContain('0 nodes');

    const add = within(paletteEntry('ohlcv_feed')).getByTestId('palette-block-add');
    expect(add.getAttribute('role')).toBe('button');
    expect(add.tabIndex).toBe(0);
    fireEvent.keyDown(add, { key: 'Enter' });

    expect(nodeCount()).toContain('1 nodes');
    const status = await screen.findByTestId('inspector-node-status');
    expect(status.dataset.nodeId).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId('palette-add-status').textContent).toBe('Added OHLCV Feed to the canvas.'),
    );

    // Space adds too, and a second add steps off the first instead of stacking on it.
    fireEvent.keyDown(add, { key: ' ' });
    expect(nodeCount()).toContain('2 nodes');
    await waitFor(() => expect(document.querySelectorAll('.react-flow__node')).toHaveLength(2));
    const [first, second] = [...document.querySelectorAll('.react-flow__node')].map(
      (node) => node.style.transform,
    );
    expect(first).toBeTruthy();
    expect(second).not.toBe(first);
  });

  it('keeps the added node when Backspace edits the search field', async () => {
    renderBuilder();
    await waitForRegistry('ready');
    fireEvent.keyDown(within(paletteEntry('sma')).getByTestId('palette-block-add'), { key: 'Enter' });
    expect(nodeCount()).toContain('1 nodes');

    const search = screen.getByLabelText('Search blocks');
    search.focus();
    fireEvent.keyDown(search, { key: 'Backspace' });
    expect(nodeCount()).toContain('1 nodes');

    // Outside a field the shortcut still deletes the selected node.
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(nodeCount()).toContain('0 nodes');
  });

  it('adds nothing on other keys', async () => {
    renderBuilder();
    await waitForRegistry('ready');
    fireEvent.keyDown(within(paletteEntry('sma')).getByTestId('palette-block-add'), { key: 'a' });
    expect(nodeCount()).toContain('0 nodes');
  });

  it('is refused in review mode, as a drop is', async () => {
    const originalWidth = window.innerWidth;
    window.innerWidth = VIEWPORT.TABLET.min + 32;
    try {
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
    await waitFor(() => expect(screen.getByTestId('registry-state').textContent).toContain('ready'), {
      timeout: 5000,
    });
    expect(screen.getByTestId('builder-shell').dataset.reviewMode).toBe('true');

    const add = within(paletteEntry('ohlcv_feed')).getByTestId('palette-block-add');
    expect(add.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(add, { key: 'Enter' });
    fireEvent.click(add);
    expect(nodeCount()).toContain('0 nodes');
    } finally {
      window.innerWidth = originalWidth;
    }
  });
});
