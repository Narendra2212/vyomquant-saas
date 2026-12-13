#!/usr/bin/env node
/**
 * scripts/validate-seo.mjs — pre-release technical SEO gate.
 *
 * WHY A SCRIPT AND NOT ONLY UNIT TESTS
 * ====================================
 * `tests/unit/seoCanonical.test.jsx` checks the SOURCE. This checks the BUILD: `dist/`, as
 * uploaded to S3. Those are different artifacts and the gap between them is real — Vite
 * transforms `index.html` and copies `public/` verbatim, and either step can drop or
 * rewrite a tag the source tests were happy with. A release gate has to read the bytes
 * that will actually be served.
 *
 * WHAT IT IS FOR, CONCRETELY
 * ==========================
 * Two defects reached production undetected, both invisible from inside the running app:
 *   1. Every SEO URL named `https://vyomquant.in`, whose TLS handshake FAILS, so crawlers
 *      were pointed at an address that cannot be fetched.
 *   2. `index.html`'s single static canonical named the HOMEPAGE, and CloudFront serves
 *      that document for every path, so eight public pages declared themselves duplicates
 *      of `/`.
 * Neither produces a console error, a failed request or a visible symptom.
 *
 * USAGE
 *   node scripts/validate-seo.mjs                 # validates ./dist as well as source
 *   node scripts/validate-seo.mjs --dist <path>   # explicit build directory
 *   node scripts/validate-seo.mjs --skip-dist     # source only, when no build exists
 *
 * EXIT CODES
 *   0  no critical failures (warnings allowed)
 *   1  at least one critical failure
 *   2  could not run (missing dist, unreadable file)
 *
 * SEVERITY IS NOT DECORATION. `critical` means a crawler is actively misdirected or a
 * public page is at risk of being dropped from the index; `warning` means worth a look but
 * misdirects nobody. Only critical fails the gate, so this can join CI without turning
 * advisory findings into release blockers.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  CANONICAL_ORIGIN,
  PRIVATE_PATH_PREFIXES,
  PUBLIC_PAGES,
  SITEMAP_PAGES,
  SITEMAP_URL,
} from '../src/seo/canonical.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const skipDist = argv.includes('--skip-dist');
const distFlag = argv.indexOf('--dist');
const DIST = path.resolve(ROOT, distFlag === -1 ? 'dist' : (argv[distFlag + 1] ?? 'dist'));

const findings = [];
const critical = (check, detail) => findings.push({ severity: 'critical', check, detail });
const warning = (check, detail) => findings.push({ severity: 'warning', check, detail });
const pass = (check, detail) => findings.push({ severity: 'pass', check, detail });

function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
}

/*
 * The apex host, matched only where it is a real URL.
 *
 * The lookahead requires a host boundary after `.in`, so `https://vyomquant.in/legal` and a
 * bare `https://vyomquant.in` match, while `https://www.vyomquant.in` and
 * `https://app.vyomquant.in` do not. Without it this would flag the very host it checks for.
 */
const APEX_URL = /https:\/\/vyomquant\.in(?=["'/\s<),]|$)/g;

/* ── canonical, Open Graph, title, description, JSON-LD ───────────────────── */

function checkIndexHtml(html, label) {
  const canonical = html.match(/<link\s+rel="canonical"\s+href="([^"]*)"/i);
  if (canonical === null) {
    critical(`${label}: canonical tag`, 'no <link rel="canonical"> present');
  } else if (canonical[1] !== `${CANONICAL_ORIGIN}/`) {
    critical(`${label}: canonical host`, `expected "${CANONICAL_ORIGIN}/", found "${canonical[1]}"`);
  } else {
    pass(`${label}: canonical host`, canonical[1]);
  }

  for (const [prop, name] of [['og:url', 'Open Graph URL'], ['twitter:url', 'Twitter URL']]) {
    const m = html.match(new RegExp(`<meta\\s+property="${prop}"\\s+content="([^"]*)"`, 'i'));
    if (m === null) warning(`${label}: ${name}`, `<meta property="${prop}"> is absent`);
    else if (m[1] !== `${CANONICAL_ORIGIN}/`) {
      critical(`${label}: ${name}`, `expected "${CANONICAL_ORIGIN}/", found "${m[1]}"`);
    } else pass(`${label}: ${name}`, m[1]);
  }

  const title = html.match(/<title>([^<]*)<\/title>/i);
  if (title === null || title[1].trim() === '') {
    critical(`${label}: page title`, '<title> is missing or empty');
  } else pass(`${label}: page title`, title[1].trim());

  const description = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
  if (description === null || description[1].trim() === '') {
    critical(`${label}: meta description`, 'meta description is missing or empty');
  } else if (description[1].length < 50) {
    warning(`${label}: meta description`, `only ${description[1].length} characters`);
  } else pass(`${label}: meta description`, `${description[1].length} characters`);

  const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/i);
  if (ld === null) {
    warning(`${label}: structured data`, 'no JSON-LD block found');
  } else {
    try {
      const parsed = JSON.parse(ld[1]);
      if (parsed.url === undefined) {
        warning(`${label}: structured data url`, 'JSON-LD declares no "url"');
      } else if (parsed.url !== `${CANONICAL_ORIGIN}/`) {
        critical(`${label}: structured data url`, `expected "${CANONICAL_ORIGIN}/", found "${parsed.url}"`);
      } else pass(`${label}: structured data url`, parsed.url);
    } catch (error) {
      critical(`${label}: structured data`, `JSON-LD does not parse: ${error.message}`);
    }
  }

  // Scoped to the SEO tags: the surrounding comments discuss the apex deliberately, and
  // flagging prose would make this check untrustworthy and therefore ignored.
  const seoTags = [
    ...html.matchAll(/<link\s+rel="canonical"[^>]*>/gi),
    ...html.matchAll(/<meta\s+property="(?:og|twitter):url"[^>]*>/gi),
    ...html.matchAll(/"url"\s*:\s*"[^"]*"/g),
  ].map((m) => m[0]).join('\n');
  const apexHits = seoTags.match(APEX_URL);
  if (apexHits !== null) {
    critical(`${label}: apex host in SEO tags`,
      `${apexHits.length} reference(s) to https://vyomquant.in, which fails its TLS handshake`);
  } else pass(`${label}: apex host in SEO tags`, 'none');
}

