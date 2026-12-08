/**
 * Custom indicators on the canvas (CI-01).
 *
 * A custom indicator is a saved group of blocks. Two pure operations live here:
 *
 *   selectionToDefinition  canvas selection -> the definition the API stores
 *   instantiateDefinition  stored definition -> fresh canvas nodes and edges to paste
 *
 * Inserting pastes ordinary registry blocks, so a strategy that uses a custom indicator is
 * validated, compiled and run exactly like any other. Each pasted node is tagged with
 * `ui.group` (presentation only, excluded from the strategy's identity hash) so the canvas
 * can show which saved indicator it came from.
 */
import { fromCanonical, SCHEMA_VERSION, toCanonical } from './canonicalGraph';

/** Categories a custom indicator may contain. The server enforces the same list. */
export const CUSTOM_INDICATOR_CATEGORIES = Object.freeze([
  'INDICATOR',
  'MATH',
  'LOGIC',
  'FEATURE_ENGINEERING',
]);

/** The server's block limit for one custom indicator. */
export const CUSTOM_INDICATOR_MAX_NODES = 40;

/** Why the selection cannot be saved, or null when it can. */
export function selectionRefusal(nodes) {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return 'Select one or more blocks first (Shift + drag on the canvas, or Shift + click).';
  }
  if (nodes.length > CUSTOM_INDICATOR_MAX_NODES) {
    return `A custom indicator can hold at most ${CUSTOM_INDICATOR_MAX_NODES} blocks; ${nodes.length} are selected.`;
  }
  const refused = nodes.find(
    (node) => !CUSTOM_INDICATOR_CATEGORIES.includes(node?.data?.category),
  );
  if (refused) {
    const label = refused.data?.label || refused.data?.block_id || refused.id;
    return (
      `'${label}' cannot go in a custom indicator. Only indicator, maths, logic and feature ` +
      'blocks can: leave market feeds, models and order blocks out of the selection.'
    );
  }
  return null;
}

/**
 * Build the definition for the selected nodes. Only edges with both ends inside the
 * selection are kept; positions are made relative to the selection's top-left corner.
 */
export function selectionToDefinition(nodes, edges) {
  const ids = new Set(nodes.map((node) => node.id));
  const inner = (edges || []).filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  const graph = toCanonical(nodes, inner);
  const minX = Math.min(...graph.nodes.map((n) => n.ui?.position?.x ?? 0));
  const minY = Math.min(...graph.nodes.map((n) => n.ui?.position?.y ?? 0));
  return {
    nodes: graph.nodes.map((node) => {
      const ui = { ...(node.ui || {}) };
      delete ui.group;
      const position = ui.position || { x: 0, y: 0 };
      return { ...node, ui: { ...ui, position: { x: position.x - minX, y: position.y - minY } } };
    }),
    edges: graph.edges,
  };
}

/**
 * Canvas nodes and edges for one insertion of a saved indicator.
 *
 * @param {object} indicator A row from GET /api/custom-indicators.
 * @param {object} options
 * @param {() => string} options.mintNodeId Returns an unused node id on each call.
 * @param {string} options.instanceId Identifies this insertion (shared by its nodes).
 * @param {{x:number,y:number}} options.origin Where the group's top-left corner lands.
 */
export function instantiateDefinition(indicator, { mintNodeId, instanceId, origin }) {
  const definition = indicator?.definition || {};
  const idMap = new Map();
  for (const node of definition.nodes || []) idMap.set(node.id, mintNodeId());
  const group = { id: instanceId, name: indicator.name, custom_indicator_id: indicator.id };

  const nodes = (definition.nodes || []).map((node) => {
    const position = node.ui?.position || { x: 0, y: 0 };
    return {
      ...node,
      id: idMap.get(node.id),
      ui: {
        ...(node.ui || {}),
        position: { x: origin.x + position.x, y: origin.y + position.y },
        group,
      },
    };
  });
  const edges = (definition.edges || []).map((edge, index) => ({
    ...edge,
    id: `${instanceId}-e${index + 1}`,
    source: idMap.get(edge.source),
    target: idMap.get(edge.target),
  }));
  const restored = fromCanonical({ schema_version: SCHEMA_VERSION, nodes, edges });
  return { ...restored, idMap };
}

/** The open inputs a freshly inserted indicator needs wired, in the canvas's new ids. */
export function pendingInputs(indicator, idMap) {
  return (indicator?.definition?.inputs || []).map((input) => ({
    ...input,
    node_id: idMap.get(input.node_id) || input.node_id,
  }));
}
