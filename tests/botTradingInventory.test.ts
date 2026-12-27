import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../convex/llm", () => ({ openRouter: vi.fn() }));
import { botTradingInventory } from "../lib/trading-agents/trading-inventory";
import { runAgentModel } from "../lib/trading-agents/model";
import { complete } from "../convex/tradingAgentLive";

const address = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const now = Date.parse("2026-12-27T16:00:00Z");
const policy = { intervalMs: 2700000, maxTradeWei: "2000", maxDailyTurnoverWei: "10000", maxGasPerTradeWei: "10", maxDailyGasWei: "100", reserveWei: "20", maxPositions: 20, maxSlippageBps: 300, maxTradesPerDay: 10 };
const holdings = Array.from({ length: 20 }, (_, i) => ({ token: address(i + 1), amount: i < 3 ? "1000000000000000000" : "1" }));
const markets = Array.from({ length: 21 }, (_, i) => ({ address: address(i + 1), symbol: i === 4 ? "Unknown token" : `COIN${i + 1}`, decimals: 18,
  ...(i === 3 ? {} : { priceUsd: 1, priceObservedAt: now }) }));
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); vi.stubEnv("TRADING_AGENTS_ENABLED", "true"); vi.stubEnv("TRADING_AGENTS_LIVE_ENABLED", "true"); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("Bot Yard meaningful trading inventory", () => {
  it("counts three real holdings, not all twenty raw balances, without altering accounting", () => {
    const before = JSON.stringify(holdings);
    const result = botTradingInventory(holdings, markets);
    expect(result.positionCount).toBe(3);
    expect(result.holdings).toEqual(holdings.slice(0, 3));
    expect(result.markets.map(m => m.address)).toEqual([address(1), address(2), address(3), address(21)]);
    expect(JSON.stringify(holdings)).toBe(before);
  });
  it("keeps a one-cent holding and excludes smaller dust, zero and malformed balances", () => {
    const market = [{ address: address(1), symbol: "REAL", decimals: 6, priceUsd: 1 }];
    expect(botTradingInventory([{ token: address(1), amount: "10000" }], market).positionCount).toBe(1);
    for (const amount of ["9999", "0", "-1", "NaN", "1e18"]) expect(botTradingInventory([{ token: address(1), amount }], market).positionCount).toBe(0);
  });
  it("never treats missing prices, placeholder identities or missing decimals as positions or candidates", () => {
    for (const invalid of [{ symbol: "Unknown" }, { symbol: "ERC20" }, { symbol: address(1) }, { decimals: undefined }, { priceUsd: undefined }, { priceUsd: 0 }, { priceUsd: NaN }, { priceUsd: Infinity }]) {
      const result = botTradingInventory([holdings[0]], [{ ...markets[0], ...invalid }]);
      expect(result.positionCount).toBe(0); expect(result.markets).toEqual([]);
    }
  });
  it("deduplicates positions and cannot invent an eligible token missing from the authorized market set", () => {
    expect(botTradingInventory([...holdings, holdings[0]], [markets[0]]).positionCount).toBe(1);
    expect(botTradingInventory([holdings[0]], []).holdings).toEqual([]);
  });
  it("does not let twenty hidden balances reach the model or appear to occupy twenty slots", async () => {
    const call = vi.fn(async () => JSON.stringify({ action: "hold", token: null, amount: null, reason: "Comparing suitable choices" }));
    await runAgentModel("trade", { agentId: "agent", cycleId: "cycle", policyVersion: 1, observedAt: now, strategy: "Careful", policy, cashWei: "10000", tokens: markets, holdings }, new AbortController().signal, call);
    const messages = (call.mock.calls as unknown as Array<[Array<{ role: string; content: string }>]>)[0][0];
    const supplied = JSON.parse(messages.at(-1)!.content);
    expect(supplied.holdings).toHaveLength(3); expect(supplied.positionCount).toBe(3);
    expect(supplied.tokens.map((t: { address: string }) => t.address)).toEqual([address(1), address(2), address(3), address(21)]);
    expect(messages.some(m => m.content.includes("Occupied position slots: 3. Maximum permitted positions: 20."))).toBe(true);
  });
  it("does not truncate real holdings that come after the first twenty dust balances", async () => {
    const inventory = Array.from({ length: 30 }, (_, i) => ({ token: address(i + 1), amount: i >= 27 ? "1000000000000000000" : "1" }));
    const quotes = inventory.map(h => ({ address: h.token, symbol: "REAL", decimals: 18, priceUsd: 1 }));
    const call = vi.fn(async () => JSON.stringify({ action: "hold", token: null, amount: null, reason: "Comparing suitable choices" }));
    await runAgentModel("trade", { agentId: "agent", cycleId: "cycle", policyVersion: 1, observedAt: now, strategy: "Careful", policy, cashWei: "10000", tokens: quotes, holdings: inventory }, new AbortController().signal, call);
    const messages = (call.mock.calls as unknown as Array<[Array<{ content: string }>]>)[0][0];
    expect(JSON.parse(messages.at(-1)!.content).holdings.map((h: { token: string }) => h.token)).toEqual([address(28), address(29), address(30)]);
  });
});

