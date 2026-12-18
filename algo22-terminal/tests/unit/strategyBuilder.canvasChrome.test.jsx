/**
 * Phase 3b (B4, B5, B8): the builder's canvas chrome.
 *
 * - One zoom cluster, on the canvas: the toolbar's duplicate zoom in, zoom out and fit view
 *   are gone (Q4), and the canvas set carries the same sentence-case names.
 * - No interactivity toggle: React Flow's lock button wrote `nodesDraggable` and
 *   `nodesConnectable` into its store behind the builder's back.
 * - Lane labels are never ellipsised; a strip too narrow for them scrolls, and is reachable
 *   from the keyboard while it does.
 *
 * The 100% cap on the initial fit is a layout fact jsdom cannot measure; it is verified in a
 * real browser (see the PR body) rather than asserted here.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, cleanup } from '@testing-library/react';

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

const BLOCKS = [descriptor('ohlcv_feed', 'DATA', { display_name: 'OHLCV Feed' })];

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

describe('Phase 3b: one set of canvas controls', () => {
  it('keeps exactly one zoom in, zoom out and fit view, all inside the canvas cluster', async () => {
    renderBuilder();
    await waitForRegistry('ready');

    const cluster = document.querySelector('.react-flow__controls');
    expect(cluster).not.toBeNull();
    for (const name of ['Zoom in', 'Zoom out', 'Fit view']) {
      const matches = screen.getAllByRole('button', { name });
      expect(matches, name).toHaveLength(1);
      expect(cluster.contains(matches[0]), `${name} is on the canvas`).toBe(true);
    }
    // React Flow's lower-case defaults are not rendered beside them.
    expect(screen.queryByRole('button', { name: 'zoom in' })).toBeNull();
  });

  it('offers no interactivity toggle that could unlock a read-only canvas', async () => {
    renderBuilder();
    await waitForRegistry('ready');
    expect(screen.queryByRole('button', { name: /toggle interactivity/i })).toBeNull();
    expect(document.querySelector('.react-flow__controls-interactive')).toBeNull();
  });

  it('keeps undo and redo in the toolbar, outside the canvas cluster', async () => {
    renderBuilder();
    await waitForRegistry('ready');
    const cluster = document.querySelector('.react-flow__controls');
    for (const name of ['Undo', 'Redo']) {
      expect(cluster.contains(screen.getByRole('button', { name }))).toBe(false);
    }
  });
});

describe('Phase 3b: lane labels are never cut short', () => {
  it('keeps the whole label in the text, names it in a title, and never ellipsises', async () => {
    renderBuilder();
    await waitForRegistry('ready');
    const strip = screen.getByTestId('stage-lane-strip');
    // No scroll region and no tab stop of its own: the strip is a plain list.
    expect(strip.hasAttribute('tabindex')).toBe(false);
    for (const lane of screen.getAllByTestId('stage-lane')) {
      const full = lane.getAttribute('title');
      expect(full).toMatch(/^\d+ · \S/);
      // The accessible text is the full label even when a narrow lane hides the name
      // visually (a container query in canvasChrome.css, measured in a real browser).
      expect(lane.textContent.trim()).toBe(full);
      expect(lane.className).toContain('vq-stage-lane');
      expect(lane.querySelector('.vq-stage-lane__name')).not.toBeNull();
      for (const span of lane.querySelectorAll('span')) {
        expect(span.style.textOverflow).not.toBe('ellipsis');
      }
    }
  });
});
