export const FEE_PREPARATION_FAILURE_LIMIT = 8;

export function feePreparationRetry(previousFailures: number, detail: string) {
  const failures = Math.max(0, previousFailures || 0) + 1;
  const configurationFailure = /does not match.*configuration|(?:not|isn't|is not) configured|configuration (?:mismatch|invalid)|predicted vault mismatch|not an approved.*stack|addresses are not configured/i.test(detail);
  return {
    failures,
    manualReview: configurationFailure || failures >= FEE_PREPARATION_FAILURE_LIMIT,
    delayMs: Math.min(15 * 60_000, 30_000 * 2 ** Math.min(failures - 1, 5)),
    diagnosticCode: configurationFailure ? "ENROLLMENT_PREPARATION_CONFIG_FAILED"
      : failures >= FEE_PREPARATION_FAILURE_LIMIT ? "ENROLLMENT_PREPARATION_RETRY_LIMIT" : "ENROLLMENT_EXECUTION_FAILED",
  };
}
