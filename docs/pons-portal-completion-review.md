# Pons portal integration: completion review

## Scope and boundary

New eligible X launches use the official instant-launch factory. Existing and
already-prepared launches remain pinned. This work does not migrate older tokens,
change BEE6's exited fee ownership, replace deployed vaults, or change Arc/Argos
credentials. No live launch or blockchain transaction was performed.

## Pass 1

Reviewed the current official contract, launching, creator-control, vesting and
fee-claim documentation against the implementation. Added the USDG bridge executor
and its adversarial tests, staged route identities and live quote abstractions.
Tightened launch snapshot consistency and receipt attribution.

## Pass 2

Forked current chain state and exercised all 12 bridge fee conversions. Added
atomic mixed V3/V4 funding for the four assets that cannot use the existing V3
multihop funding path. Fork testing exposed the newer Universal Router V3 ABI;
fixed its extra per-hop-price argument and retained explicit output protection.
Reviewed and tightened activation isolation, preserved pair-choice continuations,
and fixed the old-hook fallback in token valuation.

## Remaining work before advertising the additional bridge pairs

1. Deploy and install the additional executor and its 12 routes. The existing V3
   adapter supports another code-pinned executor; old contracts stay in place.
2. Verify the installed runtime, constructor wiring, route state and live quotes.
   Set the executor address only in the Pons Vercel and Convex projects.
3. Apply the checked code to those projects, preserving existing credentials.
4. Publish bridge-supported assets only after installation verification. Keep
   bridge descriptors distinct from direct ETH route descriptors.

The ordinary native/direct-pair launch path does not depend on installing this
additional executor.

## Native portal features deliberately not exposed yet

- User-selected native creator tax; current launches explicitly use zero.
- Native Pons buyback/vesting, vest release and payout accounting. This is not
  Pons Bot self-token buyback-and-burn. Existing primary vaults must not be opted
  into vesting without a compatible new claim/release/accounting implementation.
- User-selected alternative hooks and launch presets. Default settings are read
  and validated live rather than treated as permanent cached economics.
- The separate gasless Pons Launch API. Current execution uses the official
  factory directly; the API is not required for the instant-pool launch path.

## Verification limits

Read-only checks confirm configuration, not a live end-to-end user launch. Fork
tests execute disposable local state; no test proves a future RPC response,
wallet balance or protocol change cannot fail. User funds must never be moved
under weaker terms just to turn a failed check into a success message.

## Results of this review

- Full application suite: 4,015 passed, 15 skipped. A further five functional
  wallet-valuation tests passed after the main run.
- Local Solidity suite: 138 passed; the 16 opt-in fork cases skipped normally.
- Dedicated current-chain fork run: all 16 passed (12 fee conversions and four
  mixed funding paths), with no live transactions.
- Typecheck and production build passed. Existing non-blocking lint/compiler
  warnings remain; no new build error was accepted.
- Live read-only snapshots validated ETH, USDG, TAO, MNST and DKNG against the
  new factory. This verifies Pons approval/economics, not bridge installation.
- Hosted V3 creator-layer readiness returned HTTP 200 / ready=true; both legacy
  and V3 processing controls were enabled when checked.
- No deployment, live launch, reassignment, or change to other projects occurred.
