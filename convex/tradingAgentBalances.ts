import { v } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { tradingAgentCapabilities } from "../lib/trading-agents/config";
import { BOT_BALANCE_REFRESH_MS, BOT_BALANCE_STAGGER_MS } from "../lib/trading-agents/cadence";
import { loadPnlState } from "../lib/trading-agents/pnl";
import { z } from "zod";

function due(agent: Doc<"tradingAgents">, now: number) {
  return agent.mode === "live" && agent.walletProvisionStatus === "ready" && Boolean(agent.walletAddress) &&
    (!agent.liveHoldings?.complete || agent.liveHoldings.observedAt > now || now - agent.liveHoldings.observedAt >= BOT_BALANCE_REFRESH_MS);
}

/** Balance-only maintenance: never obtains decisions, quotes or signed transactions. */
export const tick = internalMutation({ args: {}, handler: async ctx => {
  if (!tradingAgentCapabilities().website || !process.env.WALLET_SIGNER_TOKEN) return;
  // Creation is globally capped at 100 bots. Dispatch all due wallets rather
  // than letting one slow accounting job starve the remaining bots.
  const agents = await ctx.db.query("tradingAgents").withIndex("by_mode_status_due", q => q.eq("mode", "live")).take(101);
  let queued = 0;
  for (const agent of agents) {
    if (!due(agent, Date.now())) continue;
    await ctx.scheduler.runAfter(queued++ * BOT_BALANCE_STAGGER_MS,
      makeFunctionReference<"action">("tradingAgentBalances:refresh"), { agentId: agent._id });
  }
} });

export const read = internalQuery({ args: { agentId: v.id("tradingAgents") }, handler: async (ctx, { agentId }) => {
  const agent = await ctx.db.get(agentId);
  if (!agent || !due(agent, Date.now())) return null;
  const state = loadPnlState(agent.pnlStateJson);
  const tokens = [...new Set([...(agent.liveHoldings?.tokens.map(t => t.token) ?? []),
    ...Object.entries(state.lots).filter(([, lot]) => BigInt(lot.amount) > 0n).map(([token]) => token)])];
  if (tokens.length > 100) throw new Error("AGENT_INVENTORY_LIMIT");
  return { walletAddress: agent.walletAddress!, tokens };
} });

const snapshotSchema = z.object({
  cashWei: z.string().regex(/^\d+$/),
  tokens: z.array(z.object({ token: z.string().regex(/^0x[0-9a-f]{40}$/), amount: z.string().regex(/^\d+$/) })).max(100),
  observedAt: z.number().int().positive(), complete: z.literal(true),
}).strict();

export const refresh = internalAction({ args: { agentId: v.id("tradingAgents") }, handler: async (ctx, { agentId }) => {
  if (!tradingAgentCapabilities().website || !process.env.WALLET_SIGNER_TOKEN) return;
  const work = await ctx.runQuery(makeFunctionReference<"query", { agentId: Id<"tradingAgents"> }, { walletAddress: string; tokens: string[] } | null>("tradingAgentBalances:read"), { agentId });
  if (!work) return;
  try {
    const url = new URL((process.env.WALLET_SIGNER_URL || `${process.env.NEXT_PUBLIC_SITE_URL}/api/wallet-signer`).replace(/\/$/, "") + "/v1/agents/live-balances");
    if (url.protocol !== "https:" || url.username || url.password) return;
    const response = await fetch(url, { method: "POST", headers: {
      authorization: `Bearer ${process.env.WALLET_SIGNER_TOKEN}`, "content-type": "application/json",
    }, body: JSON.stringify({ agentId, ...work, discover: true }), signal: AbortSignal.timeout(60_000) });
    if (!response.ok) return;
    const snapshot = snapshotSchema.parse(await response.json()), now = Date.now();
    if (snapshot.observedAt > now || now - snapshot.observedAt > 60_000) return;
    // Existing monotonic save rejects a snapshot older than a concurrent trade's
    // verified result. Failed/partial reads never replace prior balances with zero.
    await ctx.runMutation(makeFunctionReference<"mutation">("tradingAgentLive:saveHoldings"), {
      agentId, snapshotJson: JSON.stringify(snapshot),
    });
  } catch {
    // Keep verified inventory; the five-minute dispatcher retries stale wallets.
  }
} });
