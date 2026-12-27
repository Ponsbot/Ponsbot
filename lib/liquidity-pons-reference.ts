import { createPublicClient, erc20Abi, formatUnits, parseAbi, zeroAddress, type Address } from "viem";
import { PONS_V3_FACTORY, ponsV3FactoryAbi, ponsPoolId } from "./pons-v3";
import { DEFAULT_PONS_V2_FACTORY } from "./pons-runtime-defaults";
import { quoteDetails } from "./paired-asset-price";
import { DELTA_LIQUIDITY as A } from "./liquidity-workflow";
import { liquidityReadAbi } from "./liquidity-contracts";
import { liquiditySqrtTick, liquidityTickAtSqrt } from "./liquidity-math";

const curveAbi = parseAbi(["function getReserves() view returns(uint256,uint256)"]);
const boundaryAbi = parseAbi(["function getTickLiquidity(bytes32,int24) view returns(uint128,int128)"]);
const hookAbi = parseAbi([
  "function launches(bytes32) view returns(bool,bool,address,address,address,address,uint16,uint16,uint16,uint16,uint16,bool,uint64)",
  "function consult(bytes32,uint32) view returns(int24,bool,uint32)",
  "function maxCoveredSeconds() view returns(uint32)",
]);
const legacyAbi = parseAbi([
  "function getLaunchedToken(address) view returns((address token,address curve,address deployer,address creatorFeeRecipient,address pairToken,uint256 graduationThreshold,uint24 poolFee,int24 tickSpacing,uint16 creatorTaxBps,bool buybackEnabled,uint8 phase,uint256 sweptQuote,uint256 sweptTokens,uint256 sweptAt,bool exists))",
  "function memeHook() view returns(address)",
  "function poolManager() view returns(address)",
]);
export type PonsLiquidityReference = { source: "pons_v2" | "pons_v3"; tokenPriceUsd: number; marketCapUsd: number; poolId?: `0x${string}`; nativePoolPaysLpFees: boolean };
export function liquidityPricesAgree(a: number, b: number, tolerance = .2) {
  return Number.isFinite(a) && a > 0 && Number.isFinite(b) && b > 0 && Math.abs(Math.log(a / b)) <= Math.log(1 + tolerance);
}

/** A canonical Pons market, not a provider's arbitrary pool or an invented
 * independent oracle. All identity, reserve and pool reads use the same block.
 * Only a verified V3 native pool may authorize single-source initialization.
 */