/* ── sitemap ──────────────────────────────────────────────────────────────── */

function checkSitemap(xml, label) {
  if (!xml.trimStart().startsWith('<?xml')) {
    critical(`${label}: XML declaration`, 'file does not begin with <?xml');
  }

  // A double hyphen inside a comment makes the document unparseable and Google rejects a
  // malformed sitemap outright. An earlier draft of this very sitemap did exactly that.
  for (const comment of xml.matchAll(/<!--([\s\S]*?)-->/g)) {
    if (comment[1].includes('--')) {
      critical(`${label}: XML comment`,
        'a comment contains "--", forbidden by the XML spec; the document will not parse');
      break;
    }
  }

  const rootMatch = xml.match(/<urlset\b([^>]*)>/);
  if (rootMatch === null) {
    critical(`${label}: root element`, 'no <urlset> element');
    return;
  }
  if (!rootMatch[1].includes('http://www.sitemaps.org/schemas/sitemap/0.9')) {
    critical(`${label}: urlset xmlns`, 'missing the sitemap 0.9 namespace');
  } else pass(`${label}: urlset xmlns`, 'sitemap 0.9');

  const opens = (xml.match(/<url>/g) || []).length;
  const closes = (xml.match(/<\/url>/g) || []).length;
  if (opens !== closes) critical(`${label}: unbalanced tags`, `${opens} <url> vs ${closes} </url>`);

  const locs = [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1].trim());
  if (locs.length === 0) {
    critical(`${label}: entries`, 'sitemap contains no <loc> entries');
    return;
  }

  for (const loc of locs) {
    if (!loc.startsWith(`${CANONICAL_ORIGIN}/`) && loc !== CANONICAL_ORIGIN) {
      critical(`${label}: entry host`, `"${loc}" is not on ${CANONICAL_ORIGIN}`);
    }
    try {
      if (new URL(loc).protocol !== 'https:') {
        critical(`${label}: entry scheme`, `"${loc}" is not https`);
      }
    } catch {
      critical(`${label}: entry URL`, `"${loc}" is not a valid absolute URL`);
    }
  }

  const duplicates = locs.filter((loc, i) => locs.indexOf(loc) !== i);
  if (duplicates.length > 0) critical(`${label}: duplicate entries`, [...new Set(duplicates)].join(', '));
  else pass(`${label}: duplicate entries`, 'none');

  // The check that catches a well-meaning edit adding the dashboard to "help it get found".
  for (const loc of locs) {
    const pathname = loc.slice(CANONICAL_ORIGIN.length) || '/';
    for (const prefix of PRIVATE_PATH_PREFIXES) {
      if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
        critical(`${label}: private route advertised`, `"${loc}" is under ${prefix}`);
      }
    }
  }

  for (const authPath of ['/signin', '/signup']) {
    if (locs.includes(`${CANONICAL_ORIGIN}${authPath}`)) {
      warning(`${label}: authentication page listed`,
        `"${authPath}" is in the sitemap; a sitemap lists pages worth ranking`);
    }
  }

  const expected = SITEMAP_PAGES.map((p) => p.url);
  if (locs.length !== expected.length || locs.some((loc, i) => loc !== expected[i])) {
    critical(`${label}: drift from src/seo/canonical.js`,
      `sitemap has [${locs.join(', ')}]; SITEMAP_PAGES expects [${expected.join(', ')}]`);
  } else pass(`${label}: matches SITEMAP_PAGES`, `${locs.length} URLs`);

  const apexHits = xml.match(APEX_URL);
  if (apexHits !== null) {
    critical(`${label}: apex host`, `${apexHits.length} reference(s) to https://vyomquant.in`);
  }
}

