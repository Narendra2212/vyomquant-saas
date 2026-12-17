/**
 * IDENTITY.md D2: a first visit to `/` is dark even on a light OS; a saved choice wins; every
 * other route still follows the system preference.
 *
 * Two places implement it. `public/theme-boot.js` resolves the theme before first paint on a
 * full load, and `design/theme.jsx`'s `syncToRoute` re-resolves it when the landing page mounts
 * or unmounts through the router. Both are exercised here against a light-OS `matchMedia`.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

import { ThemeProvider, useTheme, STORAGE_KEY } from '../../../src/design/theme';

const BOOT = readFileSync(path.resolve(__dirname, '../../../public/theme-boot.js'), 'utf8');

function lightOs() {
  vi.stubGlobal('matchMedia', (query) => ({
    matches: query === '(prefers-color-scheme: light)',
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  window.matchMedia = globalThis.matchMedia;
}

const runBoot = () => new Function(BOOT)();
const attr = () => document.documentElement.getAttribute('data-theme');

beforeEach(() => {
  lightOs();
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.pushState({}, '', '/');
});

describe('theme-boot.js', () => {
  it('opens `/` dark on a light OS when nothing is saved', () => {
    window.history.pushState({}, '', '/');
    runBoot();
    expect(attr()).toBeNull();
  });

  it('still follows a light OS on every other route', () => {
    window.history.pushState({}, '', '/app');
    runBoot();
    expect(attr()).toBe('light');
  });

  it('does not apply the `/` rule in the desktop app, which boots at `/` and redirects', () => {
    window.__TAURI_INTERNALS__ = {};
    try {
      window.history.pushState({}, '', '/');
      runBoot();
      expect(attr()).toBe('light');
    } finally {
      delete window.__TAURI_INTERNALS__;
    }
  });

  it('lets a saved choice win on `/`', () => {
    window.localStorage.setItem(STORAGE_KEY, 'light');
    window.history.pushState({}, '', '/');
    runBoot();
    expect(attr()).toBe('light');
  });
});

describe('syncToRoute', () => {
  let api;
  function Probe() {
    api = useTheme();
    return null;
  }

  it('hands the theme back to the system when the visitor leaves `/`, without saving it', () => {
    window.history.pushState({}, '', '/');
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(api.theme).toBe('dark');

    window.history.pushState({}, '', '/app');
    act(() => api.syncToRoute());
    expect(api.theme).toBe('light');
    expect(attr()).toBe('light');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    window.history.pushState({}, '', '/');
    act(() => api.syncToRoute());
    expect(api.theme).toBe('dark');
    expect(attr()).toBeNull();
  });

  it('never overrides a saved choice', () => {
    window.localStorage.setItem(STORAGE_KEY, 'dark');
    window.history.pushState({}, '', '/app');
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    act(() => api.syncToRoute());
    expect(api.theme).toBe('dark');
  });
});
