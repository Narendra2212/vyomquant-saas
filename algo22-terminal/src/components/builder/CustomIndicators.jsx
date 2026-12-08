/**
 * Custom indicators in the builder (CI-01).
 *
 *   CustomIndicatorPalette  "My indicators" section of the palette: list, insert, delete.
 *   SaveAsCustomIndicator   inspector form: save the selected block together with every
 *                           indicator / maths / logic / feature block feeding it.
 *
 * Saving and inserting go through `api.customIndicators`; what may be saved is decided by
 * the server (`backend/strategy_dag/custom_indicators.py`). `lib/customIndicators.js`
 * holds the pure graph operations.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Save, Sparkles, Trash2 } from 'lucide-react';

import { customIndicatorsApi } from '../../api/modules/customIndicators';
import { apiErrorDetail, apiErrorMessage } from '../../design/apiErrors';
import { token } from '../../design/tokens';
import { CommandButton } from '../ds/CommandButton';
import {
  CUSTOM_INDICATOR_CATEGORIES,
  selectionRefusal,
  selectionToDefinition,
} from '../../lib/customIndicators';

const inputStyle = {
  width: '100%',
  background: token.surface.inset,
  border: `1px solid ${token.line.default}`,
  borderRadius: '0.375rem',
  padding: '6px 10px',
  color: token.content.primary,
  outline: 'none',
};

/** The usage line, e.g. "2 of 3 on your plan". */
export function usageText(usage) {
  if (!usage) return '';
  if (usage.unlimited) return `${usage.used} saved · unlimited on your plan`;
  if (usage.limit === null || usage.limit === undefined) return `${usage.used} saved`;
  return `${usage.used} of ${usage.limit} on your plan`;
}

/**
 * The selected block plus every block upstream of it that a custom indicator may contain.
 * The walk stops at a market feed, model or any other block that cannot be saved; those
 * become the indicator's inputs, which the author wires after inserting it.
 */
export function upstreamGroup(nodes, edges, rootId) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const root = byId.get(rootId);
  if (!root) return [];
  if (!CUSTOM_INDICATOR_CATEGORIES.includes(root.data?.category)) return [root];
  const picked = new Set([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const edge of edges) {
      if (edge.target !== current || picked.has(edge.source)) continue;
      const source = byId.get(edge.source);
      if (!source || !CUSTOM_INDICATOR_CATEGORIES.includes(source.data?.category)) continue;
      picked.add(edge.source);
      queue.push(edge.source);
    }
  }
  return nodes.filter((node) => picked.has(node.id));
}

export function SaveAsCustomIndicator({ nodes, edges, selectedNodeId, disabled, disabledReason, onSaved }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const group = useMemo(
    () => upstreamGroup(nodes, edges, selectedNodeId),
    [nodes, edges, selectedNodeId],
  );
  const refusal = selectionRefusal(group);

  useEffect(() => {
    setOpen(false);
    setError(null);
  }, [selectedNodeId]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const definition = selectionToDefinition(group, edges);
      const created = await customIndicatorsApi.create({
        name: name.trim(),
        description: description.trim(),
        definition,
      });
      setOpen(false);
      setName('');
      setDescription('');
      onSaved?.(created);
    } catch (err) {
      const detail = apiErrorDetail(err);
      const issues = detail && Array.isArray(detail.issues) ? detail.issues : [];
      setError(
        issues.length > 1
          ? `${apiErrorMessage(err)} (+${issues.length - 1} more problem${issues.length > 2 ? 's' : ''})`
          : apiErrorMessage(err, 'The custom indicator could not be saved. Please try again.'),
      );
    } finally {
      setSaving(false);
    }
  }, [group, edges, name, description, onSaved]);

  if (!open) {
    return (
      <CommandButton
        intent="secondary"
        size="sm"
        icon={Sparkles}
        disabled={Boolean(disabled) || refusal !== null}
        disabledReason={disabled ? disabledReason : refusal ?? undefined}
        onClick={() => setOpen(true)}
        style={{ width: '100%' }}
        data-testid="custom-indicator-save-open"
      >
        Save as custom indicator
      </CommandButton>
    );
  }

  const nameValid = name.trim().length > 0 && name.trim().length <= 60;
  return (
    <div
      data-testid="custom-indicator-save-form"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '10px',
        border: `1px solid ${token.line.default}`,
        borderRadius: '0.5rem',
        background: token.surface.inset,
      }}
    >
      <p className="text-micro" style={{ color: token.content.secondary, margin: 0 }}>
        Saves this block and the {group.length - 1} block{group.length === 2 ? '' : 's'} feeding it
        ({group.length} in total) as a reusable indicator. Market feeds and order blocks stay out; you
        connect them after inserting it.
      </p>
      <label className="text-micro" htmlFor="custom-indicator-name" style={{ color: token.content.muted }}>
        Name
      </label>
      <input
        id="custom-indicator-name"
        data-testid="custom-indicator-name"
        className="text-small"
        maxLength={60}
        value={name}
        onChange={(e) => setName(e.target.value)}
        style={inputStyle}
      />
      <label className="text-micro" htmlFor="custom-indicator-description" style={{ color: token.content.muted }}>
        Description (optional)
      </label>
      <textarea
        id="custom-indicator-description"
        data-testid="custom-indicator-description"
        className="text-small"
        maxLength={500}
        rows={2}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        style={{ ...inputStyle, resize: 'vertical' }}
      />
      {error ? (
        <p role="alert" className="text-micro" data-testid="custom-indicator-save-error" style={{ color: token.status.loss.fg, margin: 0 }}>
          {error}
        </p>
      ) : null}
      <div style={{ display: 'flex', gap: '8px' }}>
        <CommandButton
          intent="primary"
          size="sm"
          icon={Save}
          loading={saving}
          loadingLabel="Saving"
          disabled={!nameValid}
          disabledReason={nameValid ? undefined : 'Give the indicator a name (up to 60 characters).'}
          onClick={handleSave}
          data-testid="custom-indicator-save-submit"
        >
          Save
        </CommandButton>
        <CommandButton intent="ghost" size="sm" onClick={() => setOpen(false)}>
          Cancel
        </CommandButton>
      </div>
    </div>
  );
}

