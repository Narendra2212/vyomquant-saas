/**
 * NOT-FOUND-01 — an unknown address shows a 404 page instead of silently redirecting.
 *
 * The public catch-all used to `<Navigate to="/">` and the app one `<Navigate to="/app/dashboard">`,
 * so a mistyped or stale link looked like the site ignoring the click.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import NotFound from '../../../src/pages/NotFound';

afterEach(cleanup);

const at = (path, element) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="*" element={element} />
    </Routes>
  </MemoryRouter>,
);

describe('NotFound', () => {
  it('says the page was not found and names the address that was asked for', () => {
    at('/pricng', <NotFound />);
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
    expect(screen.getByText('/pricng')).toBeTruthy();
  });

  it('public variant offers home and sign-in, not the app', () => {
    at('/nope', <NotFound />);
    expect(screen.getByRole('link', { name: /Go to the home page/ }).getAttribute('href')).toBe('/');
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/signin');
    expect(screen.queryByRole('link', { name: /Dashboard/ })).toBeNull();
  });

  it('app variant leads back to the Dashboard', () => {
    at('/app/nope', <NotFound variant="app" />);
    expect(screen.getByRole('link', { name: /Back to the Dashboard/ }).getAttribute('href'))
      .toBe('/app/dashboard');
  });
});

describe('App.jsx catch-alls render NotFound rather than redirecting', () => {
  const app = readFileSync(resolve(__dirname, '../../../src/App.jsx'), 'utf8');

  it('the global catch-all renders the public NotFound', () => {
    expect(app).toMatch(/<Route path="\*" element=\{<Suspense[^>]*><NotFound \/><\/Suspense>\} \/>/);
    expect(app).not.toMatch(/<Route path="\*" element=\{<Navigate/);
  });

  it('the app catch-all renders the in-shell NotFound', () => {
    expect(app).toMatch(/<Route path="\/app\/\*" element=\{<Suspense[^>]*><NotFound variant="app" \/><\/Suspense>\} \/>/);
    expect(app).not.toMatch(/<Route path="\/app\/\*" element=\{<Navigate/);
  });
});
