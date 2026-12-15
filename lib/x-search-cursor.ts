const X_EPOCH = 1288834974657n;
// Recover well before the seven-day recent-search boundary. A recovery only
// reads the last five minutes, never a backlog of stale financial commands.
const SEARCH_CURSOR_MAX_AGE_MS = 6 * 24 * 60 * 60_000;
export const X_SEARCH_RECOVERY_LOOKBACK_MS = 5 * 60_000;

export function xSnowflakeTime(id: string | undefined): number | undefined {
  if (!id || !/^\d{1,25}$/.test(id)) return undefined;
  const time = Number((BigInt(id) >> 22n) + X_EPOCH);
  return Number.isSafeInteger(time) ? time : undefined;
}

export function xSearchCursorRepair(state: { newestSeenPostId?: string }, now: number, force = false) {
  const timestamp = xSnowflakeTime(state.newestSeenPostId);
  if (!state.newestSeenPostId && !force) return undefined;
  if (!force && timestamp !== undefined && timestamp > now - SEARCH_CURSOR_MAX_AGE_MS && timestamp <= now + 60_000) return undefined;
  const boundary = now - X_SEARCH_RECOVERY_LOOKBACK_MS;
  return {
    newestSeenPostId: (((BigInt(boundary) - X_EPOCH) << 22n) + 4194303n).toString(),
    backlogPaginationToken: undefined,
    backlogNewestPostId: undefined,
    backlogVisitedPaginationTokens: undefined,
    backlogPaginationFailures: 0,
    searchCursorRecoveredAt: now,
    updatedAt: now,
  };
}

type XReadPayload = { detail?: string; title?: string; errors?: Array<{ message?: string; parameters?: Record<string, unknown> }> };
export class XReadError extends Error {
  readonly expiredSearchCursor: boolean;
  constructor(readonly status: number, path: string, payload: XReadPayload) {
    const errors = Array.isArray(payload.errors) ? payload.errors : [];
    // Only provider diagnostic messages are logged, never authorization, the
    // request URL/query, raw responses, or returned post/profile contents.
    const detail = [payload.detail || payload.title || 'X read failed', ...errors.map(e => e.message).filter(Boolean)]
      .join(' ').replace(/[\r\n\u0000-\u001f]/g, ' ').slice(0, 800);
    super(`X GET ${path} HTTP ${status}: ${detail}`);
    this.name = 'XReadError';
    this.expiredSearchCursor = status === 400 && path === '/tweets/search/recent' && errors.some(e =>
      e.parameters && Object.hasOwn(e.parameters, 'since_id') && /created after|larger than|too old|older than/i.test(e.message || ''));
  }
}
