import { backgroundInterval } from "../background-cadence";

// Routine autonomous work only. Never scale signing, receipts, leases or recovery.
export const BOT_YARD_ACTIVITY_DIVISOR = 6;
export const botYardInterval = (previousMs: number) => previousMs * BOT_YARD_ACTIVITY_DIVISOR;
export const BOT_YARD_WORKER_TICK_MS = botYardInterval(60_000);
export const BOT_YARD_POSITION_SYNC_MS = botYardInterval(10_000);
export const BOT_YARD_VIEW_REFRESH_MS = botYardInterval(30_000);
export const BOT_PNL_TICK_MS = botYardInterval(backgroundInterval(60_000));
export const BOT_PNL_REFRESH_MS = botYardInterval(backgroundInterval(300_000));
export const BOT_PNL_RETRY_MS = botYardInterval(backgroundInterval(60_000));
export const BOT_PNL_REFERENCE_MAX_AGE_MS = BOT_PNL_REFRESH_MS * 2;
