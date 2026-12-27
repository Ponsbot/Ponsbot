export type CreatorEscrowClaimTarget = {
  factoryAddress: string;
  pairToken: string;
  tokenAddress?: string;
};

export type CreatorFeeClaimPlan = {
  tokenAddresses: string[];
  hasClaimableFees: boolean;
  claimTargets?: CreatorEscrowClaimTarget[];
};

const address = /^0x[\da-f]{40}$/i;
const native = /^0x0{40}$/i;

export function checkedCreatorEscrowTargets(value: unknown): CreatorEscrowClaimTarget[] {
  if (!Array.isArray(value) || value.length > 102) throw new Error("Invalid creator escrow claim plan");
  const seen = new Set<string>();
  return value.map(item => {
    if (!item || typeof item !== "object" || !address.test(item.factoryAddress)
      || native.test(item.factoryAddress) || !address.test(item.pairToken)
      || (item.tokenAddress !== undefined && !address.test(item.tokenAddress))
      || (!native.test(item.pairToken) && !item.tokenAddress)) throw new Error("Invalid creator escrow claim target");
    const key = `${item.factoryAddress.toLowerCase()}:${item.pairToken.toLowerCase()}`;
    if (seen.has(key)) throw new Error("Duplicate creator escrow claim target");
    seen.add(key);
    return { factoryAddress: item.factoryAddress.toLowerCase(), pairToken: item.pairToken.toLowerCase(),
      ...(item.tokenAddress ? { tokenAddress: item.tokenAddress.toLowerCase() } : {}) };
  });
}

export function storedCreatorEscrowTargets(request: { claimEscrowPlanJson?: string; claimEscrowCursor?: number }) {
  if (request.claimEscrowPlanJson === undefined) return undefined; // Old in-flight workflow compatibility.
  const targets = checkedCreatorEscrowTargets(JSON.parse(request.claimEscrowPlanJson));
  const cursor = request.claimEscrowCursor ?? 0;
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > targets.length) throw new Error("Invalid creator escrow claim cursor");
  return { targets, cursor };
}

export function creatorEscrowChildRequestId(requestId: string, target: CreatorEscrowClaimTarget) {
  return `${requestId}:escrow:${target.factoryAddress.toLowerCase()}:${target.pairToken.toLowerCase()}`;
}
