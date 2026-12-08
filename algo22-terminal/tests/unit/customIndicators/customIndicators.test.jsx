/** CI-01: saving a group of builder blocks as a custom indicator and pasting it back. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const ciApi = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('../../../src/api/modules/customIndicators', () => ({
  customIndicatorsApi: ciApi,
  default: ciApi,
}));

import {
  CustomIndicatorPalette,
  SaveAsCustomIndicator,
  upstreamGroup,
  usageText,
} from '../../../src/components/builder/CustomIndicators';
import {
  instantiateDefinition,
  pendingInputs,
  selectionRefusal,
  selectionToDefinition,
} from '../../../src/lib/customIndicators';

const port = (name, type) => ({ port: name, type, required: true });
const node = (id, blockId, category, extra = {}) => ({
  id,
  type: blockId,
  position: extra.position || { x: 0, y: 0 },
  data: {
    block_id: blockId,
    category,
    label: extra.label || blockId,
    params: extra.params || {},
    inputs: extra.inputs || [],
    outputs: extra.outputs || [],
    ui: extra.ui,
  },
});
const edge = (id, source, sourcePort, target, targetPort) => ({
  id, source, target, sourceHandle: sourcePort, targetHandle: targetPort,
});

// feed -> rsi -> gt <- constant ; gt -> buy
const NODES = [
  node('feed', 'ohlcv_feed', 'DATA', { outputs: [port('close', 'PRICE_SERIES')] }),
  node('rsi', 'rsi', 'INDICATOR', {
    position: { x: 300, y: 120 }, params: { window: 14 },
    inputs: [port('series', 'PRICE_SERIES')], outputs: [port('value', 'SCALAR_SERIES')],
  }),
  node('k', 'constant', 'MATH', { position: { x: 300, y: 260 }, params: { value: 70 }, outputs: [port('value', 'SCALAR')] }),
  node('gt', 'gt', 'LOGIC', {
    position: { x: 520, y: 180 },
    inputs: [port('left', 'SCALAR_SERIES'), port('right', 'SCALAR_SERIES')],
    outputs: [port('out', 'BOOLEAN_SERIES')],
  }),
  node('buy', 'action_buy_market', 'ACTION', { inputs: [port('trigger', 'BOOLEAN_SERIES')] }),
];
const EDGES = [
  edge('e1', 'feed', 'close', 'rsi', 'series'),
  edge('e2', 'rsi', 'value', 'gt', 'left'),
  edge('e3', 'k', 'value', 'gt', 'right'),
  edge('e4', 'gt', 'out', 'buy', 'trigger'),
];

const INDICATOR = {
  id: 'ci-1',
  name: 'RSI hot',
  node_count: 3,
  definition: {
    nodes: [
      { id: 'a', block_id: 'rsi', category: 'INDICATOR', params: { window: 14 },
        inputs: [port('series', 'PRICE_SERIES')], outputs: [port('value', 'SCALAR_SERIES')],
        ui: { position: { x: 0, y: 0 }, label: 'RSI' } },
      { id: 'b', block_id: 'constant', category: 'MATH', params: { value: 70 },
        inputs: [], outputs: [port('value', 'SCALAR')], ui: { position: { x: 0, y: 140 } } },
      { id: 'c', block_id: 'gt', category: 'LOGIC', params: {},
        inputs: [port('left', 'SCALAR_SERIES'), port('right', 'SCALAR_SERIES')],
        outputs: [port('out', 'BOOLEAN_SERIES')], ui: { position: { x: 220, y: 60 } } },
    ],
    edges: [
      { id: 'x1', source: 'a', source_port: 'value', target: 'c', target_port: 'left' },
      { id: 'x2', source: 'b', source_port: 'value', target: 'c', target_port: 'right' },
    ],
    inputs: [{ node_id: 'a', port: 'series', type: 'PRICE_SERIES', label: 'RSI · series' }],
    outputs: [{ node_id: 'c', port: 'out', type: 'BOOLEAN_SERIES', label: 'gt · out' }],
  },
};

beforeEach(() => {
  Object.values(ciApi).forEach((fn) => fn.mockReset());
});

describe('graph operations', () => {
  it('collects the selected block and the savable blocks feeding it, stopping at feeds and orders', () => {
    const group = upstreamGroup(NODES, EDGES, 'gt');
    expect(group.map((n) => n.id).sort()).toEqual(['gt', 'k', 'rsi']);
    expect(selectionRefusal(group)).toBeNull();
  });

  it('refuses a selection that contains an order or feed block', () => {
    expect(selectionRefusal(upstreamGroup(NODES, EDGES, 'buy'))).toMatch(/cannot go in a custom indicator/);
    expect(selectionRefusal([])).toMatch(/Select one or more blocks/);
  });

  it('keeps only internal edges and makes positions relative', () => {
    const definition = selectionToDefinition(upstreamGroup(NODES, EDGES, 'gt'), EDGES);
    expect(definition.edges.map((e) => e.id).sort()).toEqual(['e2', 'e3']);
    const rsi = definition.nodes.find((n) => n.id === 'rsi');
    expect(rsi.ui.position).toEqual({ x: 0, y: 0 });
    expect(definition.nodes.find((n) => n.id === 'gt').ui.position).toEqual({ x: 220, y: 60 });
    expect(rsi.params).toEqual({ window: 14 });
  });

  it('pastes fresh ids, offset positions and a group tag', () => {
    let seq = 0;
    const out = instantiateDefinition(INDICATOR, {
      mintNodeId: () => `n-${++seq}`,
      instanceId: 'ci-x',
      origin: { x: 1000, y: 50 },
    });
    expect(out.nodes.map((n) => n.id)).toEqual(['n-1', 'n-2', 'n-3']);
    expect(out.nodes[2].position).toEqual({ x: 1220, y: 110 });
    expect(out.nodes[0].data.ui.group).toEqual({ id: 'ci-x', name: 'RSI hot', custom_indicator_id: 'ci-1' });
    expect(out.edges.map((e) => [e.source, e.target])).toEqual([['n-1', 'n-3'], ['n-2', 'n-3']]);
    expect(pendingInputs(INDICATOR, out.idMap)).toEqual([
      { node_id: 'n-1', port: 'series', type: 'PRICE_SERIES', label: 'RSI · series' },
    ]);
  });

  it('formats plan usage', () => {
    expect(usageText({ used: 2, limit: 3, unlimited: false })).toBe('2 of 3 on your plan');
    expect(usageText({ used: 4, limit: null, unlimited: true })).toBe('4 saved · unlimited on your plan');
    expect(usageText(null)).toBe('');
  });
});

describe('SaveAsCustomIndicator', () => {
  it('saves the upstream group under the given name', async () => {
    const onSaved = vi.fn();
    ciApi.create.mockResolvedValue({ id: 'new', name: 'RSI hot' });
    render(<SaveAsCustomIndicator nodes={NODES} edges={EDGES} selectedNodeId="gt" onSaved={onSaved} />);
    fireEvent.click(screen.getByTestId('custom-indicator-save-open'));
    fireEvent.change(screen.getByTestId('custom-indicator-name'), { target: { value: '  RSI hot ' } });
    fireEvent.click(screen.getByTestId('custom-indicator-save-submit'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: 'new', name: 'RSI hot' }));
    const sent = ciApi.create.mock.calls[0][0];
    expect(sent.name).toBe('RSI hot');
    expect(sent.definition.nodes.map((n) => n.id).sort()).toEqual(['gt', 'k', 'rsi']);
  });

  it('shows the server refusal', async () => {
    ciApi.create.mockRejectedValue({
      response: { status: 403, data: { detail: { message: 'Your plan allows 3 custom indicators.' } } },
    });
    render(<SaveAsCustomIndicator nodes={NODES} edges={EDGES} selectedNodeId="gt" />);
    fireEvent.click(screen.getByTestId('custom-indicator-save-open'));
    fireEvent.change(screen.getByTestId('custom-indicator-name'), { target: { value: 'x' } });
    fireEvent.click(screen.getByTestId('custom-indicator-save-submit'));
    expect((await screen.findByTestId('custom-indicator-save-error')).textContent).toMatch(/3 custom indicators/);
  });

  it('is disabled for an order block', () => {
    render(<SaveAsCustomIndicator nodes={NODES} edges={EDGES} selectedNodeId="buy" />);
    expect(screen.getByTestId('custom-indicator-save-open').disabled).toBe(true);
  });
});

describe('CustomIndicatorPalette', () => {
  it('lists saved indicators with usage and inserts one', async () => {
    ciApi.list.mockResolvedValue({ items: [INDICATOR], usage: { used: 1, limit: 3, unlimited: false } });
    const onInsert = vi.fn();
    render(<CustomIndicatorPalette reviewMode={false} refreshKey={0} onInsert={onInsert} />);
    expect(await screen.findByText('RSI hot')).toBeTruthy();
    expect((screen.getByTestId('custom-indicator-usage')).textContent).toContain('1 of 3 on your plan');
    expect(screen.getByText(/needs 1 input/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('custom-indicator-insert'));
    expect(onInsert).toHaveBeenCalledWith(INDICATOR);
  });

  it('explains how to create one when the library is empty', async () => {
    ciApi.list.mockResolvedValue({ items: [], usage: { used: 0, limit: 3, unlimited: false } });
    render(<CustomIndicatorPalette reviewMode={false} refreshKey={0} />);
    expect((await screen.findByTestId('custom-indicator-empty')).textContent).toMatch(/Save as custom/);
  });

  it('filters by the palette search', async () => {
    ciApi.list.mockResolvedValue({
      items: [INDICATOR, { ...INDICATOR, id: 'ci-2', name: 'MACD flip' }],
      usage: null,
    });
    render(<CustomIndicatorPalette reviewMode={false} refreshKey={0} searchQuery="macd" />);
    expect(await screen.findByText('MACD flip')).toBeTruthy();
    expect(screen.queryByText('RSI hot')).toBeNull();
  });
});
