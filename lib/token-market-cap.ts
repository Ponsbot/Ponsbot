import { createPublicClient, encodeAbiParameters, formatUnits, keccak256, parseAbi, type Address } from "viem";
import { quoteDetails as pairedAssetQuoteDetails } from "./paired-asset-price";
import type { PublicLaunch } from "@/lib/site-data";
import { reliableHttp } from "@/lib/rpc-http";
import { DEFAULT_PONS_V2_FACTORY, DEFAULT_PONS_V4_STATE_VIEW } from "@/lib/pons-runtime-defaults";
import { PONS_V3_FACTORY, ponsV3FactoryAbi, isPonsV3Factory } from "./pons-v3";

const DEFAULT_FACTORY = DEFAULT_PONS_V2_FACTORY as Address;
const DEFAULT_STATE_VIEW = DEFAULT_PONS_V4_STATE_VIEW as Address;
const CACHE_MS = 60_000;
const factoryAbi = parseAbi([
  "function getLaunchedToken(address token) view returns ((address token,address curve,address deployer,address creatorFeeRecipient,address pairToken,uint256 graduationThreshold,uint24 poolFee,int24 tickSpacing,uint16 creatorTaxBps,bool buybackEnabled,uint8 phase,uint256 sweptQuote,uint256 sweptTokens,uint256 sweptAt,bool exists) launched)",
  "function memeHook() view returns (address)",
]);
const curveAbi = parseAbi(["function getReserves() view returns (uint256 quoteReserve,uint256 tokenReserve)"]);
const erc20Abi = parseAbi(["function totalSupply() view returns (uint256)", "function decimals() view returns (uint8)", "function symbol() view returns (string)"]);
const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96,int24 tick,uint24 protocolFee,uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
]);
const marketCapCache = new Map<string, { value?: number; expiresAt: number }>();

function rpcClient(signal?: AbortSignal) {
  return createPublicClient({ batch: { multicall: true }, transport: reliableHttp(process.env.ROBINHOOD_RPC_URL || "https://rpc.mainnet.chain.robinhood.com", { timeout: 8_000, ...(signal ? { fetchOptions: { signal } } : {}) }) });
}

export type MarketInfrastructure = { factory: Address; stateView: Address };

function marketInfrastructure(input?: MarketInfrastructure): MarketInfrastructure {
  return input || {
    factory: (process.env.PONS_V2_FACTORY_ADDRESS || DEFAULT_FACTORY) as Address,
    stateView: (process.env.PONS_V4_STATE_VIEW_ADDRESS || DEFAULT_STATE_VIEW) as Address,
  };
}

export async function addMarketCaps<T extends PublicLaunch>(launches: T[], infrastructure?: MarketInfrastructure): Promise<T[]> {
  return await Promise.all(launches.map(async (launch) => {
    if (!launch.tokenAddress || !/^0x[a-fA-F0-9]{40}$/.test(launch.tokenAddress)) return launch;
    if (launch.marketCapUsd !== undefined && launch.marketCapUpdatedAt !== undefined && Date.now() - launch.marketCapUpdatedAt < CACHE_MS) return launch;
    try {
      const marketCapUsd = await tokenMarketCapUsd(launch.tokenAddress as Address, undefined, undefined, infrastructure);
      return marketCapUsd === undefined ? launch : { ...launch, marketCapUsd, marketCapUpdatedAt: Date.now() };
    } catch (error) {
      console.error("token_market_cap_failed", launch.tokenAddress, error instanceof Error ? error.message : "unknown");
      return launch;
    }
  }));
}

