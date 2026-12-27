# Pons factory compatibility

## Protocol boundary

New eligible X launches use the official instant-launch factory. Existing tokens and prepared requests keep their original factory and fee stack. Discover a pair against the request's pinned factory; do not decode the new factory's `(decimals, openingTick, supply)` as legacy bonding-curve economics.

Read current configs, launch eligibility, launch fee and `previewLaunchEconomics` for every launch. Resolve the hook per token with `hookOf(token)`, not the factory's current default when reading an older launch. Preserve both the pool ID and position ID in preparation and receipt reconciliation paths.

## Current implementation

- Instant native and paired launches, deterministic recipient enrollment, opening developer buys, holder distributors and receipt reconciliation.
- Separate legacy/new fee stacks, with request-local signer configuration.
- Pons Bot creator-share buyback-and-burn, reassignment and payouts.
- Pair discovery against the pinned factory, catalog-derived name/ticker aliases, and route validation before funding purchases.
- USDG explicitly uses six decimals. Reinitializing the registry must not overwrite that with an 18-decimal default.

## Pending conversion support

The catalog includes verified identities for DKNG, MNST, DASH, KO, HAS, DPZ, CMG, SBUX, SONY, SPOT and PEP. Their currently useful conversion liquidity is against USDG, not direct native ETH. wsNET also needs a USDG bridge.

These entries are indexed candidates, not advertised as fully supported automated-fee launch pairs. The public list includes reviewed implemented routes only. An unsupported automated fee route must be rejected before any funding purchase and preserve a continuation for choosing another pair.

Supporting these pairs completely requires:

1. **Built:** `PonsBotBridgedBuybackExecutor`, a separately deployed executor, preserving the existing direct-route executors and deployed vaults. It uses reviewed hookless V3/V4 first hops, a fixed USDG/WETH fee tier, exact-input/output balance checks, allowance cleanup and signed final native/PONSBOT minima. Donations are not consumed or burned.
2. **Built:** live two-hop quoting and new-stack-only runtime selection. Installation checks require matching constructor dependencies, adapter allowlisting, deployed code hash, and the expected per-asset route. Legacy workers cannot select this executor.
3. **Built:** an atomic ETH → WETH → USDG → asset funding path for DKNG, HAS, SONY and SPOT. It uses the deployed Universal Router's newer V3 ABI (including the per-hop-price array), pays V4 settlement from its own intermediate balance, and refunds unused USDG. Existing persisted funding-child requests provide retry deduplication. V3-only bridge assets use the existing V3 multihop path.
4. **Verified locally:** adversarial contract tests and all 12 conversion routes on a current-chain fork, plus the four mixed funding paths. A fork is not a live transaction.
5. **Not activated:** deploy the additional executor, configure the 12 routes, code-pin it in the V3 adapter while only the V3 control is paused, verify it, then configure its address in Pons Vercel and Convex as `PONS_V3_AUTOMATED_FEE_BRIDGED_BUYBACK_EXECUTOR_ADDRESS`. No global credentials or old-stack settings should change. Only publish the pairs after the complete installed state is verified; never encode a USDG bridge as a direct `.route` in the catalog.

`scripts/plan-pons-v3-usdg-bridge.mjs` produces a read-only plan with constructor
wiring and route calldata. It neither signs nor broadcasts, and its runtime
template hash is not a deployed-runtime hash (immutables must be accounted for).
`scripts/test-pons-portal-fork.mjs` runs the opt-in disposable fork tests without
CDP credentials. The normal contract suite skips those network-dependent tests.

## Two-pass review improvements

- Launch preflight now validates the active chain, config, terms hash, current
  fee, pair approval, token decimals and pair economics at one block. The final
  launch still pins the official economics hash; a later protocol change reverts
  rather than accepting different terms.
- Every new launch requiring automated fees checks the selected pair's actual
  installed route before any funding purchase. A configuration hint alone does
  not authorize a new bridge.
- Receipt confirmation checks the original predicted token, deployer, pair,
  config ID, position ID, phase, fee recipient, native options, and per-token
  hook/pool identity. An event alone is not accepted as proof of the right launch.
- Amount valuation uses the launch's recorded hook rather than silently falling
  back to the old factory's current hook. USDG-bridged valuations share the live
  path used for funding.
- A wrapped route-readiness error retains the user-facing pair-selection
  continuation. Confirmed funding remains a separate durable child, not a reason
  to buy again when a later launch step is retried.

TTEQ and ANT are not added to the new-launch catalog: the legacy factory approves them, but the new factory does not as of the December 26 check.

## Additional native Pons options

The documented native creator tax, protocol buyback-and-vesting controls, alternative approved hooks and configurable launch presets are not all exposed as user-selectable Pons Bot options yet.

In particular, native Pons buyback is **vesting**, not burning. The current Pons Bot primary vault does not expose arbitrary vest-release or non-pair-asset escrow claims. Do not turn native buyback on with that vault as recipient without adding and testing the corresponding custody, claim, accounting and payout path. Do not interpret an ordinary Pons Bot buyback-and-burn percentage request as consent to enable native vesting.

Any new implementation must apply only to future eligible launches. Never retrofit immutable existing vaults, re-enroll an exited program, or change an older token's rights merely because a new factory feature was added.

## Reference documentation

- [Contracts](https://docs.ponsfamily.com/v3/contracts)
- [Launching](https://docs.ponsfamily.com/v3/launching)
- [Creator controls](https://docs.ponsfamily.com/v3/creator-controls)
- [Buyback and vesting](https://docs.ponsfamily.com/v3/buyback-and-vesting)
- [Claims](https://docs.ponsfamily.com/v3/claiming-fees)
