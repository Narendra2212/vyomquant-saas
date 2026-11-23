/**
 * ═══════════════════════════════════════════════════════════════════════════
 * The packaged window's configuration, where it changes what the app can DO
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Dragging a block from the Strategy Builder palette onto the canvas did nothing in the
 * installed desktop app on Windows, macOS and Linux alike, while working in the browser.
 * Nothing errored and nothing logged: the drag simply never produced a drop.
 *
 * The cause is one absent line in `src-tauri/tauri.conf.json`. Tauri's own config schema
 * (https://schema.tauri.app/config/2, `WindowConfig.dragDropEnabled`) states it:
 *
 *   "Whether the drag and drop handlers used internally to generate DragDropEvents are
 *    enabled on the webview. By default it is enabled.
 *    DISABLING IT IS REQUIRED TO USE HTML5 DRAG AND DROP ON THE FRONTEND on Windows since
 *    we replace the drag drop handler of WebView2."
 *
 * Default `true`, and the window config did not override it. So Tauri's native handler sat
 * in front of the webview consuming drag events, and the palette's HTML5 drag never
 * reached the canvas. The web app is unaffected because no such handler exists there --
 * which is exactly why this was invisible in every browser test and in CI.
 *
 * WHAT THIS GUARD ASSERTS, AND WHY EACH PART
 * ------------------------------------------
 * Three assertions, because "set this flag" on its own is folklore a future reader would
 * be right to doubt:
 *
 *   1. The flag is off on every declared window.
 *   2. The frontend GENUINELY USES HTML5 drag and drop, so the requirement in 1 is
 *      justified by the code as it stands rather than by this comment. If the builder ever
 *      moves to pointer events, this assertion fails and tells you the flag can be
 *      reconsidered -- instead of leaving a cargo-culted setting nobody dares touch.
 *   3. NOTHING consumes Tauri's native drag-drop events, which is what makes disabling
 *      them free. If someone later wires up file-drop, this fails and forces the conflict
 *      to be resolved deliberately: the two features cannot both work on one webview.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, it, expect } from 'vitest';

/** `<repo>/algo22-terminal`. This file lives at `tests/unit/guards/`. */
const TERMINAL_ROOT = path.resolve(__dirname, '..', '..', '..');

const conf = JSON.parse(
  readFileSync(path.join(TERMINAL_ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'),
);

const BUILDER = path.join(TERMINAL_ROOT, 'src', 'pages', 'StrategyBuilder.jsx');

describe('the packaged window does not steal the frontend\'s drag events', () => {
  it('declares at least one window, so the assertions below are not vacuous', () => {
    expect(Array.isArray(conf?.app?.windows)).toBe(true);
    expect(conf.app.windows.length).toBeGreaterThan(0);
  });

  it('disables Tauri\'s native drag-drop handler on every window', () => {
    for (const [i, win] of conf.app.windows.entries()) {
      expect(
        win.dragDropEnabled,
        `window[${i}] (${win.label ?? 'main'}) leaves dragDropEnabled at its default of `
          + 'true, so Tauri consumes the drag events and the Strategy Builder palette '
          + 'cannot drop a block onto the canvas. Set it to false.',
      ).toBe(false);
    }
  });

  it('is required because the builder really does use HTML5 drag and drop', () => {
    // The justification for the flag, read from the source rather than asserted in prose.
    const src = readFileSync(BUILDER, 'utf8');
    expect(src, 'the palette no longer sets a drag payload').toContain('dataTransfer.setData');
    expect(src, 'the canvas no longer reads a drag payload').toContain('dataTransfer.getData');
    expect(src, 'the canvas no longer handles a drop').toMatch(/onDrop\s*=/);
  });

  it('costs nothing, because no native drag-drop event is consumed anywhere', () => {
    // Disabling the handler removes `DragDropEvent`s. That is free only while nothing
    // listens for them. `onDragDropEvent` is the JS API; `DragDropEvent` the Rust enum.
    const src = readFileSync(BUILDER, 'utf8');
    expect(src).not.toContain('onDragDropEvent');

    const lib = readFileSync(
      path.join(TERMINAL_ROOT, 'src-tauri', 'src', 'lib.rs'),
      'utf8',
    );
    expect(lib).not.toContain('DragDrop');
  });
});
