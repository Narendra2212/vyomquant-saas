/*
 * tests/unit/seoStructuredData.test.js — the JSON-LD entity graph in index.html.
 *
 * WHY THIS EXISTS SEPARATELY FROM validate-seo.mjs
 * ===============================================
 * The validator is a script someone runs; this runs in CI on every pull request. Both
 * check the same properties on purpose, because the failure mode here is silent: a JSON-LD
 * block with a syntax error is not a rendering error and not a console warning. The page
 * looks perfect and the entity is simply invisible to every crawler. Nothing on the site
 * tells you.
 *
 * THE SPECIFIC DEFECT THAT PROMPTED THE REWRITE. `validate-seo.mjs` matched `ld+json`
 * ONCE and validated that block. With a single block that was complete; there are now
 * three, and a broken second or third passed. Every assertion below is therefore written
 * over ALL blocks rather than the first.
 *
 * WHAT IS DELIBERATELY ABSENT, AND MUST STAY ABSENT
 * ================================================
 * `aggregateRating` and `review`. SoftwareApplication is eligible for Google's software
 * rich result only WITH a rating, which is exactly the pressure that produces invented
 * ones. VyomQuant has collected no reviews, so every possible value is fabricated -- a
 * structured-data policy violation that risks a manual action against the whole site, and
 * a lie to the people it reaches. Accurate markup with no rich result beats invalid markup
 * with one, and that trade is asserted here rather than left to whoever is in a hurry.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CANONICAL_ORIGIN } from '../../src/seo/canonical.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = fs.readFileSync(
  path.resolve(__dirname, '../../index.html'),
  'utf-8',
);

/** Raw text of every JSON-LD block, in document order. */
function ldBlocks() {
  return [
    ...INDEX_HTML.matchAll(
      /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
    ),
  ].map((m) => m[1]);
}

let entities;

beforeAll(() => {
  entities = [];
  for (const raw of ldBlocks()) {
    const parsed = JSON.parse(raw);
    const nodes = Array.isArray(parsed['@graph']) ? parsed['@graph'] : [parsed];
    entities.push(...nodes);
  }
});

const byType = (type) => entities.find((e) => e['@type'] === type);

/* ───────────────────────────── every block parses ───────────────────────── */

describe('every JSON-LD block', () => {
  it('is present', () => {
    expect(ldBlocks().length).toBeGreaterThanOrEqual(3);
  });

  it('parses as JSON', () => {
    // Asserted per block so the failure names which one. A block that does not parse is
    // invisible to crawlers and visible to nobody else.
    ldBlocks().forEach((raw, index) => {
      expect(() => JSON.parse(raw), `block ${index + 1} does not parse`).not.toThrow();
    });
  });

  it('declares a schema.org context', () => {
    for (const raw of ldBlocks()) {
      expect(JSON.parse(raw)['@context']).toBe('https://schema.org');
    }
  });

  it('names the canonical host wherever it declares a url', () => {
    // A structured-data url on a different host splits the entity in a knowledge graph --
    // the same defect the canonical tags were fixed for.
    for (const node of entities) {
      if (node.url === undefined) continue;
      expect(node.url).toBe(`${CANONICAL_ORIGIN}/`);
    }
  });
});

/* ──────────────────────── the three entities and their links ────────────── */

