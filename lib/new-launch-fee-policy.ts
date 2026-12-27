import type { WalletCommand } from "../convex/walletCommands";

export const NEW_LAUNCH_SELF_BURN_UNAVAILABLE = "⚠️ New launches send creator fees directly to your Pons Bot wallet, unless you choose Pons fee assignment or holder sharing. Percentage token buyback-and-burn is only available for existing automated-fee tokens. Reply with your launch request without that percentage.";

// Deliberately hardcoded: legacy fee-worker flags must never enroll a new
// launch into Pons Bot's vaults. Native Pons buyback/tax and holder sharing are
// independent features and must not be confused with our self-burn layer.
export function newLaunchFeeRejection(command: WalletCommand) {
  return command.kind === "launch" && command.selfBurnBps !== undefined
    ? NEW_LAUNCH_SELF_BURN_UNAVAILABLE : undefined;
}