/* ── robots.txt ───────────────────────────────────────────────────────────── */

function checkRobots(text, label) {
  const sitemapLines = text.split('\n').filter((line) => /^Sitemap:/i.test(line.trim()));
  if (sitemapLines.length === 0) critical(`${label}: sitemap declaration`, 'no Sitemap: line');
  else if (sitemapLines.length > 1) {
    warning(`${label}: sitemap declaration`, `${sitemapLines.length} Sitemap: lines`);
  }

  for (const line of sitemapLines) {
    const url = line.split(/:\s*/).slice(1).join(':').trim();
    if (url !== SITEMAP_URL) critical(`${label}: sitemap URL`, `expected "${SITEMAP_URL}", found "${url}"`);
    else pass(`${label}: sitemap URL`, url);
  }

  if (!/^User-agent:/im.test(text)) critical(`${label}: user-agent`, 'no User-agent line');

  const missing = PRIVATE_PATH_PREFIXES.filter(
    (prefix) => !new RegExp(`^Disallow:\\s*${prefix}`, 'm').test(text),
  );
  if (missing.length > 0) {
    critical(`${label}: private routes crawlable`, `no Disallow for ${missing.join(', ')}`);
  } else pass(`${label}: private routes disallowed`, PRIVATE_PATH_PREFIXES.join(' '));

  if (/^Disallow:\s*\/\s*$/m.test(text)) {
    critical(`${label}: site-wide Disallow`, '"Disallow: /" blocks the entire site from search');
  }
}

/* ── the route metadata table ─────────────────────────────────────────────── */

function checkRouteTable() {
  const canonicals = new Map();
  const titles = new Map();

  for (const page of PUBLIC_PAGES) {
    const url = page.path === '/' ? `${CANONICAL_ORIGIN}/` : `${CANONICAL_ORIGIN}${page.path}`;
    if (canonicals.has(url)) {
      critical('route table: duplicate canonical',
        `"${url}" is produced by both ${canonicals.get(url)} and ${page.path}`);
    }
    canonicals.set(url, page.path);

    if (typeof page.title !== 'string' || page.title.trim() === '') {
      critical('route table: missing title', `${page.path} has no title`);
    } else if (titles.has(page.title)) {
      critical('route table: duplicate title',
        `${page.path} and ${titles.get(page.title)} share "${page.title}"`);
    } else {
      titles.set(page.title, page.path);
      if (page.title.length > 65) {
        warning('route table: long title',
          `${page.path} is ${page.title.length} characters; Google truncates near 60`);
      }
    }

    if (typeof page.description !== 'string' || page.description.trim() === '') {
      critical('route table: missing description', `${page.path} has no meta description`);
    } else if (page.description.length < 50) {
      warning('route table: short description', `${page.path} is ${page.description.length} characters`);
    }
  }

  pass('route table: unique canonicals', `${canonicals.size} public pages`);

  for (const page of PUBLIC_PAGES) {
    for (const prefix of PRIVATE_PATH_PREFIXES) {
      if (page.path === prefix || page.path.startsWith(`${prefix}/`)) {
        critical('route table: contradiction',
          `public page ${page.path} is under the private prefix ${prefix}`);
      }
    }
  }
}

/* ── one <h1> per public page ─────────────────────────────────────────────── */

/**
 * Which component file backs each public route.
 *
 * SOURCE-LEVEL, AND THE LIMIT IS STATED RATHER THAN HIDDEN. This app is client-rendered
 * with no SSR or prerender step, so fetching a URL returns `index.html` with an empty
 * `<div id="root">` and no heading at all — a fetch-based heading check would be measuring
 * nothing. A real rendered check needs a browser, and the repository already has one for
 * exactly this: `.github/workflows/14-a11y.yml` drives every route through Playwright with
 * axe-core. What can be established without a browser is that the component each public
 * route renders still contains a page-level heading, and that is what this does. A route
 * whose component loses its `<h1>` is caught here; one whose `<h1>` fails to render for a
 * runtime reason is caught there.
 *
 * `PageHeader` counts, because `components/ds/PageHeader.jsx` renders the page's only
 * `<h1>` from its required `title` prop and throws in development when that prop is blank.
 */