describe('the entity graph', () => {
  it('describes the company, the product and the site', () => {
    expect(byType('Organization')).toBeDefined();
    expect(byType('SoftwareApplication')).toBeDefined();
    expect(byType('WebSite')).toBeDefined();
  });

  it('gives every entity a stable @id', () => {
    // Without an @id nothing can be referenced, which is what left these as unconnected
    // entities that merely happened to share a page.
    for (const node of entities) {
      expect(node['@id'], `${node['@type']} has no @id`).toMatch(
        new RegExp(`^${CANONICAL_ORIGIN}/#`),
      );
    }
  });

  it('declares no @id twice', () => {
    const ids = entities.map((e) => e['@id']);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('names the Organization as publisher of both the software and the site', () => {
    const orgId = byType('Organization')['@id'];
    expect(byType('SoftwareApplication').publisher).toEqual({ '@id': orgId });
    expect(byType('WebSite').publisher).toEqual({ '@id': orgId });
  });

  it('resolves every @id reference to an entity on the page', () => {
    // A reference to an id nothing declares is a dangling pointer: the relationship does
    // not exist in the merged graph and no tool reports it. This is the cost of describing
    // entities in separate blocks instead of nesting them, so it is checked.
    const declared = new Set(entities.map((e) => e['@id']));
    const dangling = [];
    for (const node of entities) {
      for (const [key, value] of Object.entries(node)) {
        const ref = value && typeof value === 'object' && !Array.isArray(value)
          ? value['@id'] : undefined;
        if (ref !== undefined && !declared.has(ref)) {
          dangling.push(`${node['@type']}.${key} -> ${ref}`);
        }
      }
    }
    expect(dangling).toEqual([]);
  });

  it('keeps the company nested inside no product node', () => {
    // The prior decision this preserves: `sameAs` is a statement about the company's
    // identity across the web, not about the application. Nesting would file a social
    // profile list under a product.
    const app = byType('SoftwareApplication');
    expect(app.sameAs).toBeUndefined();
    expect(typeof app.publisher).toBe('object');
    expect(app.publisher.name).toBeUndefined();
  });
});

/* ─────────────────────────── claims that must not appear ────────────────── */

describe('unverifiable claims', () => {
  it('declares no aggregateRating and no review, anywhere', () => {
    for (const node of entities) {
      expect(node.aggregateRating, `${node['@type']} declares a rating`).toBeUndefined();
      expect(node.review, `${node['@type']} declares a review`).toBeUndefined();
    }
  });

  it('declares no SearchAction, because no search URL exists', () => {
    // App.jsx registers no /search route and nothing reads ?q=. The blog's ArticleSearch
    // filters an in-memory index in the browser, so there is no address that returns
    // results for an arbitrary term. A template pointing at one would advertise an
    // endpoint that renders the shell.
    for (const node of entities) {
      const action = node.potentialAction;
      const actions = Array.isArray(action) ? action : action ? [action] : [];
      expect(actions.filter((a) => a['@type'] === 'SearchAction')).toEqual([]);
    }
  });

  it('claims only facts the repository can show are published', () => {
    // No address, contact point, founding date or registration identifier: the legal
    // documents are served from the backend, so none of those are published anywhere this
    // repository can verify. An unverifiable address in a knowledge graph is worse than
    // none, because it is the field a user would act on.
    const org = byType('Organization');
    for (const field of ['address', 'contactPoint', 'telephone', 'email',
                         'foundingDate', 'taxID', 'vatID', 'duns']) {
      expect(org[field], `Organization declares an unverified ${field}`).toBeUndefined();
    }
  });

  it('states the legal entity and the brand as different names', () => {
    const org = byType('Organization');
    expect(org.legalName).toBe('Aerora Dynamics Private Limited');
    expect(org.name).toBe('VyomQuant');
    expect(org.legalName).not.toBe(org.name);
  });
});

/* ────────────────────────── the product's own claims ────────────────────── */

describe('the SoftwareApplication', () => {
  it('claims only the platform that is actually served', () => {
    // `operatingSystem: "Web"` is deliberate and was corrected once already: no signed
    // desktop installer is downloadable, so naming Windows/macOS/Linux would be a claim
    // the download page itself contradicts.
    expect(byType('SoftwareApplication').operatingSystem).toBe('Web');
  });

  it('prices in the currency the backend actually publishes', () => {
    // subscription_engine.py sets PRICE_BASE_CURRENCY = "INR" and publishes one rupee
    // price list; every other currency is an FX conversion of it.
    const offer = byType('SoftwareApplication').offers;
    expect(offer.priceCurrency).toBe('INR');
    expect(offer.price).toBe('0');
  });
});
