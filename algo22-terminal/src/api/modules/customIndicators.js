/**
 * Custom indicators API module (CI-01).
 *
 * A custom indicator is a saved group of builder blocks. The builder saves a selection as
 * one and inserts a copy of its blocks into a strategy.
 *
 *   GET    /api/custom-indicators        the caller's custom indicators + plan usage
 *   POST   /api/custom-indicators        create { name, description, definition }
 *   PUT    /api/custom-indicators/{id}   update any of name / description / definition
 *   DELETE /api/custom-indicators/{id}   delete
 *
 * The server validates every definition and derives its inputs and outputs; the client's
 * copy of either is never trusted.
 */
import { del, get, post, put } from '../../apiClient';

const NO_CACHE = { cache: false };
export const customIndicatorsApi = {
  list: () => get('/api/custom-indicators', NO_CACHE),
  create: ({ name, description = '', definition }) =>
    post('/api/custom-indicators', { name, description, definition }),
  update: (id, changes) => put(`/api/custom-indicators/${encodeURIComponent(id)}`, changes),
  remove: (id) => del(`/api/custom-indicators/${encodeURIComponent(id)}`),
};

export default customIndicatorsApi;
