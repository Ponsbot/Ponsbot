import { afterEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { acquire } from "../convex/marketData";
import { marketIndexTargets, marketCatalogTargets } from "../convex/site";
import { backfillApiAttribution, finish } from "../convex/ponsApiLaunches";
import { launchMarketTarget } from "../lib/launch-market-target";
import { PONS_V3_FACTORY } from "../lib/pons-v3";

type Row = Record<string, unknown> & { _id: string };
const token = `0x${"1".repeat(40)}`, poolId = `0x${"a".repeat(64)}`, zero = `0x${"0".repeat(40)}`;
const invoke = <T = unknown>(fn: unknown, ctx: unknown, args: unknown): Promise<T> =>
  (fn as { _handler(c: unknown, a: unknown): Promise<T> })._handler(ctx, args);
function fixture() {
  const tables: Record<string, Row[]> = {
    tokenLaunches: [{ _id: "launch", walletId: "wallet", ownerXUserId: "123", requestId: "r", tokenAddress: token,
      normalizedTokenAddress: token, publicPublished: true, launchViaApi: true, protocolVersion: 3, factoryAddress: PONS_V3_FACTORY, poolId,
      creatorFeeRecipient: token, symbol: "EXAMPLE", createdAt: 1 }],
    xReplyUsers: [{ _id: "user", xUserId: "123", username: "alice" }],
    cryptoWallets: [{ _id: "wallet", ownerXUserId: "123", address: token }],
  };
  const get = (id: string) => Object.values(tables).flat().find(r => r._id === id) || null;
  const db = { get: async (id: string) => get(id),
    patch: vi.fn(async (id: string, values: Record<string, unknown>) => Object.assign(get(id)!, values)),
    insert: async (table: string, values: Record<string, unknown>) => {
      const id = `${table}-${(tables[table] ??= []).length}`; tables[table].push({ ...values, _id: id }); return id;
    },
    query: (table: string) => {
      const filters: Array<(row: Row) => boolean> = [];
      const q = { eq: (key: string, value: unknown) => { filters.push(r => r[key] === value); return q; } };
      const rows = () => (tables[table] || []).filter(r => filters.every(f => f(r)));
      const chain = { withIndex: (_: string, f?: (index: typeof q) => unknown) => { f?.(q); return chain; },
        order: () => chain, first: async () => rows()[0] || null, unique: async () => rows()[0] || null,
        collect: async () => rows(), take: async (n: number) => rows().slice(0, n),
        paginate: async () => ({ page: rows(), isDone: true, continueCursor: "end" }),
      }; return chain;
    },
  };
  return { db, tables, launch: tables.tokenLaunches[0] };
}
afterEach(() => vi.unstubAllEnvs());

describe("API launch attribution and V3 market admission", () => {
  it("represents V3 without inventing a bonding-curve address", () => {
    expect(launchMarketTarget({ tokenAddress: token, protocolVersion: 3, poolId })).toMatchObject({ tokenAddress: token, curveAddress: zero, poolId, factoryAddress: PONS_V3_FACTORY });
    expect(launchMarketTarget({ tokenAddress: token, factoryAddress: PONS_V3_FACTORY, poolId })).toMatchObject({ protocolVersion: 3, curveAddress: zero });
    expect(launchMarketTarget({ tokenAddress: token })).toBeNull();
    expect(launchMarketTarget({ tokenAddress: token, poolAddress: token, protocolVersion: 2 })).toMatchObject({ curveAddress: token, protocolVersion: 2 });
  });
  it("admits API launches without poolAddress through the visible-page lease", async () => {
    vi.stubEnv("MARKET_INDEX_SECRET", "test"); const f = fixture();
    expect(await invoke(acquire, { db: f.db }, { secret: "test", tokens: [token], leaseId: "one", viewerKey: "viewer" }))
      .toEqual([expect.objectContaining({ tokenAddress: token, curveAddress: zero, poolId, protocolVersion: 3, graduated: true })]);
    expect(f.tables.websiteRefreshJobs).toHaveLength(1);
    expect(await invoke(acquire, { db: f.db }, { secret: "test", tokens: [token], leaseId: "two", viewerKey: "viewer" })).toEqual([]);
  });
  it("admits V3 through both public market selectors without poolAddress", async () => {
    const f = fixture();
    expect(await invoke(marketIndexTargets, { db: f.db }, { tokenAddresses: [token] })).toEqual([expect.objectContaining({ poolId, curveAddress: zero, graduated: true })]);
    expect(await invoke(marketCatalogTargets, { db: f.db }, {})).toEqual([expect.objectContaining({ poolId, curveAddress: zero, graduated: true })]);
  });
  it("leaves legacy curve addresses intact and excludes unpublished page targets", async () => {
    vi.stubEnv("MARKET_INDEX_SECRET", "test"); const f = fixture(); f.launch.protocolVersion = 2; f.launch.factoryAddress = token; f.launch.poolAddress = token;
    expect(await invoke(marketCatalogTargets, { db: f.db }, {})).toEqual([expect.objectContaining({ curveAddress: token, protocolVersion: 2 })]);
    f.launch.publicPublished = false;
    expect(await invoke(acquire, { db: f.db }, { secret: "test", tokens: [token], leaseId: "one", viewerKey: "viewer" })).toEqual([]);
    expect(await invoke(marketCatalogTargets, { db: f.db }, {})).toEqual([]);
  });
  it("backfills only missing API usernames, idempotently, without changing fee rights", async () => {
    const f = fixture(); f.tables.tokenLaunches.push({ ...f.launch, _id: "legacy", launchViaApi: false });
    expect(await invoke(backfillApiAttribution, { db: f.db }, {})).toMatchObject({ updated: 1, done: true });
    expect(f.launch).toMatchObject({ launcherUsername: "alice", creatorFeeRecipient: token, ownerXUserId: "123" });
    expect(f.tables.tokenLaunches[1].launcherUsername).toBeUndefined();
    expect(await invoke(backfillApiAttribution, { db: f.db }, {})).toMatchObject({ updated: 0 });
  });
  it("never invents an X owner for an operator-only launch", async () => {
    const f = fixture(); f.tables.xReplyUsers = [];
    expect(await invoke(backfillApiAttribution, { db: f.db }, {})).toMatchObject({ updated: 0 });
    expect(f.db.patch).not.toHaveBeenCalled();
  });
  it("saves the actual user attribution on future API confirmations", async () => {
    const command = { kind: "launch", name: "Example", symbol: "EXAMPLE" };
    const request = { requestId: "r", ownerXUserId: "123", source: "x", sourcePostId: "post", normalizedJson: JSON.stringify(command) };
    const recorded = vi.fn();
    const ctx = { runQuery: async (ref: Parameters<typeof getFunctionName>[0]) => {
      switch (getFunctionName(ref)) {
        case "ponsApiLaunches:context": return { request, wallet: { _id: "w", address: token, xUsername: "oldname" },
          job: { status: "confirmed", resultJson: JSON.stringify({ transactionHash: poolId, tokenAddress: token, poolId, positionId: "1", pairToken: zero }) } };
        case "wallets:getXUserAndWallet": return { user: { username: "alice" } };
        case "xReplies:getRetryContext": return null;
        default: return null;
      }
    }, runMutation: async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => { if (getFunctionName(ref) === "wallets:recordConfirmedExecution") recorded(args); } };
    await invoke(finish, ctx, { requestId: "r" });
    expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ launch: expect.objectContaining({ launcherUsername: "alice", creatorFeeRecipient: token, poolId }) }));
  });
});