export async function tokenMarketCapUsd(token: Address, blockNumber?: bigint, signal?: AbortSignal, configured?: MarketInfrastructure) {
  signal?.throwIfAborted();
  const key = token.toLowerCase();
  const existing = marketCapCache.get(key);
  if (blockNumber === undefined && existing && existing.expiresAt > Date.now()) return existing.value;
  const rpc = rpcClient(signal);
  const infrastructure = marketInfrastructure(configured);
  let factory=infrastructure.factory;
  let launched = await rpc.readContract({ address: factory, abi: factoryAbi, functionName: "getLaunchedToken", args: [token], blockNumber });
  if(!launched.exists && !isPonsV3Factory(factory)) {
    launched=await rpc.readContract({address:PONS_V3_FACTORY,abi:ponsV3FactoryAbi,functionName:"getLaunchedToken",args:[token],blockNumber});
    factory=PONS_V3_FACTORY;
  }
  if (!launched.exists || launched.phase === 1 || launched.phase === 3) return remember(key, undefined);
  const [supplyRaw, tokenDecimals, quote] = await Promise.all([
    rpc.readContract({ address: token, abi: erc20Abi, functionName: "totalSupply", blockNumber }),
    rpc.readContract({ address: token, abi: erc20Abi, functionName: "decimals", blockNumber }),
    quoteDetails(rpc, launched.pairToken, signal, infrastructure.stateView, blockNumber),
  ]);
  const supply = Number(formatUnits(supplyRaw, tokenDecimals));
  let tokenPriceInQuote: number;
  if (launched.phase === 0) {
    const [quoteReserve, tokenReserve] = await rpc.readContract({ address: launched.curve, abi: curveAbi, functionName: "getReserves", blockNumber });
    tokenPriceInQuote = Number(formatUnits(quoteReserve, quote.decimals)) / Number(formatUnits(tokenReserve, tokenDecimals));
  } else {
    const hook = isPonsV3Factory(factory)
      ? await rpc.readContract({address:factory,abi:ponsV3FactoryAbi,functionName:"hookOf",args:[token],blockNumber})
      : await rpc.readContract({ address: factory, abi: factoryAbi, functionName: "memeHook", blockNumber });
    const [currency0, currency1] = launched.pairToken.toLowerCase() < token.toLowerCase() ? [launched.pairToken, token] : [token, launched.pairToken];
    const poolId = keccak256(encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [currency0, currency1, launched.poolFee, launched.tickSpacing, hook],
    ));
    const [sqrtPriceX96] = await rpc.readContract({ address: infrastructure.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [poolId], blockNumber });
    const rawCurrency1Per0 = (Number(sqrtPriceX96) / 2 ** 96) ** 2;
    const tokenIsCurrency0 = token.toLowerCase() === currency0.toLowerCase();
    tokenPriceInQuote = tokenIsCurrency0
      ? rawCurrency1Per0 * 10 ** (tokenDecimals - quote.decimals)
      : (1 / rawCurrency1Per0) * 10 ** (tokenDecimals - quote.decimals);
  }
  const value = supply * tokenPriceInQuote * quote.usd;
  const valid = Number.isFinite(value) && value >= 0 ? value : undefined;
  return blockNumber === undefined ? remember(key, valid) : valid;
}

export async function tokenUnitPriceUsd(token: Address, signal?: AbortSignal, infrastructure?: MarketInfrastructure) {
  signal?.throwIfAborted();
  const [marketCap, supplyRaw, decimals] = await Promise.all([
    tokenMarketCapUsd(token, undefined, signal, infrastructure),
    rpcClient(signal).readContract({ address: token, abi: erc20Abi, functionName: "totalSupply" }),
    rpcClient(signal).readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
  ]);
  const supply = Number(formatUnits(supplyRaw, decimals));
  if (marketCap === undefined || !Number.isFinite(supply) || supply <= 0) return undefined;
  return marketCap / supply;
}

function remember(key: string, value?: number) {
  marketCapCache.set(key, { value, expiresAt: Date.now() + CACHE_MS });
  return value;
}

export async function quoteDetails(rpc: ReturnType<typeof createPublicClient>, pairToken: Address, signal?: AbortSignal, configuredStateView?: Address, blockNumber?: bigint) {
  return pairedAssetQuoteDetails(rpc, pairToken, signal, configuredStateView, blockNumber);
}
