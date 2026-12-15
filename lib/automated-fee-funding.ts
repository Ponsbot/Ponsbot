/** Health reserves are role-specific, not a transaction spend authorization.
 * Actual transactions still simulate their full cost and enforce wallet funds. */
export function automatedFeeFundingRequirements(gasPriceWei: bigint) {
  if (gasPriceWei <= 0n) throw new Error('Operational gas price unavailable');
  const reserve = (gas: bigint, floor: bigint) => {
    const estimated = (gas * gasPriceWei * 110n + 99n) / 100n;
    return (estimated > floor ? estimated : floor).toString();
  };
  return {
    // Match the existing new-launch preflight floor, with enough gas for a
    // vault/layer deployment when network fees are elevated.
    admin: reserve(4_000_000n, 3_000_000_000_000_000n),
    keeper: reserve(5_000_000n, 100_000_000_000_000n),
    guardian: reserve(150_000n, 10_000_000_000_000n),
    // The independent quote authorizer signs off-chain; it sends no gas tx.
    quoteAuthorizer: '0',
  };
}
