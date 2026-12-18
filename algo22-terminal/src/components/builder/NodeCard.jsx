/**
 * NodeCard.jsx — one strategy block's card, as the builder canvas draws it.
 *
 * Extracted from `pages/StrategyBuilder.jsx` so the landing page's builder showcase draws the
 * same card the builder does (audit F7; docs/redesign/IDENTITY.md D4: "real product interface
 * only, built in code from real components"). The markup, styles and accessible names are the
 * ones `DynamicNode` rendered; nothing was restyled in the move.
 *
 * It knows nothing about React Flow. Ports are drawn by the caller through `renderInputPort` and
 * `renderOutputPort`, `(port, index, total, color, top) => node`, where `top` is the
 * handle's CSS `top` from `portTop`: the builder passes React Flow
 * `Handle`s with its drag-legality logic, and the landing page passes plain dots. That keeps
 * `reactflow` out of the landing bundle.
 */

import { useState } from 'react';
import { Lock } from 'lucide-react';

import { token } from '../../design/tokens';
import { stageBandFor } from '../../design/semantic';
import { getCategoryIcon } from '../../lib/blockRegistry';
import { SEVERITY_ERROR, SEVERITY_WARNING, markerLabel } from '../../lib/graphValidation';

/**
 * The node chrome. `severity` is the backend report's verdict for this node; `unvalidated`
 * says the graph has changed since the last verdict, drawn as the design's dotted border.
 * Neither state is carried by the border alone — `NodeCard` also renders the count and
 * the severity as text with an accessible name.
 *
 * `color` and `bandBorder` are the node's stage band edge (§9.1). The body is
 * `surface.raised` for **every** stage, so the only colour on a node is its band edge and
 * its validation marker (Requirement 1.5). A stage is told apart by its lane, its number,
 * its name and its icon — never by a body tint.
 */
export const NodeFrame = ({
  children,
  color,
  bandBorder = 'solid',
  selected = false,
  hasError = false,
  severity = null,
  unvalidated = false,
  interactive = true,
}) => {
  const [hoverState, setIsHovered] = useState(false);
  // A card that is only shown (the landing showcase) has no hover state: nothing to point at,
  // and a border or shadow that changed under the pointer would be motion the page does not own.
  const isHovered = interactive && hoverState;
  const borderColor =
    severity === SEVERITY_ERROR || hasError
      ? token.status.error.fg
      : severity === SEVERITY_WARNING
        ? token.status.warning.fg
        : selected
          ? token.brand.base
          : isHovered
            ? color
            : // 0x90 / 0xff ≈ 56%. `color` is a `var()` token, so the old `color + '90'` was
              // invalid CSS and the browser dropped the whole border: cards had no border at
              // rest and gained 2px on hover, which moved the card.
              `color-mix(in srgb, ${color} 56%, transparent)`;
  // The band's border style is stage 4's and the Unresolved band's fourth axis, so those two
  // are distinguishable without a hue of their own. A validation state outranks it: an
  // unvalidated node keeps the dotted border it has today.
  const borderStyle = unvalidated && severity === null && !hasError ? 'dotted' : bandBorder;
  const shadowStyle = selected
    ? `0 0 0 2px ${token.brand.base}, ${token.shadow.raised}`
    : isHovered
      ? token.shadow.raised
      : token.shadow.panel;

  return (
    <div
      onMouseEnter={interactive ? () => setIsHovered(true) : undefined}
      onMouseLeave={interactive ? () => setIsHovered(false) : undefined}
      style={{
        minWidth: 170,
        background: token.surface.raised,
        border: `2px ${borderStyle} ${borderColor}`,
        borderRadius: token.radius.lg,
        color: token.content.primary,
        padding: '8px 10px',
        boxShadow: shadowStyle,
        fontFamily: token.font.mono,
        transition: interactive ? token.transition.base : undefined,
        cursor: interactive ? 'pointer' : 'default',
        position: 'relative',
      }}
    >
      {children}
    </div>
  );
};

/** Evenly spaced handle offsets, so a block with several ports has several reachable handles. */
export const handleOffset = (index, total) => `${((index + 1) / (total + 1)) * 100}%`;

/** Height of one named-port row, in px. The handle on that row is centred on it. */
export const PORT_ROW_PX = 16;
/** `NodeFrame`'s vertical padding, in px: the rows sit directly on it. */
const FRAME_PADDING_Y_PX = 8;

