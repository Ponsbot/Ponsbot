import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
const { model } = vi.hoisted(() => ({ model: vi.fn() }));
vi.mock("../convex/llm", () => ({ openRouter: model }));
import { work } from "../convex/tradingAgentLive";
import { runAgentModel, runBudgetedAgentModel } from "../lib/trading-agents/model";
import { agentFailureCode, agentFailureSummary } from "../lib/trading-agents/diagnostics";
import { reserveLiveDecision } from "../lib/trading-agents/live-policy";
import type { AgentMarketContext } from "../lib/trading-agents/eliza-bridge";

const token = `0x${"1".repeat(40)}`, now = Date.parse("2026-12-28T01:30:00Z");
const policy = { intervalMs: 2700000, maxTradeWei: "10000000000000000", maxDailyTurnoverWei: "1000000000000000000", maxGasPerTradeWei: "1000000000000000",
  maxDailyGasWei: "10000000000000000", reserveWei: "1000000000000000", maxPositions: 20, maxSlippageBps: 300, maxTradesPerDay: 32 };
const context: AgentMarketContext = { agentId: "agent", cycleId: "cycle", policyVersion: 1, observedAt: now, strategy: "Be thoughtful", policy,
  tokens: [{ address: token, symbol: "TEST", decimals: 6, priceUsd: 1, priceObservedAt: now }], cashWei: "100000000000000000", holdings: [] };
const hold = JSON.stringify({ action: "hold", token: null, amount: null, reason: "Wait" });
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(now); model.mockReset();
  for (const name of ["TRADING_AGENTS_ENABLED", "TRADING_AGENTS_LIVE_ENABLED", "TRADING_AGENTS_SCHEDULER_ENABLED"]) vi.stubEnv(name, "true");
  vi.stubEnv("WALLET_SIGNER_URL", "https://example.test/api/wallet-signer"); vi.stubEnv("WALLET_SIGNER_TOKEN", "test-not-a-real-secret");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("bounded decision recovery", () => {
  it.each(["", " ", "not json", '{"action":"send"}'])("retries invalid output once, reserving each call (%s)", async output => {
    model.mockResolvedValueOnce(output).mockResolvedValueOnce(hold);
    const reserve = vi.fn(async () => true);
    expect(await runBudgetedAgentModel("trade", context, model, reserve, now + 140000)).toEqual({ action: "hold", reason: "Wait" });
    expect(reserve).toHaveBeenCalledTimes(2); expect(model).toHaveBeenCalledTimes(2);
  });
  it("does not loop on repeated empty output", async () => {
    model.mockResolvedValue("");
    await expect(runBudgetedAgentModel("trade", context, model, async () => true, now + 140000)).rejects.toThrow("MODEL_EMPTY_RESPONSE");
    expect(model).toHaveBeenCalledTimes(2);
  });
  it("does not retry provider authentication or credit failures", async () => {
    const error = Object.assign(new Error("secret provider body"), { name: "OpenRouterRequestError", status: 402 });
    model.mockRejectedValue(error);
    await expect(runBudgetedAgentModel("trade", context, model, async () => true, now + 140000)).rejects.toThrow("MODEL_NOT_CONFIGURED");
    expect(model).toHaveBeenCalledOnce();
  });
  it("enforces the existing budget on retry", async () => {
    model.mockResolvedValue(""); const reserve = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(runBudgetedAgentModel("trade", context, model, reserve, now + 140000)).rejects.toThrow("MODEL_LIMIT");
    expect(model).toHaveBeenCalledOnce();
  });
  it("does not start a second call when the worker deadline is close", async () => {
    model.mockImplementation(async () => { vi.setSystemTime(now + 95000); return ""; });
    await expect(runBudgetedAgentModel("trade", context, model, async () => true, now + 140000)).rejects.toThrow("LIVE_REQUEST_TIMEOUT");
    expect(model).toHaveBeenCalledOnce();
  });
  it("uses a smaller reasoning effort so a short answer has output headroom", async () => {
    model.mockResolvedValue(hold); await runAgentModel("trade", context, new AbortController().signal, model);
    expect(model.mock.calls[0][2].reasoningEffort).toBe("medium");
  });
});

