/**
 * src/api/modules/strategyTemplates.js — F1: starter strategy templates.
 *
 * Read-only. A template is turned into a strategy by fetching its graph here and saving it
 * through the ordinary `strategiesApi.create` (`POST /api/strategies`), so the server's
 * compiler, plan quota and version history apply to it exactly as to a hand-drawn graph.
 */

import { get } from '../../apiClient';

export const strategyTemplatesApi = {
  /** `GET /api/strategy-templates` → `{templates: [{id, name, summary, ...}]}`. */
  list: () => get('/api/strategy-templates'),

  /**
   * `GET /api/strategy-templates/{id}/graph` → a ready-to-save `POST /api/strategies` body
   * with fresh node ids. 404 for an unknown template, 422 for a bad symbol or timeframe.
   */
  graph: (templateId, { symbol, timeframe, name } = {}) => {
    const query = new URLSearchParams();
    if (symbol) query.set('symbol', symbol);
    if (timeframe) query.set('timeframe', timeframe);
    if (name) query.set('name', name);
    const qs = query.toString();
    return get(
      `/api/strategy-templates/${encodeURIComponent(templateId)}/graph${qs ? `?${qs}` : ''}`,
    );
  },
};
