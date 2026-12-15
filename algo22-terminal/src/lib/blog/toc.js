/**
 * src/lib/blog/toc.js — build a table of contents from the rendered article.
 *
 * READ FROM THE DOM, NOT FROM A SECOND LIST. The obvious alternative is a `toc:` array in
 * frontmatter, and it is wrong: it is a copy of the headings that drifts the first time
 * someone edits a heading and forgets the list, producing a contents panel that links to
 * anchors which no longer exist. The headings in the prose ARE the source; `rehype-slug`
 * has already given each one a stable `id` at build time, so this reads what the reader
 * actually sees.
 *
 * H2 and H3 only. H4 and deeper exist in long articles but a four-level contents panel is a
 * navigation aid nobody uses, and flattening them into the H3 tier would misreport the
 * document's structure.
 */

/**
 * @typedef {object} TocEntry
 * @property {string} id    the heading's DOM id, used as the anchor target
 * @property {string} text  the heading's visible text
 * @property {2|3} depth
 */

/**
 * Extract headings from a rendered container.
 *
 * @param {HTMLElement | null} container
 * @returns {TocEntry[]}
 */
export function extractToc(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  const headings = container.querySelectorAll('h2[id], h3[id]');
  const entries = [];
  for (const heading of headings) {
    const text = (heading.textContent || '').trim();
    // A heading with an id but no text is a layout artefact, not a section. Linking to it
    // would put an empty row in the contents panel.
    if (text === '') continue;
    entries.push({
      id: heading.id,
      text,
      depth: heading.tagName === 'H2' ? 2 : 3,
    });
  }
  return entries;
}

/**
 * Which entry is the current section, given a scroll position.
 *
 * The LAST heading whose top edge is above the activation line wins. Using "the first
 * heading still below the line" instead is the common implementation and it highlights the
 * section the reader is approaching rather than the one they are reading.
 *
 * Returns `null` before the first heading is reached, so the panel shows nothing active
 * while the reader is still in the introduction rather than falsely highlighting section one.
 *
 * @param {TocEntry[]} entries
 * @param {(id: string) => ({top: number} | null)} measure  position lookup, injected for tests
 * @param {number} line  viewport offset treated as "here"
 * @returns {string | null}
 */
export function activeTocId(entries, measure, line = 120) {
  let active = null;
  for (const entry of entries) {
    const box = measure(entry.id);
    if (box === null) continue;
    if (box.top <= line) active = entry.id;
  }
  return active;
}

/**
 * Scroll progress through an element, clamped to 0..1.
 *
 * Measured against the element's own height rather than the document's, so site furniture
 * (navigation, footer, related articles) does not count as article the reader has finished.
 * Returns 0 for a zero-height element rather than dividing by zero.
 *
 * @param {{top: number, height: number}} box   element position relative to the viewport
 * @param {number} viewport                     viewport height
 * @returns {number}
 */
export function readingProgress(box, viewport) {
  const scrollable = box.height - viewport;
  if (!(scrollable > 0)) return box.top <= 0 ? 1 : 0;
  const consumed = -box.top;
  if (consumed <= 0) return 0;
  if (consumed >= scrollable) return 1;
  return consumed / scrollable;
}

export default { extractToc, activeTocId, readingProgress };
