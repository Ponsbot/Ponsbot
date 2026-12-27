# Delta Liquidity and current Pons launches

## Contract boundary

Existing positions and new compatible positions continue using the original
Delta manager `0x5ca6214227d1195c4b7b4b96847b8966c688295d`. This update does not
migrate NFTs, replace deployed contracts, or add unsupported partial withdrawals,
position increases, or compounding. Claims and full withdrawals retain their
existing ownership and receipt checks.

Pons native v3 launch pools have zero standard LP fees. Their hook charges fees
for creator/protocol distribution. Do not present these native pools as
fee-earning Delta recommendations. A separate compatible hookless V3/V4 pool can
be created instead, using ETH or USDG as the pair.

## Pricing and discovery

- Resolve each portal token's actual `hookOf(token)`, not the factory's current
  default hook. Funding buys use that same token-specific hook.
- Authenticate the factory record, PoolManager, full pool key, hook registration,
  decimals, supply and pool state at a pinned block.
- Require active liquidity, or an exact initialized one-sided boundary with
  positive liquidity entering in the buy direction. Reject arbitrary empty-range
  prices. Do not infer old opening prices from mutable current launch configs.
- A usable five-minute hook TWAP must agree with spot within 20%. An absent TWAP
  is not an independent source. An authenticated current portal market can
  authorize initialization before Gecko indexing; unknown tokens retain the
  existing independent-source requirement.
- Reject recommended/selected secondary pools more than 20% from the canonical
  Pons market. Large provider-reported reserves cannot override this check.
- Provider names can suggest a fee and spacing only when their reconstructed
  hookless key hashes to the full reported PoolId. Verify live canonical state
  before offering the pool. Retain bounded RPC event lookup as a fallback.
- Cached discovery remains a hint, not transaction authorization. Every opening
  is simulated and ownership, signed quote and price checks remain enforced.
- Paired-asset caches are keyed by chain and contract, not symbol. Pinned on-chain
  reserve reads and contract-matched, fresh Robinhood asset quotes prevent
  similarly named assets from sharing a cached price.

## Final opening and recovery

Before opening, verify every earlier transaction receipt against the signed
plan, including owner, destination, calldata and value. Refresh only the final
opening call using balances and approvals actually present. Keep the chosen
pool, bounds, bands, weights, deadline and slippage binding.

Measure final opening gas with a native-balance override used only for
simulation. Reserve the actual estimated gas cost with one 10% margin, then
compare against the real wallet balance. A bounded resize may reduce the final
native deposit to leave that reserve. It must not repeat funding buys or invent
token balances or approvals. Existing minimum-fill and non-dust recovery guards
remain in force.

## Verification

Run liquidity suites and paired-asset pricing tests without live credentials.
Check both root and Convex TypeScript projects and the Convex build-boundary
test. Read-only local-code probes should include a fresh portal token, an
existing compatible opening, and claims/full withdrawal of an existing position.
Do not sign or broadcast a transaction as part of these checks.

Sources: [Pons pool and liquidity](https://docs.ponsfamily.com/v3/pool-and-liquidity),
[contracts](https://docs.ponsfamily.com/v3/contracts), and
[reading a launch](https://docs.ponsfamily.com/v3/reading-state).
