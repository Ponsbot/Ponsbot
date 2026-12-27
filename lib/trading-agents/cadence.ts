import { backgroundInterval } from "../background-cadence";

// Routine autonomous work only. Never scale signing, receipts, leases or recovery.
export const BOT_YARD_ACTIVITY_DIVISOR = 3;
export const botYardInterval = (previousMs: number) => previousMs * BOT_YARD_ACTIVITY_DIVISOR;
export const BOT_YARD_WORKER_TICK_MS = botYardInterval(60_000);
export const BOT_YARD_POSITION_SYNC_MS = botYardInterval(10_000);
export const BOT_YARD_VIEW_REFRESH_MS = botYardInterval(30_000);
// Independent of thoughts, trades and the single-bot accounting worker.
// Five-minute dispatch plus bounded staggering leaves headroom within 30 minutes.
export const BOT_BALANCE_REFRESH_MS = 20 * 60_000;
export const BOT_BALANCE_TICK_MS = 5 * 60_000;
export const BOT_BALANCE_STAGGER_MS = 1_000;
export const BOT_PNL_TICK_MS = botYardInterval(backgroundInterval(60_000));
export const BOT_PNL_REFRESH_MS = botYardInterval(backgroundInterval(300_000));
export const BOT_PNL_RETRY_MS = botYardInterval(backgroundInterval(60_000));
// Faster sampling must not abruptly invalidate previously verified valuations
// or daily references during the transition from the former 100-minute cadence.
// This bound is not a trade-price freshness allowance.
export const BOT_PNL_REFERENCE_MAX_AGE_MS = 200 * 60_000;
