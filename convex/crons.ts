import { cronJobs, makeFunctionReference } from "convex/server";
import { internal } from "./_generated/api";
import { backgroundInterval } from "../lib/background-cadence";
import { BOT_YARD_POSITION_SYNC_MS, BOT_YARD_WORKER_TICK_MS, BOT_PNL_TICK_MS, BOT_BALANCE_TICK_MS } from "../lib/trading-agents/cadence";

const background = (minutes: number) => ({ seconds: backgroundInterval(minutes * 60) });

const crons = cronJobs();
crons.interval("save canonical bot yard positions", { seconds: BOT_YARD_POSITION_SYNC_MS / 1000 }, makeFunctionReference<"mutation">("tradingAgentPositions:tick"));
crons.interval("reconcile bot trading pnl", { seconds: BOT_PNL_TICK_MS / 1000 }, makeFunctionReference<"action">("tradingAgentPnl:tick"));
crons.interval("refresh bot wallet balances", { seconds: BOT_BALANCE_TICK_MS / 1000 }, makeFunctionReference<"mutation">("tradingAgentBalances:tick"));
// No provider calls or worker starts until both scheduler and paper flags are enabled.
crons.interval("run staged bot yard workers", { seconds: BOT_YARD_WORKER_TICK_MS / 1000 }, makeFunctionReference<"action">("tradingAgentRuntime:tick"));
crons.interval("recover poll snapshots and close voting", { minutes: 1 }, internal.polls.recover);
crons.interval("remove expired voting sign-ins", { minutes: 30 }, internal.pollWalletAuth.cleanup);

// X jobs exit before contacting X unless replies are explicitly enabled.
crons.interval("poll direct X mentions", { minutes: 1 }, internal.xReplies.pollMentions);
crons.interval("recover queued X publications", { minutes: 1 }, internal.xReplyQueue.kick);
crons.interval("recover interrupted X interactions", { minutes: 5 }, internal.xReplies.recoverStaleInteractions);
crons.interval("recover Pons API launch jobs", { minutes: 1 }, internal.ponsApiLaunches.recover);
crons.interval("recover Telegram wallet result delivery", { minutes: 1 }, internal.telegramDeliveries.recover);
crons.interval("monitor recent token graduations", background(1), internal.graduationAnnouncements.monitorGraduations);
crons.interval("maintain registry migrations", { hours: 1 }, internal.registry.ensureInitialized);
crons.interval("refresh public platform statistics", background(60), internal.site.refreshPlatformStatsCache);
crons.interval("value creator fees at historical ETH prices", background(60), internal.creatorFeeHistory.refresh);
crons.interval("refresh lifetime trading volume", background(180), internal.lifetimeVolume.requestRefresh);
crons.interval("clean market viewer rate limits", { hours: 1 }, internal.site.cleanupMarketViewerRateLimits);
crons.interval("clean expired website market cache", { hours: 1 }, internal.marketData.cleanup);
crons.interval("reconcile CoinGecko account usage", { hours: 24 }, internal.marketData.syncCoinGeckoUsage);
crons.interval("reconcile interrupted Houdini x402 audits", { minutes: 5 }, internal.site.reconcileStaleHoudiniX402Payments);
crons.interval("reconcile interrupted X Houdini swaps", { minutes: 1 }, internal.xHoudini.reconcileInterrupted);
crons.interval("reconcile free launch sponsorships", { minutes: 1 }, internal.wallets.reconcileFreeLaunchSponsorships);
// The action exits without reading or writing state unless the unreleased
// automated fee engine is explicitly enabled and fully configured.
// Wake/recover each minute, but routine assessment is 50m for new launches,
// five-hourly afterward. Pending transactions keep the existing recovery speed.
crons.interval("process automated creator fees", { minutes: 1 }, internal.automatedFeeEngine.runScheduledProcessing);
crons.interval("process optional creator self buybacks", { minutes: 1 }, internal.creatorBurnEngine.tick);
crons.interval("recover automated fee enrollments", { minutes: 1 }, internal.automatedFeeEngine.recoverPreparedEnrollments);
crons.interval("recover automated fee controller changes", { minutes: 1 }, internal.automatedFeeEngine.recoverControllerChanges);
crons.interval("monitor automated fee health", background(5), internal.automatedFeeEngine.monitorOperationalHealth);
crons.interval("expire automated fee enrollment reservations", { hours: 1 }, internal.automatedFeeEngine.expirePrelaunchEnrollments);

crons.interval("recover liquidity executions", { minutes: 1 }, internal.liquidity.recoverExecutions);
crons.interval("monitor liquidity health", background(5), internal.liquidity.monitorHealth);

crons.interval("recover owner bot transactions", { minutes: 1 }, makeFunctionReference<"mutation">("tradingAgentExecution:tick"));
export default crons;