function fixture() {
  const snapshot = { cashWei: context.cashWei, tokens: [], observedAt: now, complete: true };
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ snapshot, markets: { observedAt: now, ethUsd: 2000, gasPriceWei: "1000000", tokens: context.tokens } })));
  vi.stubGlobal("fetch", fetcher);
  const finish = vi.fn();
  const ctx = {
    runQuery: vi.fn(async (ref: Parameters<typeof getFunctionName>[0]) => getFunctionName(ref).endsWith("allowedHoldings") ? [] : { tokens: context.tokens, recentLog: [] }),
    runMutation: vi.fn(async (ref: Parameters<typeof getFunctionName>[0], args: Record<string, unknown>) => {
      const name = getFunctionName(ref);
      if (name.endsWith(":lease")) return { agent: { _id: context.agentId, name: "Test", strategy: "Be thoughtful", policy, policyVersion: 1, walletAddress: token }, cycleId: "cycle", kind: "trade" };
      if (name.endsWith(":reserveModelCall")) return true;
      if (name.endsWith(":saveHoldings")) return;
      if (name.endsWith(":complete")) return finish(args);
      throw new Error("Unexpected mutation");
    }),
  };
  return { ctx, finish, fetcher, snapshot };
}
const invoke = (ctx: unknown) => (work as unknown as { _handler(ctx: unknown, args: unknown): Promise<void> })._handler(ctx, {});
describe("live pre-execution worker", () => {
  it("records hold without making a second wallet lookup", async () => {
    const f = fixture(); model.mockResolvedValue(hold); await invoke(f.ctx);
    expect(f.fetcher).toHaveBeenCalledOnce(); expect(f.finish).toHaveBeenCalledOnce();
    expect(f.finish.mock.calls[0][0]).toMatchObject({ failed: false, resultJson: JSON.stringify({ action: "hold", reason: "Wait" }) });
  });
  it("refreshes balances after a recovered buy and completes only once", async () => {
    const f = fixture(); model.mockResolvedValueOnce("").mockResolvedValueOnce(JSON.stringify({ action: "buy", token, amount: "1", reason: "Diversify" }));
    f.fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ snapshot: f.snapshot, markets: { observedAt: now, ethUsd: 2000, gasPriceWei: "1", tokens: context.tokens } })))
      .mockResolvedValueOnce(new Response(JSON.stringify(f.snapshot)));
    await invoke(f.ctx); expect(f.fetcher).toHaveBeenCalledTimes(2); expect(f.finish).toHaveBeenCalledOnce();
    expect(f.finish.mock.calls[0][0].failed).toBe(false);
  });
  it("preserves the failed balance stage without leaking a URL or retrying a trade", async () => {
    const f = fixture(); model.mockResolvedValue(JSON.stringify({ action: "sell", token, amount: "1", reason: "Trim" }));
    f.fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ snapshot: f.snapshot, markets: { observedAt: now, ethUsd: 2000, gasPriceWei: "1", tokens: context.tokens } })))
      .mockRejectedValueOnce(new TypeError("https://private.example/credential"));
    await invoke(f.ctx); expect(f.finish).toHaveBeenCalledOnce(); expect(model).toHaveBeenCalledOnce();
    expect(f.finish.mock.calls[0][0]).toMatchObject({ failed: true, failureCode: "LIVE_BALANCE_REFRESH_FAILED" });
    expect(JSON.stringify(f.finish.mock.calls)).not.toContain("private.example");
  });
  it("does not require current balances or reserve a trading allowance to hold", () => {
    expect(reserveLiveDecision({ action: "hold", reason: "Wait" }, policy, { cashWei: "0", tokens: [], observedAt: now - 120000, complete: false }, undefined, now).budget.trades).toBe(0);
    expect(() => reserveLiveDecision({ action: "buy", token, amount: "1", reason: "Buy" }, policy, { cashWei: "0", tokens: [], observedAt: now - 120000, complete: false }, undefined, now)).toThrow("LIVE_BALANCES_UNAVAILABLE");
  });
});

describe("safe public failure details", () => {
  it("does not claim a trading limit was reached for an unknown failure", () => {
    expect(agentFailureSummary("LIVE_UNCLASSIFIED_FAILURE", "trade")).not.toContain("limit");
    expect(agentFailureSummary("MODEL_EMPTY_RESPONSE", "trade")).toContain("valid trading decision");
    expect(agentFailureSummary("LIVE_DAILY_LIMIT", "trade")).toContain("daily trading allowance");
  });
  it("never claims no transaction if execution had started", () => {
    expect(agentFailureSummary("LIVE_EXECUTION_INCOMPLETE", "trade", true, true)).toContain("Confirmed steps");
    expect(agentFailureSummary("LIVE_PREPARATION_FAILED", "trade", false, true)).not.toContain("No transaction");
  });
  it.each(["MODEL_EMPTY_RESPONSE", "MODEL_RATE_LIMIT", "MODEL_RESPONSE_INVALID", "LIVE_CONTEXT_FAILED", "LIVE_COMPLETION_FAILED"])("preserves %s through both worker boundaries", code => {
    expect(agentFailureCode(new Error(agentFailureCode(new Error(code))))).toBe(code);
  });
});
