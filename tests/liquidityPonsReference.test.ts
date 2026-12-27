import { beforeEach, expect, it, vi } from "vitest";
import { zeroAddress, type Address, type createPublicClient } from "viem";
const quote = vi.hoisted(() => vi.fn());
vi.mock("../lib/paired-asset-price", () => ({ quoteDetails: quote }));
import { readPonsLiquidityReference, liquidityPricesAgree } from "../lib/liquidity-pons-reference";
import { PONS_V3_FACTORY } from "../lib/pons-v3";
import { DELTA_LIQUIDITY as A } from "../lib/liquidity-workflow";
import { liquiditySqrtTick } from "../lib/liquidity-math";
const token: Address = "0xb1e9b822b81bbbdab375f7f4d86e44fa04d12b07", hook = "0x3333333333333333333333333333333333333333";
const read = vi.fn();
const c = { readContract: read } as unknown as ReturnType<typeof createPublicClient>;
let tick: number, active: bigint, registered: boolean, ready: boolean, mean: number, pair: Address, mismatch: boolean, boundaryNet: bigint;
beforeEach(() => {
  vi.resetAllMocks(); tick = 145080; mean = tick; active = 10n ** 24n; registered = true; ready = true; pair = zeroAddress; mismatch = false; boundaryNet = -(10n ** 24n);
  quote.mockImplementation(async () => ({ decimals: pair === zeroAddress ? 18 : 6, usd: pair === zeroAddress ? 2000 : 1 }));
  read.mockImplementation(async ({ address, functionName, blockNumber }: { address: Address; functionName: string; blockNumber?: bigint }) => {
    expect(blockNumber).toBe(123n);
    if (functionName === "getLaunchedToken") return address.toLowerCase() === PONS_V3_FACTORY.toLowerCase() ? { exists: true, token, phase: 2, pairToken: pair, poolFee: 0, tickSpacing: 200 } : { exists: false };
    if (functionName === "poolManager") return A.v4Manager;
    if (functionName === "hookOf") return hook;
    if (functionName === "decimals") return 18;
    if (functionName === "totalSupply") return 10n ** 27n;
    if (functionName === "getSlot0") return [liquiditySqrtTick(tick), tick, 0, 0];
    if (functionName === "getLiquidity") return active;
    if (functionName === "getTickLiquidity") return [10n ** 24n, boundaryNet];
    if (functionName === "launches") return [registered, BigInt(token) < BigInt(pair), mismatch ? A.weth : token, pair];
    if (functionName === "consult") return [mean, ready, 300];
    if (functionName === "maxCoveredSeconds") return 14400;
    throw Error(`Unexpected read ${functionName}`);
  });
});
it("authenticates the canonical portal pool and its live price without Gecko", async () => {
  const r = await readPonsLiquidityReference(c, token, 123n);
  expect(r?.source).toBe("pons_v3"); expect(r?.tokenPriceUsd).toBeCloseTo(2000 / 1.0001 ** tick, 10);
  expect(r?.marketCapUsd).toBeCloseTo(r!.tokenPriceUsd * 1e9); expect(r?.nativePoolPaysLpFees).toBe(false);
  expect(quote.mock.calls[0][4]).toBe(123n);
});
it("uses the right orientation and decimal normalization for USDG", async () => {
  pair = A.usdg; tick = 276324; mean = tick;
  const r = await readPonsLiquidityReference(c, token, 123n);
  expect(r?.tokenPriceUsd).toBeCloseTo(1e12 / 1.0001 ** tick, 8);
});
it("does not invent a second independent source when a new pool has no TWAP history", async () => {
  ready = false; mean = tick + 50000;
  expect((await readPonsLiquidityReference(c, token, 123n))?.source).toBe("pons_v3");
});
it("authenticates an untraded native launch exactly at its one-sided liquidity boundary", async () => {
  active = 0n; tick = 202000; ready = false;
  const r = await readPonsLiquidityReference(c, token, 123n);
  expect(r?.source).toBe("pons_v3"); expect(r?.tokenPriceUsd).toBeCloseTo(2000 / 1.0001 ** tick, 12);
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ functionName: "getTickLiquidity", blockNumber: 123n }));
});
it("rejects an empty boundary whose liquidity lies in the wrong buy direction", async () => {
  active = 0n; tick = 202000; ready = false; boundaryNet = 10n ** 24n;
  await expect(readPonsLiquidityReference(c, token, 123n)).rejects.toThrow("LP_REFERENCE_PRICE_UNAVAILABLE");
});
it("rejects disagreement with a usable on-chain TWAP", async () => {
  mean = tick + 3000;
  await expect(readPonsLiquidityReference(c, token, 123n)).rejects.toThrow("LP_REFERENCE_PRICE_DISAGREEMENT");
});
it.each(["registration", "identity", "liquidity"])("rejects invalid canonical %s", async reason => {
  if (reason === "registration") registered = false;
  if (reason === "identity") mismatch = true;
  if (reason === "liquidity") active = 0n;
  await expect(readPonsLiquidityReference(c, token, 123n)).rejects.toThrow("LP_REFERENCE_PRICE_UNAVAILABLE");
});
it("leaves unrecognized tokens on the generic multi-source path", async () => {
  read.mockResolvedValue({ exists: false });
  expect(await readPonsLiquidityReference(c, token, 123n)).toBeNull(); expect(quote).not.toHaveBeenCalled();
});
it("uses symmetric price comparisons without accepting nonpositive or invalid prices", () => {
  expect(liquidityPricesAgree(1, 1.1)).toBe(true); expect(liquidityPricesAgree(1.1, 1)).toBe(true);
  expect(liquidityPricesAgree(1, 25)).toBe(false); expect(liquidityPricesAgree(1, 0)).toBe(false);
});
