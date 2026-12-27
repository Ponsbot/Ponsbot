import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { zeroAddress, type Address, type createPublicClient } from "viem";
const cache = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), pools: vi.fn(), eth: vi.fn(), usd: vi.fn() }));
vi.mock("../lib/shared-price-cache", () => ({ sharedPrice: cache.read, rememberSharedPrice: cache.write }));
vi.mock("../lib/indexed-v4-routes", () => ({ indexedNativeV4Pools: cache.pools }));
vi.mock("../lib/wallet-signer/pricing", () => ({ ethUsdPrice: cache.eth }));
vi.mock("../lib/usdg-reference-price", () => ({ CANONICAL_USDG: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", usdgReferencePrice: cache.usd }));
import { quoteDetails } from "../lib/paired-asset-price";
const token: Address = "0x1111111111111111111111111111111111111111";
const read = vi.fn(), fetcher = vi.fn();
const client = { readContract: read } as unknown as ReturnType<typeof createPublicClient>;
let timestamp: string, deployment: Address;
afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("fetch", fetcher);
  timestamp = new Date().toISOString(); deployment = token;
  cache.eth.mockResolvedValue(2000); cache.usd.mockResolvedValue(1); cache.pools.mockReturnValue([]);
  read.mockImplementation(async ({ functionName }) => functionName === "decimals" ? 18 : "SAME");
  fetcher.mockImplementation(async (url: string) => Response.json(url.endsWith("/assets")
    ? { assets: [{ tokenSymbol: "SAME", currentMultiplier: "1", deployments: [{ chainId: 4663, contractAddress: deployment }] }] }
    : { quotes: [{ bid: "9", ask: "11", generatedAt: timestamp }] }));
});
it("keys paired prices by chain and contract, never by a shared ticker", async () => {
  cache.read.mockResolvedValue(3);
  const second: Address = "0x2222222222222222222222222222222222222222";
  await quoteDetails(client, token); await quoteDetails(client, second);
  expect(cache.read.mock.calls.map(([key]) => key)).toEqual([`pair-usd:4663:${token}`, `pair-usd:4663:${second}`]);
  expect(fetcher).not.toHaveBeenCalled();
});
it("checks the actual Robinhood Chain deployment before accepting a stock quote", async () => {
  const result = await quoteDetails(client, token, undefined, undefined, 123n);
  expect(result).toEqual({ decimals: 18, usd: 10 });
  expect(cache.write).toHaveBeenCalledWith(`pair-usd:4663:${token}`, 10, Date.parse(timestamp), 15000);
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ functionName: "decimals", blockNumber: 123n }));
  deployment = "0x2222222222222222222222222222222222222222";
  await expect(quoteDetails(client, token)).rejects.toThrow("stale or unverified");
});
it.each(["invalid", "2000-01-01T00:00:00Z", "2099-01-01T00:00:00Z"])("rejects an invalid, stale or future quote timestamp: %s", async value => {
  timestamp = value;
  await expect(quoteDetails(client, token)).rejects.toThrow("stale or unverified");
  expect(cache.write).not.toHaveBeenCalled();
});
it("pins both liquidity and spot reads for an indexed native pool to the same block", async () => {
  cache.pools.mockReturnValue([{ currency0: zeroAddress, currency1: token, fee: 3000, tickSpacing: 60, hooks: zeroAddress }]);
  read.mockImplementation(async ({ functionName }) => functionName === "decimals" ? 18 : functionName === "symbol" ? "SAME" : functionName === "getLiquidity" ? 10n ** 20n : [2n ** 96n, 0, 0, 3000]);
  expect((await quoteDetails(client, token, undefined, undefined, 123n)).usd).toBe(2000);
  for (const [arg] of read.mock.calls) expect(arg.blockNumber).toBe(123n);
  expect(fetcher).not.toHaveBeenCalled();
});
