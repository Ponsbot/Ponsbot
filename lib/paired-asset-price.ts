import { createPublicClient, encodeAbiParameters, keccak256, parseAbi, zeroAddress, type Address } from "viem";
import { ethUsdPrice } from "./wallet-signer/pricing";
import { rememberSharedPrice, sharedPrice } from "./shared-price-cache";
import { CANONICAL_USDG, usdgReferencePrice } from "./usdg-reference-price";
import { indexedNativeV4Pools } from "./indexed-v4-routes";
import { DEFAULT_PONS_V4_STATE_VIEW } from "./pons-runtime-defaults";
const DEFAULT_STATE_VIEW = DEFAULT_PONS_V4_STATE_VIEW as Address;
const CACHE_MS = 60_000;
const erc20Abi = parseAbi(["function decimals() view returns(uint8)", "function symbol() view returns(string)"]);
const stateViewAbi = parseAbi(["function getSlot0(bytes32) view returns(uint160,int24,uint24,uint24)", "function getLiquidity(bytes32) view returns(uint128)"]);

export async function quoteDetails(rpc: ReturnType<typeof createPublicClient>, pairToken: Address, signal?: AbortSignal, configuredStateView?: Address, blockNumber?: bigint) {
  if (pairToken === zeroAddress) return { decimals: 18, usd: await ethUsdPrice(signal) };
  if (pairToken.toLowerCase() === CANONICAL_USDG) {
    return { decimals: 6, usd: await usdgReferencePrice(rpc, await ethUsdPrice(signal), blockNumber) };
  }
  const [decimals, symbol] = await Promise.all([
    rpc.readContract({ address: pairToken, abi: erc20Abi, functionName: "decimals", blockNumber }),
    rpc.readContract({ address: pairToken, abi: erc20Abi, functionName: "symbol", blockNumber }),
  ]);
  const cachedUsd = await sharedPrice(`pair-usd:4663:${pairToken.toLowerCase()}`);
  if (cachedUsd && Number.isFinite(cachedUsd) && cachedUsd > 0) return { decimals, usd: cachedUsd };
  const indexedPools = indexedNativeV4Pools(pairToken);
  if (indexedPools.length) {
    const stateView = configuredStateView ?? (process.env.PONS_V4_STATE_VIEW_ADDRESS || DEFAULT_STATE_VIEW) as Address;
    const candidates = await Promise.all(indexedPools.map(async (pool) => {
      const poolId = keccak256(encodeAbiParameters(
        [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
        [pool.currency0, pool.currency1, pool.fee, pool.tickSpacing, pool.hooks],
      ));
      try {
        const [liquidity, slot0] = await Promise.all([
          rpc.readContract({ address: stateView, abi: stateViewAbi, functionName: "getLiquidity", args: [poolId], blockNumber }),
          rpc.readContract({ address: stateView, abi: stateViewAbi, functionName: "getSlot0", args: [poolId], blockNumber }),
        ]);
        return { liquidity, sqrtPriceX96: slot0[0] };
      } catch {
        return undefined;
      }
    }));
    const active = candidates.filter((candidate): candidate is { liquidity: bigint; sqrtPriceX96: bigint } => Boolean(candidate?.liquidity))
      .reduce<{ liquidity: bigint; sqrtPriceX96: bigint } | undefined>((best, candidate) =>
        !best || candidate.liquidity > best.liquidity ? candidate : best, undefined);
    if (!active) throw new Error("indexed V4 paired asset has no active liquidity");
    const rawPairPerEth = (Number(active.sqrtPriceX96) / 2 ** 96) ** 2;
    const pairPerEth = rawPairPerEth * 10 ** (18 - decimals);
    const usd = (await ethUsdPrice(signal)) / pairPerEth;
    if (!Number.isFinite(usd) || usd <= 0) throw new Error("indexed V4 paired asset price is invalid");
    await rememberSharedPrice(`pair-usd:4663:${pairToken.toLowerCase()}`, usd, Date.now(), CACHE_MS);
    return { decimals, usd };
  }
  const [assetResponse, priceResponse] = await Promise.all([
    fetch("https://api.robinhood.com/rhj/assets", { cache: "no-store", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5_000)]) : AbortSignal.timeout(5_000) }),
    fetch(`https://api.robinhood.com/rhj/prices/${encodeURIComponent(symbol)}`, { cache: "no-store", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5_000)]) : AbortSignal.timeout(5_000) }),
  ]);
  if (!assetResponse.ok || !priceResponse.ok) throw new Error("paired asset price is unavailable");
  const assets = await assetResponse.json() as { assets?: Array<{ tokenSymbol: string; currentMultiplier: string; deployments?: Array<{ contractAddress: string; chainId: number }> }> };
  const prices = await priceResponse.json() as { quotes?: Array<{ bid: string; ask: string; generatedAt: string }> };
  const asset = assets.assets?.find((item) => item.tokenSymbol === symbol && item.deployments?.some((deployment) => deployment.chainId === 4663 && deployment.contractAddress.toLowerCase() === pairToken.toLowerCase()));
  const quote = prices.quotes?.[0];
  const observedAt = Date.parse(quote?.generatedAt ?? "");
  if (!asset || !quote || !Number.isFinite(observedAt) || observedAt > Date.now() + 30_000 || Date.now() - observedAt > 5 * 60_000
    || !(Number(quote.bid) > 0) || Number(quote.ask) < Number(quote.bid) || !(Number(asset.currentMultiplier) > 0)) throw new Error("paired asset price is stale or unverified");
  const usd = ((Number(quote.bid) + Number(quote.ask)) / 2) * Number(asset.currentMultiplier);
  if (!Number.isFinite(usd) || usd <= 0) throw new Error("paired asset price is invalid");
  await rememberSharedPrice(`pair-usd:4663:${pairToken.toLowerCase()}`, usd, observedAt, 15_000);
  return { decimals, usd };
}
