// Persist only known codes, never provider messages, URLs, credentials or model output.
const safeCodes = new Set([
  "LIVE_PAYLOAD_INVALID", "LIVE_REQUEST_TIMEOUT", "LIVE_UNCLASSIFIED_FAILURE",
  "LIVE_CHECK_FAILED", "LIVE_MARKETS_UNAVAILABLE", "LIVE_HOLDINGS_INCOMPLETE", "LIVE_TRADING_ASSET_UNAVAILABLE",
  "LIVE_BALANCE_REFRESH_FAILED", "LIVE_BALANCES_UNAVAILABLE", "SIGNER_NOT_CONFIGURED",
  "MODEL_LIMIT", "INSUFFICIENT_GAS_RESERVE", "LIVE_DAILY_LIMIT", "LIVE_BUY_LIMIT",
  "POSITION_LIMIT", "INSUFFICIENT_TOKEN_BALANCE", "CLOCK_ROLLBACK", "NOT_PLATFORM_TOKEN",
  "SECONDARY_TRADE_QUOTA", "WALLET_BUSY", "WALLET_NOT_READY",
  "MODEL_UNAVAILABLE", "MODEL_RATE_LIMIT", "MODEL_NOT_CONFIGURED", "MODEL_RESPONSE_INVALID", "MODEL_EMPTY_RESPONSE",
  "LIVE_CONTEXT_FAILED", "LIVE_COMPLETION_FAILED", "WORKER_LEASE_EXPIRED",
]);
export function agentFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (safeCodes.has(message)) return message;
  if (error instanceof Error && error.name === "ZodError") return "LIVE_PAYLOAD_INVALID";
  if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) return "LIVE_REQUEST_TIMEOUT";
  return "LIVE_UNCLASSIFIED_FAILURE";
}

/** Model calls cannot submit transactions. Retry only transient provider/output failures. */
export function retryableAgentModelFailure(error: unknown): boolean {
  return ["MODEL_UNAVAILABLE", "MODEL_RATE_LIMIT", "MODEL_EMPTY_RESPONSE", "MODEL_RESPONSE_INVALID", "LIVE_REQUEST_TIMEOUT"].includes(agentFailureCode(error));
}

export function agentFailureSummary(code: string | undefined, kind: "thought" | "trade", hasTransactions = false, executionAttempted = false): string {
  if (hasTransactions) return "The trade did not fully complete. Confirmed steps are linked below; any remaining assets stay in the bot wallet.";
  if (executionAttempted) return "The trade could not be completed. Check the bot wallet's transaction history for its latest status.";
  const detail = (() => {
    switch (code) {
      case "MODEL_UNAVAILABLE": case "MODEL_RATE_LIMIT": case "MODEL_EMPTY_RESPONSE": case "MODEL_RESPONSE_INVALID":
        return "The bot could not obtain a valid trading decision this time.";
      case "MODEL_NOT_CONFIGURED": return "The bot's decision service is unavailable.";
      case "MODEL_LIMIT": return "The bot reached its daily decision allowance.";
      case "LIVE_MARKETS_UNAVAILABLE": case "LIVE_CONTEXT_FAILED": case "LIVE_TRADING_ASSET_UNAVAILABLE":
        return "Market checks could not be completed.";
      case "LIVE_BALANCE_REFRESH_FAILED": case "LIVE_HOLDINGS_INCOMPLETE": case "LIVE_BALANCES_UNAVAILABLE":
        return "The bot could not verify its wallet balances.";
      case "LIVE_DAILY_LIMIT": return "The bot reached its daily trading allowance.";
      case "LIVE_BUY_LIMIT": return "The proposed purchase exceeded the bot's spending limit.";
      case "POSITION_LIMIT": return "The bot reached its permitted number of trading positions.";
      case "INSUFFICIENT_GAS_RESERVE": return "The bot must retain more ETH for gas.";
      case "INSUFFICIENT_TOKEN_BALANCE": return "The proposed sale exceeded the available token balance.";
      case "WALLET_BUSY": return "An earlier wallet action is still being processed.";
      case "WORKER_LEASE_EXPIRED": case "LIVE_REQUEST_TIMEOUT": return "A required check timed out.";
      case "SECONDARY_TRADE_QUOTA": return "The proposed asset was outside the bot's current trading allowance.";
      default: return "A required check could not be completed.";
    }
  })();
  return kind === "thought" ? "This observation could not be completed." : `${detail} No transaction was submitted by this trade cycle.`;
}
