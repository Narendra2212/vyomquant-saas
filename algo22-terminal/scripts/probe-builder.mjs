#!/usr/bin/env node
/**
 * scripts/probe-builder.mjs — why does /app/builder never render its shell?
 *
 * The layout spec waits 120s for `[data-testid="builder-shell"]` and times out. The testid
 * still exists in src/pages/StrategyBuilder.jsx, and the spec does take the documented
 * admission route (`sessionStorage.token`), so neither is stale. This reproduces the exact
 * navigation with console, pageerror and failed-request capture, then reports where the app
 * actually ended up -- which is the difference between "the guard bounced us" and "a module
 * threw during render".
 */

import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.xml': 'application/xml',
  '.txt': 'text/plain', '.map': 'application/json',
};

function serve(shell) {
  return createServer((req, res) => {
    const uri = decodeURIComponent((req.url || '/').split('?')[0]);
    if (path.extname(uri) !== '') {
      const f = path.join(DIST, uri);
      if (f.startsWith(DIST) && fs.existsSync(f) && fs.statSync(f).isFile()) {
        res.writeHead(200, { 'content-type': MIME[path.extname(uri)] || 'application/octet-stream' });
        res.end(fs.readFileSync(f));
        return;
      }
      res.writeHead(404).end('nf');
      return;
    }
    res.writeHead(200, { 'content-type': MIME['.html'] }).end(shell);
  });
}

async function main() {
  const shell = fs.readFileSync(path.join(DIST, 'index.html'), 'utf-8');
  const server = serve(shell);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();

  const console_ = [];
  const errors = [];
  const failed = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console_.push(`${m.type()}: ${m.text().slice(0, 180)}`); });
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 240)));
  page.on('requestfailed', (r) => failed.push(`${r.method()} ${r.url().slice(0, 110)} :: ${r.failure()?.errorText}`));

  // The exact admission route the spec uses.
  await page.addInitScript(() => {
    sessionStorage.setItem('token', 'e2e-layout-probe-token');
    localStorage.removeItem('vyomquant-sidebar-collapsed');
  });

  await page.goto(`${origin}/app/builder`, { waitUntil: 'domcontentloaded' });

  let appeared = false;
  try {
    await page.waitForSelector('[data-testid="builder-shell"]', { state: 'visible', timeout: 25_000 });
    appeared = true;
  } catch { /* reported below */ }

  const where = await page.evaluate(() => ({
    url: location.pathname + location.search,
    title: document.title,
    rootChildren: document.getElementById('root')?.children.length ?? -1,
    hasShell: !!document.querySelector('[data-testid="builder-shell"]'),
    h1: [...document.querySelectorAll('h1')].map((h) => h.textContent.trim().slice(0, 60)),
    visibleText: (document.body.innerText || '').trim().slice(0, 400),
  }));

  console.log('builder-shell visible :', appeared);
  console.log('landed on            :', where.url);
  console.log('document.title       :', where.title);
  console.log('#root children       :', where.rootChildren);
  console.log('shell in DOM         :', where.hasShell);
  console.log('h1 elements          :', JSON.stringify(where.h1));
  console.log('\n--- visible text ---\n' + where.visibleText);
  console.log('\n--- pageerror (%d) ---', errors.length);
  errors.slice(0, 8).forEach((e) => console.log('  ' + e));
  console.log('\n--- console error/warn (%d) ---', console_.length);
  console_.slice(0, 12).forEach((e) => console.log('  ' + e));
  console.log('\n--- failed requests (%d) ---', failed.length);
  failed.slice(0, 12).forEach((e) => console.log('  ' + e));

  await ctx.close();
  await browser.close();
  server.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