type Row = Record<string, unknown>;
function fixture(token = address(21), action = "buy", allMeaningful = false, excludeAll = false) {
  const raw = allMeaningful ? holdings.map(h => ({ ...h, amount: "1000000000000000000" })) : holdings;
  const prices = allMeaningful ? markets.map(m => ({ ...m, symbol: "REAL", priceUsd: 1, priceObservedAt: now })) : markets;
  const rows: Record<string, Row> = {
    cycle: { _id: "cycle", agentId: "agent", kind: "trade", status: "leased", leaseToken: "lease", leaseUntil: now + 180000, policyVersion: 1 },
    agent: { _id: "agent", ownerXUserId: "123", walletAddress: address(999), walletProvisionStatus: "ready", mode: "live", status: "running", activeCycleId: "cycle", policyVersion: 1, policy,
      schedule: { anchorAt: now, nextThoughtAt: now + 300000, nextTradeAt: now } },
  };
  const insert = vi.fn(async () => "job");
  const ctx = { db: { get: async (id: string) => rows[id], patch: async (id: string, patch: Row) => Object.assign(rows[id], patch), insert,
    query: (table: string) => ({ withIndex: (_name: string, select: (q: { eq: (key: string, value: unknown) => unknown }) => unknown) => {
      let selected: string | undefined;
      const q = { eq: (_key: string, value: unknown) => { selected = String(value); return q; } }; select(q);
      return { first: async () => null, unique: async () => table === "tokenLaunches" && !excludeAll ? { publicPublished: true, launchMode: "pons", tokenAddress: selected, transactionHash: `0x${"a".repeat(64)}` } : null };
    } }) }, scheduler: { runAfter: vi.fn() } };
  const args = { cycleId: "cycle", leaseToken: "lease", resultJson: JSON.stringify({ action, token, amount: action === "sell" ? "1" : "100", reason: "Portfolio fit" }),
    snapshotJson: JSON.stringify({ cashWei: "10000", tokens: raw, observedAt: now, complete: true }),
    marketsJson: JSON.stringify({ observedAt: now, ethUsd: 2000, gasPriceWei: "1", tokens: prices }) };
  return { rows, ctx, args, raw };
}
const invoke = (ctx: unknown, args: unknown) => (complete as unknown as { _handler(ctx: unknown, args: unknown): Promise<unknown> })._handler(ctx, args);
describe("live reservation uses the same inventory filter as reasoning", () => {
  it("permits a new position with three meaningful holdings and twenty raw balances", async () => {
    const f = fixture(); await invoke(f.ctx, f.args);
    expect(f.rows.cycle.status).toBe("executing"); expect(f.ctx.db.insert).toHaveBeenCalledOnce();
    expect((f.rows.agent.liveHoldings as { tokens: unknown[] }).tokens).toEqual(f.raw);
  });
  it("still enforces the real twenty-position limit", async () => {
    const f = fixture(address(21), "buy", true); await invoke(f.ctx, f.args);
    expect(f.rows.cycle).toMatchObject({ status: "rejected", diagnosticCode: "POSITION_LIMIT" }); expect(f.ctx.db.insert).not.toHaveBeenCalled();
  });
  it("can add to an existing meaningful position when all twenty real slots are occupied", async () => {
    const f = fixture(address(1), "buy", true); await invoke(f.ctx, f.args);
    expect(f.rows.cycle.status).toBe("executing"); expect(f.ctx.db.insert).toHaveBeenCalledOnce();
  });
  it.each([[4, "buy"], [5, "buy"], [6, "buy"], [6, "sell"]])("rejects excluded/unpriced/dust token %s for %s", async (n, action) => {
    const f = fixture(address(Number(n)), String(action)); await invoke(f.ctx, f.args);
    expect(f.rows.cycle).toMatchObject({ status: "rejected", diagnosticCode: "LIVE_TRADING_ASSET_UNAVAILABLE" }); expect(f.ctx.db.insert).not.toHaveBeenCalled();
  });
  it("does not let a quoted external token expand the authorized universe", async () => {
    const f = fixture(address(21), "buy", false, true); await invoke(f.ctx, f.args);
    expect(f.rows.cycle.status).toBe("rejected"); expect(f.ctx.db.insert).not.toHaveBeenCalled();
  });
  it("fails closed without trusted market metadata", async () => {
    const f = fixture(); await invoke(f.ctx, { ...f.args, marketsJson: undefined });
    expect(f.rows.cycle.status).toBe("rejected"); expect(f.ctx.db.insert).not.toHaveBeenCalled();
  });
});
