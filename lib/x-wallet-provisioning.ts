import type { WalletCommand } from "../convex/walletCommands";
import { apiLaunchCompatible, ponsApiFailureMessage } from "./pons-launch-api-policy";

export const X_WALLET_REQUIRED_MESSAGE = "👛 Ask me to show your wallet first, then fund it and send your transaction request.";

/** Only explicit wallet reads and an admitted first launch may allocate an X
 * identity. A failed read/transaction must never silently replace that identity. */
export function xWalletProvisioningKind(command: WalletCommand) {
  if (["create_wallet", "show_wallet", "show_balance"].includes(command.kind)) return "regular";
  if (command.kind === "launch") return "launch";
  return "none";
}

export function newXLaunchRejection(command: Extract<WalletCommand, {kind:"launch"}>, mediaUrl?: string) {
  if (!apiLaunchCompatible(command))
    return "👛 These launch options need a funded wallet. Ask me to show your wallet first, fund it, then send your launch request.";
  if (!/^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u.test(command.name)
    || Array.from(command.name).length > 32 || new TextEncoder().encode(command.name).length > 64
    || !/^[\p{L}\p{N}]+$/u.test(command.symbol)
    || Array.from(command.symbol).length > 10 || new TextEncoder().encode(command.symbol).length > 16)
    return ponsApiFailureMessage("invalid_params");
  try {
    const url = new URL(mediaUrl || "");
    if (url.protocol === "https:" && url.hostname === "pbs.twimg.com" && !url.username && !url.password && !url.port) return undefined;
  } catch { /* Missing or untrusted image. Do not allocate a reserve. */ }
  return "🖼️ Attach a PNG, JPEG or WebP image under 5 MB, then reply with your launch request.";
}