/**
 * Where a port's handle goes, as a CSS `top` (both renderers centre on it with a -50% shift).
 *
 * A side with ONE port keeps the evenly spaced offset: one dot needs no name. A side with two
 * or more draws a named row per port at the foot of the card (Phase 3, B2: a DATA block's six
 * outputs used to be six identical unlabelled dots), and each handle is centred on its own row.
 * The rows are the card's last child, so their position is known from the bottom edge
 * whatever the card shows above them (a marker, a runtime state, a lock).
 */
export const portTop = (index, total, rowCount) =>
  total >= 2
    ? `calc(100% - ${FRAME_PADDING_Y_PX + (rowCount - 1 - index) * PORT_ROW_PX + PORT_ROW_PX / 2}px)`
    : handleOffset(index, total);

/**
 * The named-port rows: inputs on the left, outputs on the right, one row per port index.
 * `aria-hidden`: each handle already carries `Input port <name> of type <TYPE>` as its
 * accessible name, so reading the rows too would say every port twice. Names are the
 * registry's own `port` field, so nothing here is invented.
 */
function PortRows({ inputs, outputs, rowCount }) {
  if (rowCount === 0) return null;
  const left = inputs.length >= 2 ? inputs : [];
  const right = outputs.length >= 2 ? outputs : [];
  const cell = (port, direction) => (
    <span
      data-testid="node-port-label"
      data-port-direction={direction}
      data-port-name={port.port}
      title={`${port.port}: ${port.type}`}
      style={{
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        textAlign: direction === 'in' ? 'left' : 'right',
        color: token.content.secondary,
      }}
    >
      {port.port}
    </span>
  );
  return (
    <div
      aria-hidden="true"
      data-testid="node-port-rows"
      className="text-micro"
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
        gridAutoRows: `${PORT_ROW_PX}px`,
        alignItems: 'center',
        columnGap: 8,
        marginTop: 4,
        lineHeight: `${PORT_ROW_PX}px`,
      }}
    >
      {Array.from({ length: rowCount }, (_, index) => (
        <div key={index} style={{ display: 'contents' }}>
          {left[index] ? cell(left[index], 'in') : <span />}
          {right[index] ? cell(right[index], 'out') : <span />}
        </div>
      ))}
    </div>
  );
}

/**
 * A colour for one runtime state (task 8.5).
 *
 * An addition to the reading, never the reading itself: the label word and the bar count are
 * text in the same element, and the accessible name carries both. A state this build does not
 * know gets the neutral tone rather than a passing one.
 */
const runtimeTone = (state) => {
  if (state === 'READY') return token.brand.base;
  if (state === 'WARMING' || state === 'TRAINING') return token.status.warning.fg;
  if (state === 'AWAITING_MODEL' || state === 'NOT_READY') return token.content.secondary;
  return token.content.muted;
};

/**
 * One canvas node's card, drawn from the descriptor recorded on the node.
 *
 * Each declared port is drawn by the caller, `(port, index, total, color, top) => node`. The
 * builder's `DynamicNode` draws a React Flow `Handle` per port, with its drag-legality state;
 * the landing showcase draws a plain dot. `interactive={false}` drops the hover state, the
 * pointer cursor and the transition, for a card that is only shown.
 */