const H1_SOURCES = Object.freeze({
  '/': ['src/components/landing/Hero.jsx'],
  '/download': ['src/components/download/DownloadPage.jsx'],
  '/marketplace': ['src/pages/StrategyMarketplace.jsx'],
  '/legal/terms': ['src/components/legal/LegalPage.jsx'],
  '/legal/privacy': ['src/components/legal/LegalPage.jsx'],
  '/legal/risk': ['src/components/legal/LegalPage.jsx'],
  '/legal/refund': ['src/components/legal/LegalPage.jsx'],
  '/signin': ['src/pages/AuthPage.jsx'],
  '/signup': ['src/pages/AuthPage.jsx'],
});

function checkHeadings() {
  for (const page of PUBLIC_PAGES) {
    const sources = H1_SOURCES[page.path];
    if (sources === undefined) {
      warning('headings: unmapped route',
        `${page.path} has no entry in H1_SOURCES, so its heading was not checked`);
      continue;
    }
    const hasHeading = sources.some((relative) => {
      const source = readOrNull(path.join(ROOT, relative));
      if (source === null) {
        critical('headings: missing component', `${relative} (for ${page.path}) not found`);
        return false;
      }
      return /<h1[\s>]/.test(source) || /<PageHeader[\s>]/.test(source);
    });
    if (!hasHeading) {
      critical('headings: no h1',
        `${page.path} renders no <h1> and no <PageHeader> (checked ${sources.join(', ')})`);
    } else pass('headings: h1 present', page.path);
  }
}

/* ── report ───────────────────────────────────────────────────────────────── */

function report() {
  const criticals = findings.filter((f) => f.severity === 'critical');
  const warnings = findings.filter((f) => f.severity === 'warning');
  const passes = findings.filter((f) => f.severity === 'pass');
  const line = '='.repeat(78);

  console.log(`\n${line}`);
  console.log('TECHNICAL SEO VALIDATION');
  console.log(`canonical origin : ${CANONICAL_ORIGIN}`);
  console.log(`public pages     : ${PUBLIC_PAGES.length}  (${SITEMAP_PAGES.length} in sitemap)`);
  console.log(line);

  if (criticals.length > 0) {
    console.log('\nCRITICAL');
    for (const f of criticals) console.log(`  x  ${f.check}\n     ${f.detail}`);
  }
  if (warnings.length > 0) {
    console.log('\nWARNINGS');
    for (const f of warnings) console.log(`  !  ${f.check}\n     ${f.detail}`);
  }
  if (passes.length > 0) {
    console.log('\nPASSED');
    for (const f of passes) console.log(`  .  ${f.check}: ${f.detail}`);
  }

  console.log(`\n${line}`);
  console.log(`${passes.length} passed, ${warnings.length} warning(s), ${criticals.length} critical`);
  console.log(line);

  if (criticals.length > 0) {
    console.log('\nFAILED. A critical finding means a crawler is misdirected or a public page'
      + '\nis at risk of being dropped from the index. Warnings do not fail this gate.\n');
    return 1;
  }
  console.log('\nOK. No critical technical SEO failures.\n');
  return 0;
}

function main() {
  checkRouteTable();
  checkHeadings();

  const srcSitemap = readOrNull(path.join(ROOT, 'public/sitemap.xml'));
  if (srcSitemap === null) critical('public/sitemap.xml', 'file not found');
  else checkSitemap(srcSitemap, 'public/sitemap.xml');

  const srcRobots = readOrNull(path.join(ROOT, 'public/robots.txt'));
  if (srcRobots === null) critical('public/robots.txt', 'file not found');
  else checkRobots(srcRobots, 'public/robots.txt');

  const srcIndex = readOrNull(path.join(ROOT, 'index.html'));
  if (srcIndex === null) critical('index.html', 'file not found');
  else checkIndexHtml(srcIndex, 'index.html');

  if (skipDist) {
    warning('dist/', 'skipped via --skip-dist; the shipped bytes were not validated');
  } else if (!fs.existsSync(DIST)) {
    console.error(`\nERROR: ${DIST} does not exist. Run \`npm run build\` first, or pass`
      + ' --skip-dist\nto validate only the source artifacts.\n');
    process.exit(2);
  } else {
    // THE BUILT OUTPUT IS THE POINT: Vite transforms index.html and copies public/
    // verbatim, and this is the only place both can be checked as they will be served.
    const distIndex = readOrNull(path.join(DIST, 'index.html'));
    if (distIndex === null) critical('dist/index.html', 'not found in the build output');
    else checkIndexHtml(distIndex, 'dist/index.html');

    const distSitemap = readOrNull(path.join(DIST, 'sitemap.xml'));
    if (distSitemap === null) critical('dist/sitemap.xml', 'not copied into the build output');
    else checkSitemap(distSitemap, 'dist/sitemap.xml');

    const distRobots = readOrNull(path.join(DIST, 'robots.txt'));
    if (distRobots === null) critical('dist/robots.txt', 'not copied into the build output');
    else checkRobots(distRobots, 'dist/robots.txt');
  }

  process.exit(report());
}

main();
