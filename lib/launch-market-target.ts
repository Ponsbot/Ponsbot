import { isPonsV3Factory, PONS_V3_FACTORY } from "./pons-v3";

const ZERO = "0x0000000000000000000000000000000000000000";
type LaunchIdentity = {
  tokenAddress?: string; poolAddress?: string; poolId?: string;
  factoryAddress?: string; protocolVersion?: number; pairToken?: string;
};

/** V3 has a V4 pool ID, not a bonding-curve address. Zero here explicitly
 * means "no curve"; consumers must use the V3 factory/pool identity. */
export function launchMarketTarget(launch: LaunchIdentity) {
  if (!launch.tokenAddress) return null;
  const instant = launch.protocolVersion === 3 || isPonsV3Factory(launch.factoryAddress);
  if (!instant && !launch.poolAddress) return null;
  return {
    tokenAddress: launch.tokenAddress,
    curveAddress: instant ? ZERO : launch.poolAddress!,
    factoryAddress: instant ? PONS_V3_FACTORY : launch.factoryAddress,
    protocolVersion: instant ? 3 : launch.protocolVersion,
    ...(instant && /^0x[\da-f]{64}$/i.test(launch.poolId || "") ? { poolId: launch.poolId } : {}),
    pairToken: launch.pairToken || ZERO,
  };
}