export async function readPonsLiquidityReference(c: ReturnType<typeof createPublicClient>, token: Address, block: bigint,
  prices: Partial<{ ETH: number; USDG: number }> = {}): Promise<PonsLiquidityReference | null> {
  const legacy = (process.env.PONS_V2_FACTORY_ADDRESS || DEFAULT_PONS_V2_FACTORY) as Address;
  for (const factory of [...new Set([legacy.toLowerCase(), PONS_V3_FACTORY.toLowerCase()])] as Address[]) {
    const portal = factory === PONS_V3_FACTORY.toLowerCase();
    // An unrecognized token retains the generic multi-source pricing path.
    const launch = await c.readContract({ address: factory, abi: legacyAbi, functionName: "getLaunchedToken", args: [token], blockNumber: block }).catch(() => null);
    if (!launch?.exists) continue;
    if (launch.token.toLowerCase() !== token.toLowerCase() || ![0, 2].includes(launch.phase) || portal && launch.phase !== 2) throw new Error("LP_REFERENCE_PRICE_UNAVAILABLE");
    if (portal && (launch.poolFee !== 0 || (await c.readContract({ address: factory, abi: legacyAbi, functionName: "poolManager", blockNumber: block })).toLowerCase() !== A.v4Manager)) throw new Error("LP_REFERENCE_PRICE_UNAVAILABLE");
    const [decimals, supply, quote] = await Promise.all([
      c.readContract({ address: token, abi: erc20Abi, functionName: "decimals", blockNumber: block }),
      c.readContract({ address: token, abi: erc20Abi, functionName: "totalSupply", blockNumber: block }),
      quoteDetails(c, launch.pairToken, undefined, A.v4View, block),
    ]);
    const suppliedQuote = launch.pairToken === zeroAddress ? prices.ETH : launch.pairToken.toLowerCase() === A.usdg ? prices.USDG : undefined;
    const quoteUsd = suppliedQuote && suppliedQuote > 0 ? suppliedQuote : quote.usd;
    let tokenInQuote: number, poolId: `0x${string}` | undefined;
    if (launch.phase === 0) {
      if (launch.curve === zeroAddress) throw new Error("LP_REFERENCE_PRICE_UNAVAILABLE");
      const [reserveQuote, reserveToken] = await c.readContract({ address: launch.curve, abi: curveAbi, functionName: "getReserves", blockNumber: block });
      if (reserveQuote <= 0n || reserveToken <= 0n) throw new Error("LP_REFERENCE_PRICE_UNAVAILABLE");
      tokenInQuote = Number(formatUnits(reserveQuote, quote.decimals)) / Number(formatUnits(reserveToken, decimals));
    } else {
      const hook = portal
        ? await c.readContract({ address: factory, abi: ponsV3FactoryAbi, functionName: "hookOf", args: [token], blockNumber: block })
        : await c.readContract({ address: factory, abi: legacyAbi, functionName: "memeHook", blockNumber: block });
      if (hook === zeroAddress) throw new Error("LP_REFERENCE_PRICE_UNAVAILABLE");
      poolId = ponsPoolId(token, launch.pairToken, launch.poolFee, launch.tickSpacing, hook);
      const [slot, active] = await Promise.all([
        c.readContract({ address: A.v4View, abi: liquidityReadAbi, functionName: "getSlot0", args: [poolId], blockNumber: block }),
        c.readContract({ address: A.v4View, abi: liquidityReadAbi, functionName: "getLiquidity", args: [poolId], blockNumber: block }),
      ]);
      if (slot[0] <= 0n) throw new Error("LP_REFERENCE_PRICE_UNAVAILABLE");
      const tokenIs0 = BigInt(token) < BigInt(launch.pairToken);
      if (active <= 0n) {
        // A never-traded one-sided launch can sit exactly at its boundary
        // with zero *active* liquidity. Authenticate real liquidity beginning
        // there in the buy direction, rather than trusting an empty-range
        // spot or today's mutable launch-config opening tick.
        const boundary = liquidityTickAtSqrt(slot[0]);
        if (!portal || launch.tickSpacing <= 0 || boundary % launch.tickSpacing !== 0 || liquiditySqrtTick(boundary) !== slot[0]) throw new Error("LP_REFERENCE_PRICE_UNAVAILABLE");
        const [gross, net] = await c.readContract({ address: A.v4View, abi: boundaryAbi, functionName: "getTickLiquidity", args: [poolId, boundary], blockNumber: block });
        if (gross <= 0n || (tokenIs0 ? net <= 0n : net >= 0n)) throw new Error("LP_REFERENCE_PRICE_UNAVAILABLE");
      }
      tokenInQuote = (tokenIs0 ? (Number(slot[0]) / 2 ** 96) ** 2 : 1 / (Number(slot[0]) / 2 ** 96) ** 2) * 10 ** (decimals - quote.decimals);
      if (portal) {
        const registration = await c.readContract({ address: hook, abi: hookAbi, functionName: "launches", args: [poolId], blockNumber: block });
        if (!registration[0] || registration[1] !== tokenIs0 || registration[2].toLowerCase() !== token.toLowerCase()
          || registration[3].toLowerCase() !== launch.pairToken.toLowerCase()) throw new Error("LP_REFERENCE_PRICE_UNAVAILABLE");
        const history = await Promise.all([
          c.readContract({ address: hook, abi: hookAbi, functionName: "consult", args: [poolId, 300], blockNumber: block }),
          c.readContract({ address: hook, abi: hookAbi, functionName: "maxCoveredSeconds", blockNumber: block }),
        ]).catch(() => null);
        // No/old history is not a second source. Use the current authenticated
        // primary market; when usable TWAP exists it must corroborate spot.
        if (history?.[0][1] && history[0][2] >= 300 && history[0][2] <= history[1]) {
          const mean = 1.0001 ** history[0][0];
          const twap = (tokenIs0 ? mean : 1 / mean) * 10 ** (decimals - quote.decimals);
          if (!liquidityPricesAgree(tokenInQuote, twap)) throw new Error("LP_REFERENCE_PRICE_DISAGREEMENT");
        }
      }
    }
    const tokenPriceUsd = tokenInQuote * quoteUsd, marketCapUsd = tokenPriceUsd * Number(formatUnits(supply, decimals));
    if (![tokenPriceUsd, marketCapUsd].every(n => Number.isFinite(n) && n > 0)) throw new Error("LP_REFERENCE_PRICE_UNAVAILABLE");
    return { source: portal ? "pons_v3" : "pons_v2", tokenPriceUsd, marketCapUsd, poolId, nativePoolPaysLpFees: !portal && launch.phase === 2 && launch.poolFee > 0 };
  }
  return null;
}
