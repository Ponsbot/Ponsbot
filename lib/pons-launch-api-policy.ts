import type { WalletCommand } from "../convex/walletCommands";

// Portable wire type: Convex must not import the Node/Next signer module, even
// through a type-only edge in its separate TypeScript project.
export type ApiAdvanceResult = { remoteId?: string; state: "pending" | "confirmed" | "failed"; code?: string; waitMs?: number;
  tokenAddress?: string; transactionHash?: string; poolId?: string; positionId?: string; blockNumber?: string; imageUri?: string; pairToken?: string };

export const LEGACY_FREE_LAUNCH_MESSAGE = "Only new Pons Bot wallets receive free launches. Send me a DM if you'd like to update your X account with a new wallet.";

// These options need the existing wallet-funded contract workflow. Never omit
// one, spend user funds as an automatic fallback, or silently launch differently.
export function apiLaunchCompatible(command: Extract<WalletCommand, { kind: "launch" }>) {
  return !command.devBuy && !command.holderFeeSharing && !command.feeRecipient && command.selfBurnBps === undefined;
}

export function ponsApiFailureMessage(code: string) {
  switch (code) {
    case "pair_not_approved": return "⚠️ Pons doesn’t currently support that pairing asset. Reply with a different pairing asset to continue your launch.";
    case "invalid_params": return "⚠️ Pons couldn't accept those launch details. Use a name of up to 32 letters, digits or single spaces, a ticker of up to 10 letters or digits, and an attached image, then reply with your corrected launch request.";
    case "internal_request_invalid": return "⚠️ The free-launch request couldn't be prepared correctly. No token was launched. Please try again shortly.";
    case "name_blocked": return "⚠️ Pons couldn't accept that name or ticker. Reply with a different name and ticker to continue.";
    case "unsupported_image": case "image_too_large": case "moderation_rejected": return "⚠️ Pons couldn't accept that image. Attach a different PNG, JPEG or WebP under 5 MB, then reply with your launch request.";
    case "daily_limit_reached": return "⏰ Your wallet's free-launch allowance is used for today. It resets at 00:00 UTC. Please make a new launch post after it resets.";
    case "budget_exhausted": return "⏰ Pons's free-launch budget is unavailable until 00:00 UTC. Please make a new launch post after it resets.";
    case "unauthorized": return "⚠️ Free launches are temporarily unavailable for your wallet. No new launch was submitted. Please try again later.";
    case "expired": case "gas_too_high": return "⚠️ Pons couldn't send this free launch before its time limit. No token was launched. Reply with your launch request to try again.";
    case "reverted": case "send_refused": case "economics_changed": return "⚠️ Pons couldn't complete this free launch. No token was launched. Reply with your launch request to try again.";
    case "duplicate_launch": case "idempotency_conflict": return "⏳ A matching launch request needs to be checked before another can be sent. I won't create a duplicate launch.";
    default: return "⚠️ Pons's free-launch service is temporarily unavailable. Please try again shortly.";
  }
}

export function apiRetryable(code: string) {
  return ["NETWORK", "rate_limited", "busy", "unavailable", "internal", "sponsor_paused", "upload_unavailable"].includes(code);
}