export function CustomIndicatorPalette({ reviewMode, refreshKey, onInsert, searchQuery = '' }) {
  const [state, setState] = useState({ status: 'loading', items: [], usage: null, error: null });
  const [deletingId, setDeletingId] = useState(null);

  const load = useCallback(async () => {
    try {
      const body = await customIndicatorsApi.list();
      setState({
        status: 'ready',
        items: Array.isArray(body?.items) ? body.items : [],
        usage: body?.usage ?? null,
        error: null,
      });
    } catch (err) {
      setState({
        status: 'error',
        items: [],
        usage: null,
        error: apiErrorMessage(err, 'Your custom indicators could not be loaded.'),
      });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const handleDelete = useCallback(async (id) => {
    setDeletingId(id);
    try {
      await customIndicatorsApi.remove(id);
      await load();
    } catch (err) {
      setState((prev) => ({ ...prev, error: apiErrorMessage(err, 'The indicator could not be deleted.') }));
    } finally {
      setDeletingId(null);
    }
  }, [load]);

  const query = searchQuery.trim().toLowerCase();
  const items = query
    ? state.items.filter((item) =>
        `${item.name} ${item.description || ''}`.toLowerCase().includes(query))
    : state.items;

  return (
    <div data-testid="custom-indicator-palette" style={{ marginBottom: '16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px' }}>
        <Sparkles size={14} aria-hidden="true" style={{ color: token.brand.base }} />
        <span className="text-micro" style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1, color: token.content.secondary }}>
          My indicators
        </span>
        <span className="text-micro" data-testid="custom-indicator-usage" style={{ marginLeft: 'auto', color: token.content.muted }}>
          {usageText(state.usage)}
        </span>
      </div>

      {state.status === 'loading' ? (
        <p className="text-micro" style={{ color: token.content.muted, margin: '0 8px' }}>Loading…</p>
      ) : null}
      {state.error ? (
        <p role="alert" className="text-micro" data-testid="custom-indicator-error" style={{ color: token.status.loss.fg, margin: '0 8px' }}>
          {state.error}
        </p>
      ) : null}
      {state.status === 'ready' && state.items.length === 0 ? (
        <p className="text-micro" data-testid="custom-indicator-empty" style={{ color: token.content.muted, margin: '0 8px' }}>
          Build an indicator from blocks, select its last block and choose “Save as custom
          indicator” in the inspector. It will appear here, ready to reuse in any strategy.
        </p>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '4px' }}>
        {items.map((item) => {
          const inputs = item.definition?.inputs || [];
          return (
            <div
              key={item.id}
              data-testid="custom-indicator-item"
              data-indicator-id={item.id}
              style={{
                background: token.surface.inset,
                border: `1px solid ${token.line.default}`,
                borderRadius: '0.375rem',
                padding: '8px 10px',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
              }}
            >
              <div className="text-small" style={{ fontWeight: 600, color: token.content.primary }}>{item.name}</div>
              {item.description ? (
                <div className="text-micro" style={{ color: token.content.muted }}>{item.description}</div>
              ) : null}
              <div className="text-micro" style={{ color: token.content.muted }}>
                {item.node_count} block{item.node_count === 1 ? '' : 's'}
                {inputs.length > 0 ? ` · needs ${inputs.length} input${inputs.length === 1 ? '' : 's'}` : ''}
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <CommandButton
                  intent="secondary"
                  size="sm"
                  icon={Plus}
                  disabled={reviewMode}
                  disabledReason={reviewMode ? 'Open the builder on a wider screen to add blocks.' : undefined}
                  onClick={() => onInsert?.(item)}
                  data-testid="custom-indicator-insert"
                >
                  Insert
                </CommandButton>
                <CommandButton
                  intent="ghost"
                  size="sm"
                  icon={Trash2}
                  aria-label={`Delete ${item.name}`}
                  loading={deletingId === item.id}
                  loadingLabel="Deleting"
                  onClick={() => handleDelete(item.id)}
                  confirm={{
                    title: `Delete “${item.name}”?`,
                    description:
                      'This removes the saved indicator from your library. Strategies that already ' +
                      'use it keep their own copy of its blocks and are not changed.',
                  }}
                  data-testid="custom-indicator-delete"
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
