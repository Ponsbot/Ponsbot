import { encodeAbiParameters, keccak256, parseAbi, zeroAddress, type Address } from "viem";

// This is a separate stack. Never replace the legacy PONS_V2_FACTORY_ADDRESS.
export const PONS_V3_FACTORY = "0x134216dE473810945cD63d6c874e7a5c42E64ced" as Address;
export const PONS_V3_DISTRIBUTOR_FACTORY = "0xd4C760E573053c96ff7d59f1811D57656E53D679" as Address;
export const isPonsV3Factory = (value?: string) => value?.toLowerCase() === PONS_V3_FACTORY.toLowerCase();
export function selectPonsLaunchVersion(input:{pinned?:2|3;source?:string;createdAt:number;enabled:boolean;cutover:number;hasPrediction:boolean}):2|3 {
  if(input.pinned)return input.pinned;
  return input.source==="x" && input.enabled && Number.isFinite(input.cutover)
    && input.createdAt>=input.cutover && !input.hasPrediction ? 3 : 2;
}
export const ponsV3FactoryAbi = parseAbi([
  "struct Socials { string twitter; string telegram; string discord; string website; string farcaster; }",
  "struct TokenParams { string name; string symbol; string logo; string description; Socials socials; address creatorFeeRecipient; uint16 creatorTaxBps; bool buybackEnabled; bytes32 expectedEconomics; bytes32 salt; }",
  "function launchTokenInstant(TokenParams params,uint256 launchConfigId,address pairToken,uint256 devBuyQuote,uint256 minDevBuyOut) payable returns(address token,uint256 positionId)",
  "function previewLaunchEconomics(uint256 launchConfigId,address pairToken) view returns(bytes32)",
  "function launchFee() view returns(uint256)",
  "function canLaunch(address launcher) view returns(bool)",
  "function approvedPairTokens(address pairToken) view returns(bool)",
  "function getLaunchConfig(uint256 id) view returns(uint256 supply,uint24 poolFee,int24 tickSpacing,int24 openingTick,bool enabled)",
  "function pairTokenEconomics(address pairToken) view returns(uint8 decimals,int24 openingTick,uint256 supply)",
  "function hookOf(address token) view returns(address)",
  "function defaultHook() view returns(address)",
  "function feeEscrow() view returns(address)",
  "function getLaunchedToken(address token) view returns((address token,address curve,address deployer,address creatorFeeRecipient,address pairToken,uint256 graduationThreshold,uint24 poolFee,int24 tickSpacing,uint16 creatorTaxBps,bool buybackEnabled,uint8 phase,uint256 sweptQuote,uint256 sweptTokens,uint256 sweptAt,bool exists))",
  "event TokenLaunchedInstant(address indexed token,address indexed deployer,address indexed pairToken,uint256 launchConfigId,uint256 positionId,int24 startTick)",
]);

export function ponsPoolId(token: Address, pair: Address, fee: number, spacing: number, hook: Address) {
  const [a,b] = BigInt(token) < BigInt(pair) ? [token,pair] : [pair,token];
  return keccak256(encodeAbiParameters(
    [{type:"address"},{type:"address"},{type:"uint24"},{type:"int24"},{type:"address"}],
    [a,b,fee,spacing,hook],
  ));
}

export function ponsV3LaunchValue(fee: bigint, pair: Address, buy: bigint) {
  if (fee < 0n || buy < 0n) throw new Error("Invalid launch amount");
  return fee + (pair === zeroAddress ? buy : 0n);
}

/** Opening buy is hook-tax exempt. Derive a conservative minimum from the
 * single-sided position, then require the real launch simulation to meet it.
 * Never use this approximation as evidence of an executed buy. */
export function ponsV3OpeningMinimum(supply: bigint, openingTick: number, quote: bigint) {
  if (quote === 0n) return 0n;
  if (supply <= 0n || !Number.isInteger(openingTick) || Math.abs(openingTick)>887272)
    throw new Error("Invalid Pons opening configuration");
  const price = Math.pow(1.0001, openingTick);
  const scaled = price * 1e36;
  if (!Number.isFinite(scaled) || scaled < 1) throw new Error("Unsupported Pons opening price");
  const virtualQuote = supply * BigInt(Math.floor(scaled)) / 10n**36n;
  const expected = supply * quote / (virtualQuote + quote);
  const minimum = expected * 9750n / 10000n;
  if (minimum <= 0n) throw new Error("Opening buy is too small");
  return minimum;
}
