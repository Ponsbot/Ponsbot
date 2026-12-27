import { afterEach, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { tick, read, refresh } from "../convex/tradingAgentBalances";
import { BOT_BALANCE_REFRESH_MS, BOT_BALANCE_TICK_MS, BOT_BALANCE_STAGGER_MS } from "../lib/trading-agents/cadence";
import { readFileSync } from "node:fs";

const invoke = (fn: unknown, ctx: unknown, args: unknown = {}) =>
  (fn as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> })._handler(ctx, args);
const walletAddress = `0x${"1".repeat(40)}`, token = `0x${"2".repeat(40)}`;
function enable() {
  vi.stubEnv("TRADING_AGENTS_ENABLED", "true");
  vi.stubEnv("TRADING_AGENTS_WEBSITE_ENABLED", "true");
  vi.stubEnv("WALLET_SIGNER_TOKEN", "test-secret");
  vi.stubEnv("WALLET_SIGNER_URL", "https://example.com/api/wallet-signer");
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function agent(overrides: Record<string, unknown> = {}) {
  return { _id: "agent", mode: "live", status: "running", walletProvisionStatus: "ready", walletAddress,
    liveHoldings: { cashWei: "1", complete: true, observedAt: Date.now() - BOT_BALANCE_REFRESH_MS, tokens: [] }, ...overrides };
}
it("budgets the entire capped yard inside half an hour, independent of accounting", () => {
  expect(BOT_BALANCE_REFRESH_MS + BOT_BALANCE_TICK_MS + 100 * BOT_BALANCE_STAGGER_MS + 60_000).toBeLessThan(30 * 60_000);
  expect(readFileSync("convex/crons.ts", "utf8")).toContain('makeFunctionReference<"mutation">("tradingAgentBalances:tick")');
});
it("dispatches every due wallet, including paused bots, rather than only one per tick", async () => {
  enable(); const bots = Array.from({ length: 100 }, (_, i) => agent({ _id: `agent${i}`, status: i % 2 ? "paused" : "running" }));
  const runAfter = vi.fn(), take = vi.fn(async () => bots), withIndex = vi.fn(() => ({ take }));
  await invoke(tick, { db: { query: () => ({ withIndex }) }, scheduler: { runAfter } });
  expect(take).toHaveBeenCalledWith(101);
  expect(runAfter).toHaveBeenCalledTimes(100);
  expect(runAfter.mock.calls.map(c => c[0])).toEqual(bots.map((_, i) => i * BOT_BALANCE_STAGGER_MS));
  expect(runAfter.mock.calls.every(c => getFunctionName(c[1]) === "tradingAgentBalances:refresh")).toBe(true);
});
it("does not poll fresh, simulated or unprovisioned wallets and includes first-time inventory", async () => {
  enable(); const runAfter = vi.fn();
  const bots = [agent({ liveHoldings: { complete: true, observedAt: Date.now() } }), agent({ mode: "paper" }),
    agent({ walletProvisionStatus: "pending" }), agent({ walletAddress: undefined }), agent({ liveHoldings: undefined })];
  await invoke(tick, { db: { query: () => ({ withIndex: () => ({ take: async () => bots }) }) }, scheduler: { runAfter } });
  expect(runAfter).toHaveBeenCalledTimes(1);
});
it("respects runtime gates without querying or scheduling work", async () => {
  vi.stubEnv("TRADING_AGENTS_ENABLED", "false");
  await invoke(tick, {});
  await invoke(refresh, {}, { agentId: "agent" });
});
it("keeps tracked holdings and positive accounting lots in inventory discovery", async () => {
  const result = await invoke(read, { db: { get: async () => agent({
    liveHoldings: { complete: true, observedAt: 1, tokens: [{ token, amount: "100" }] },
    pnlStateJson: JSON.stringify({ version: 3, lots: { [walletAddress]: { amount: "2", costUsd: 1 }, [token]: { amount: "100", costUsd: 1 } } }),
  }) } }, { agentId: "agent" });
  expect(result).toEqual({ walletAddress, tokens: [token, walletAddress] });
});
it("skips a queued read if a concurrent trade already refreshed balances", async () => {
  expect(await invoke(read, { db: { get: async () => agent({ liveHoldings: { complete: true, observedAt: Date.now() } }) } }, { agentId: "agent" })).toBeNull();
});
it.each(["http", "partial", "stale", "future", "malformed", "throw"])("retains verified balances on %s failure without signing or retrying trades", async failure => {
  enable(); const now = Date.now(), snapshot = { cashWei: "123", tokens: [], complete: failure !== "partial", observedAt: now };
  if (failure === "stale") snapshot.observedAt -= 60_001;
  if (failure === "future") snapshot.observedAt += 60_000;
  const fetch = vi.fn(async () => {
    if (failure === "throw") throw new Error("offline");
    return { ok: failure !== "http", json: async () => failure === "malformed" ? {} : snapshot };
  });
  vi.stubGlobal("fetch", fetch);
  const runMutation = vi.fn();
  await invoke(refresh, { runQuery: async () => ({ walletAddress, tokens: [] }), runMutation }, { agentId: "agent" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(runMutation).not.toHaveBeenCalled();
});
it("saves only fresh complete snapshots through the existing monotonic writer", async () => {
  enable(); const snapshot = { cashWei: "123", tokens: [{ token, amount: "10" }], complete: true, observedAt: Date.now() };
  const fetch = vi.fn(async (_url: URL, _init: RequestInit) => ({ ok: true, json: async () => snapshot })); vi.stubGlobal("fetch", fetch);
  const runMutation = vi.fn();
  await invoke(refresh, { runQuery: async () => ({ walletAddress, tokens: [token] }), runMutation }, { agentId: "agent" });
  expect(fetch.mock.calls[0][0].pathname).toBe("/api/wallet-signer/v1/agents/live-balances");
  expect(JSON.parse(fetch.mock.calls[0][1].body as string)).toEqual({ agentId: "agent", walletAddress, tokens: [token], discover: true });
  expect(getFunctionName(runMutation.mock.calls[0][0])).toBe("tradingAgentLive:saveHoldings");
  expect(runMutation.mock.calls[0][1].agentId).toBe("agent");
  expect(JSON.parse(runMutation.mock.calls[0][1].snapshotJson)).toEqual(snapshot);
});
