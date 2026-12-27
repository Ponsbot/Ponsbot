import { AUTOMATED_FEE_PAIR_ROUTES } from "./automated-fee-pair-routes";
import { ponsUsdgBridgeRoute } from "./pons-usdg-bridge-routes";

export const LAUNCH_PAIR_FEE_ROUTE_MESSAGE = "⚠️ This pairing asset isn't ready for automated creator-fee processing yet. No funding swaps or launch were submitted. Reply with a different pairing asset to continue your launch.";
export function isRecoverableLaunchPairMessage(message: string) {
  return message === LAUNCH_PAIR_FEE_ROUTE_MESSAGE
    || message === "⚠️ Pons doesn’t currently support that pairing asset. Reply with a different pairing asset to continue your launch.";
}

export function requiresLaunchFeeRoute(input: { automatedFees: boolean; enrollment: boolean; holderFeeSharing?: boolean }) {
  return input.automatedFees && input.enrollment && !input.holderFeeSharing;
}

export function hasLaunchFeeRoute(pair: string, options?: {protocolVersion:number;bridgeExecutor?:string}) {
  return /^0x0{40}$/i.test(pair) || AUTOMATED_FEE_PAIR_ROUTES.some(route => route.pairAsset.toLowerCase() === pair.toLowerCase())
    || Boolean(options?.protocolVersion===3 && /^0x[0-9a-f]{40}$/i.test(options.bridgeExecutor||"")
      && !/^0x0{40}$/i.test(options.bridgeExecutor||"") && ponsUsdgBridgeRoute(pair));
}
