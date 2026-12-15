/**
 * F3: verified track records and the leaderboard. Read-only.
 *
 * Endpoints: /api/track-records/*
 */
import { get } from '../../apiClient';

export const trackRecordsApi = {
  /**
   * Ranked marketplace listings in one environment.
   * @param {'paper'|'testnet'|'live'} environment
   */
  leaderboard: (environment = 'paper', limit = 50) =>
    get(`/api/track-records/leaderboard?environment=${encodeURIComponent(environment)}&limit=${limit}`),

  /**
   * One listing's record in every environment.
   * @param {string} libraryId
   */
  forListing: (libraryId) => get(`/api/track-records/library/${encodeURIComponent(libraryId)}`),
};