export function NodeCard({
  id,
  data,
  selected = false,
  renderInputPort = () => null,
  renderOutputPort = () => null,
  interactive = true,
}) {
  const category = typeof data.category === 'string' && data.category.trim() !== ''
    ? data.category.trim()
    : null;
  /*
    §9.1's two authorities, kept apart. The stage band decides *layout* — the number, the lane
    and the border style; the category decides *identity* — the name and the icon. A category
    this build does not recognise resolves to the neutral sixth band and still draws, with its
    real name on it: a block the backend says exists must be drawable.
  */
  const band = stageBandFor(category);
  const categoryName = category === null ? 'not reported' : category.replace(/_/g, ' ');
  const StageIcon = getCategoryIcon(category);
  const color = band.fg;
  const inputs = Array.isArray(data.inputs) ? data.inputs : [];
  const outputs = Array.isArray(data.outputs) ? data.outputs : [];
  const marker = data.validation || null;
  const hasError = Boolean(data.hasError) || (marker !== null && marker.severity === SEVERITY_ERROR);
  const rowCount = Math.max(
    inputs.length >= 2 ? inputs.length : 0,
    outputs.length >= 2 ? outputs.length : 0,
  );

  return (
    <NodeFrame
      color={color}
      bandBorder={band.border}
      selected={selected}
      hasError={hasError}
      severity={marker ? marker.severity : null}
      unvalidated={Boolean(data.unvalidated)}
      interactive={interactive}
    >
      {inputs.map((port, index) =>
        renderInputPort(port, index, inputs.length, color, portTop(index, inputs.length, rowCount)))}

      {/*
        The node's stage band strip: the stage number, the stage icon and the category's own
        name (§9.1). All three are text or glyph, and the bottom rule is the one place a stage
        spends colour on a node — the body underneath is `surface.raised` whatever the stage.
      */}
      <div
        data-testid="node-stage"
        data-node-id={id}
        data-stage-id={band.id}
        data-stage-order={band.order}
        data-category={category || undefined}
        aria-label={`Stage ${band.order} ${band.label}; block category ${categoryName}`}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '4px',
          marginBottom: '4px',
          paddingBottom: '3px',
          borderBottom: `1px ${band.border} ${color}`,
          color,
          letterSpacing: 1,
          // Requirement 3.3 — `uppercase` STAYS, and it covers both children. `band.label` is two
          // words at most and the transform does real work on it. On `categoryName` it is mostly a
          // NO-OP: the value is `category.replace(/_/g, ' ')` over a constant the registry serves
          // in caps, so `FEATURE ENGINEERING` was already capitals in the source string and the
          // class transforms nothing. The one case it does transform is `not reported`, two words,
          // which is inside the ceiling — so there is no readability win to claim on this line,
          // and no reason to remove it either. `aria-label` above spells both out unchanged.
          textTransform: 'uppercase',
        }}
      >
        <StageIcon size={10} aria-hidden="true" />
        <span className="text-micro" data-testid="node-stage-label">
          {band.order} · {band.label}
        </span>
        <span
          className="text-micro"
          data-testid="node-category"
          style={{ marginLeft: 'auto', color: token.content.secondary }}
        >
          {categoryName}
        </span>
      </div>
      <div className="text-body" style={{ fontWeight: 900 }}>{data.label || data.block_id}</div>
      {/*
        `content.secondary`, not `content.muted`: muted on `surface.raised` measured 3.01:1 at
        10px (axe, dark theme), under the 4.5:1 floor. Found when the landing page's builder
        showcase put this card in front of the landing accessibility gate, which allows nothing.
      */}
      <div className="text-micro" style={{ color: token.content.secondary }}>{data.block_id}</div>
      {data.ui && data.ui.group && typeof data.ui.group.name === 'string' ? (
        // CI-01: which saved custom indicator this block was inserted from. Presentation only.
        <div
          className="text-micro"
          data-testid="node-custom-indicator"
          style={{ color: token.brand.base, fontWeight: 600 }}
        >
          ◆ {data.ui.group.name}
        </div>
      ) : null}

      {/*
        ML-01. A trained model is not a deterministic indicator: its output was learned
        from historical data, and the checksum/schema/performance gates in
        `model_readiness.py` only prove it is intact and above a minimum quality bar —
        never that it will keep working. The badge is persistent (every ML_DL node,
        always visible on the canvas, not only in the inspector) and in words, mirroring
        `RiskSettings.jsx`'s "Not enforced yet" disclosures rather than a colour alone.
      */}
      {category === 'ML_DL' && (
        <div
          data-testid="node-trained-model-badge"
          data-node-id={id}
          aria-label={`Block ${id} is a trained model: past performance does not guarantee future results`}
          title="This block's output is learned from historical data, not a fixed formula. Past performance does not guarantee future results."
          className="text-micro font-semibold"
          style={{ marginTop: '3px', color: token.content.secondary, whiteSpace: 'normal' }}
        >
          Trained model — past performance does not guarantee future results
        </div>
      )}

      {/*
        The node marker (Requirement 8.10). Severity *and* count are text, and the badge
        carries its own accessible name, so nothing here is signalled by colour alone. The
        first `fix_hint` is shown inline; the full list lives in the issues panel.
      */}
      {marker && (
        <div
          data-testid="node-marker"
          data-node-id={id}
          data-severity={marker.severity}
          data-issue-count={marker.count}
          data-source={marker.source}
          data-codes={marker.codes.join(' ')}
          aria-label={`Block ${id}: ${markerLabel(marker)}`}
          title={marker.issues.map((issue) => issue.fix_hint || issue.message).join('\n')}
          className="text-micro"
          style={{
            marginTop: '3px',
            color: marker.severity === SEVERITY_ERROR ? token.status.error.fg : token.status.warning.fg,
            fontWeight: 700,
          }}
        >
          <span aria-hidden="true">{marker.severity === SEVERITY_ERROR ? '✕' : '⚠'} </span>
          {markerLabel(marker)}
        </div>
      )}
      {marker && marker.issues[0] && (
        <div className="text-micro" style={{ color: token.content.secondary, marginTop: '2px', whiteSpace: 'normal' }}>
          {/* Backend text, verbatim (Requirement 8.9). */}
          {marker.issues[0].fix_hint || marker.issues[0].message}
        </div>
      )}
      {!marker && hasError && (
        <div className="text-micro" style={{ color: token.status.error.fg, marginTop: '2px' }}>
          ⚠ {data.errorMessage || 'Error'}
        </div>
      )}

      {/*
        The runtime state (task 8.5, Requirement 20.12). Four facts, in the backend's own
        words: warming with a bar count, ready, awaiting a model, training with an epoch
        counter — plus the deployed lock, which is a property of the version and is shown
        on the node as the affordance `design.md`'s Visual states table asks for.

        Everything here is text, and every figure comes from the frame. Nothing on this
        node decides whether a block is warming, how many bars it still needs, or whether
        the canvas is locked: `dag_engine` decides the first two and `strategy_lifecycle`
        the third, and re-deciding either here is how the canvas would come to disagree
        with the runtime it is describing.
      */}
      {data.runtime && data.runtime.known && (
        <div
          data-testid="node-runtime-state"
          data-node-id={id}
          data-runtime-state={data.runtime.state}
          data-bars-seen={data.runtime.barsSeen === null ? undefined : data.runtime.barsSeen}
          data-bars-needed={data.runtime.barsNeeded === null ? undefined : data.runtime.barsNeeded}
          data-bars-remaining={
            data.runtime.barsRemaining === null ? undefined : data.runtime.barsRemaining
          }
          data-epoch={data.runtime.training?.epoch ?? undefined}
          data-epochs-total={data.runtime.training?.epochsTotal ?? undefined}
          aria-label={
            `Block ${id} runtime state: ${data.runtime.label}` +
            (data.runtime.detail ? ` — ${data.runtime.detail}` : '')
          }
          title={data.runtime.detail || undefined}
          className="text-micro"
          style={{
            marginTop: '3px',
            color: runtimeTone(data.runtime.state),
            fontWeight: 700,
            whiteSpace: 'normal',
          }}
        >
          {data.runtime.label}
          {data.runtime.detail ? <span style={{ color: token.content.secondary, fontWeight: 400 }}> — {data.runtime.detail}</span> : null}
        </div>
      )}
      {data.deployedLock && (
        <div
          data-testid="node-deployed-lock"
          data-node-id={id}
          aria-label={`Block ${id} is locked: this version is deployed and cannot be edited`}
          title={data.deployedLockReason || undefined}
          className="text-micro"
          style={{ marginTop: '2px', color: token.status.warning.fg, fontWeight: 700 }}
        >
          {/* A real glyph, not an emoji: an emoji's rendering is font-dependent and its
              accessible name is whatever the platform decides. `aria-hidden`, as the emoji was —
              the `aria-label` above already says the block is locked. The badge is too small for
              a `ValidationSurface`; §9.4's full notice is the band at the top of the page. */}
          <Lock size={10} aria-hidden="true" className="mr-1 inline-block align-middle" />
          Locked (deployed)
        </div>
      )}

      <PortRows inputs={inputs} outputs={outputs} rowCount={rowCount} />

      {outputs.map((port, index) =>
        renderOutputPort(port, index, outputs.length, color, portTop(index, outputs.length, rowCount)))}
    </NodeFrame>
  );
}
