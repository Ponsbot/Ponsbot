# Pons API wallets and X launches

Enrollment alone does not activate allocation. Deployment plus an explicit
verified-reserve import enables new-wallet allocation; this document is not
evidence of a successful live launch. No existing wallet is
migrated, replaced, or funded. Other projects and their credentials are out of scope.

## Assignment and signing

Verified reserves are imported through `scripts/import-pons-api-reserves.mjs`.
The local automated Edge enrollment pipeline can also validate and import each
reserve as it finishes; see [pons-api-enrollment.md](pons-api-enrollment.md).
Without `--import` it only reports candidate counts. The importing process pins
the Pons workspace and Convex deployment, uses only its `.env.local`, verifies the
CDP admin witness and each reserve account, rechecks `/v1/account/limits`, and
requires the deployed Pons signer to decrypt and independently verify each key.
Only encrypted keys are sent to Convex; the local DPAPI inventory is unchanged.

The first imported reserve enables allocation when a user without a wallet
first requests a launch. Other wallet-creation events (wallet/balance requests,
trades, recipient creation, liquidity, Telegram linking and website sign-in)
create a regular Pons Bot wallet and do not consume a reserve. A later launch
never replaces that regular wallet; the existing funded launch and insufficient-
funds upgrade guidance remain in place.
Until import, deployment alone preserves the previous provisioning behavior. Once
the pool exists, launch-first exhaustion returns an availability message, never
silently creates a different unfunded wallet. All entry points reach `ensureWallet`;
only actual launch execution passes `forLaunch: true`. The initial provisioning
mode is persisted before the signer call, so failures, lease expiry and competing
request types cannot switch a regular wallet to a reserve or vice versa.

The serializable provisioning mutation claims a reserve for one X user. A retry
keeps that assignment forever; reserves are not recycled or rotated for quotas.
Existing wallet records and orphaned historical user pointers are resolved before
assignment. Every CDP signing, balance and controller path resolves the same
server-authenticated owner binding. Bot Yard agent identities keep their separate
legacy HMAC namespace.

### Other wallet functions

The reserve is an ordinary CDP-controlled EVM wallet, not a launch-only account.
Transfers, burns, swap approvals, Permit2 authorizations, liquidity envelopes,
fee-rights changes and claims all use the assigned CDP account through the same
owner binding. Balance displays, linked Telegram access, voting and cross-chain
funding use the canonical wallet address, not a newly derived legacy address.
A failed binding lookup or a CDP address mismatch must fail closed, never create
a replacement. Other on-chain functions still require the wallet's own gas.

Generic creator-fee requests check both factory escrows. New-factory paired
assets are discovered from launch metadata and checked on-chain. Each distinct
escrow/asset is counted once and must meet the manual-claim minimum independently.
The chosen targets and cursor are persisted before execution; confirmed child
claims are reused on continuation, and pending children must reconcile before
advancing. Older in-flight claim plans retain their original execution path.
Holder-distributor/fee-rights reads resolve the token's actual factory and use its
corresponding distributor factory. Old-token rights and vaults are not migrated.

Key encryption uses AES-256-GCM with wallet-address associated data and a
domain-separated key derived from the existing signer idempotency secret. Never
rotate that secret without migrating both existing deterministic wallet identities
and encrypted API records. Raw keys never appear in public responses or logs.

## Launch execution

Only verified X accounts may launch, through either the sponsored or funded path.
Unverified launch requests receive the verified-account notice before wallet
allocation, gas simulation, fee configuration, pairing or artwork preparation.
Guided launch starts and continuations enforce the same rule. The API worker
rechecks before submitting an unsent job; already submitted launches continue to
be reconciled and confirmed rather than being abandoned or resubmitted.

An eligible reserve-backed wallet uses the Pons Launch API for ordinary launches,
supported pairing assets, creator tax (0–10%), native Pons buyback, and social links.
Direct modifiers include `creator tax 2.5%` and `enable native buyback`; those
security-sensitive settings are grounded in the actual request, not invented AI
output. The existing supported website/X/Telegram social fields are forwarded.
Descriptions remain Pons Bot display metadata: the API has no description field.

The API requires artwork, a name of at most 32 letters/digits/single spaces, and a
ticker of at most 10 letters/digits, subject also to onchain byte limits. Attached
X images are fetched only from HTTPS `pbs.twimg.com`, without redirects, with a
5-MB streaming bound and PNG/JPEG/WebP signature validation. Pons performs its
own dimension checks, moderation, re-encoding and pinning.

The immutable serialized body/image is stored privately in Convex storage. Its
SHA-256 is checked before submission. A fixed owner/request-scoped idempotency key
protects a lost response. Once a remote ID is known, only that ID is polled.
The idempotency header is a domain-separated SHA-256 hex digest (64 ASCII
characters, Pons's maximum); no prefix is appended outside the digest. Retries
reuse it unchanged. Owner/request identities are distinct and payload changes
cannot generate a replacement launch under a different attempt key.
Terminal failures and expiry are never automatically POSTed again: Pons can create
a new launch when a failed/expired idempotency key is reused.

Jobs have leases, indexed recovery, bounded/backed-off polling and an uncertain
outcome stop after 240 checks. Unknown outcomes are never treated as success or
as permission for a replacement launch. Confirmed results must match a successful
V3 factory receipt and event, token name/symbol, creator recipient, pairing asset,
native fee settings, NFT ID and derived v4 pool ID. API deployments are recorded
without starting a vault enrollment. Existing tokens retain their old mechanisms.

X uses the existing owner-bound guided/resume parsing and publication queue.
Confirmed API launches use the normal successful-launch text and group A rules;
the background job survives an individual X processing attempt. Terminal polling
and the existing Telegram result-delivery worker observe the same wallet request.

## Important capability boundary

Pons's API explicitly has **no atomic dev buy**, nor an alternate initial fee
recipient/holder distributor or Pons Bot self-burn layer field. Requests containing
these options continue through the existing wallet-funded contract workflow,
including its existing validations and fee configuration. They are not silently
omitted or converted to a taxed later market purchase. This includes explicit
`selfBurnBps: 0` requests. The sole automatic funded fallback is a definitive
`budget_exhausted` refusal that proves the API launch was not sent: either the
first POST returned a clean budget refusal, or the identified remote job ended
failed for budget exhaustion with no token or transaction. Other API errors,
lost/uncertain responses, timeouts and daily wallet quotas never trigger it.

For this fallback, a fresh positive native-ETH balance is required before the
original request is pinned to the funded V3 path. The existing simulation then
checks the actual launch fee and gas before signing. Zero/unavailable balances
retain the budget-unavailable response; insufficient funded balances get the
normal funding/resume instructions with budget context. No creator fees are
claimed, assets sold, or external sponsorship grants sent. The fallback retains
the original metadata, pairing, native buyback settings and direct creator-fee
recipient; it must not enroll an automated vault or add its 5% allocation.
The original request ID, persisted prediction, execution lease and transaction
reconciliation are reused. A durable worker handles delayed budget failures and
publishes only the final ordinary confirmation or failure, never an intermediate
budget error followed by a second launch. Already finalized old requests are not
revived.

Legacy insufficient-ETH launch responses retain their simulated estimate, wallet
link and working resume continuation, followed by exactly:

> Only new Pons Bot wallets receive free launches. Send me a DM if you'd like to update your X account with a new wallet.

New-wallet funded-only options get a separate explanation of why that particular
request needs funds. Free API launch failures cover invalid name/ticker, artwork,
unsupported pair, quota/budget exhaustion, service pause, rate limiting,
duplicate/idempotency conflict, gas expiry, and reverted/refused launches. No raw
upstream text or API credential is copied into replies.

## Activation order / remaining operational work

1. Deploy the new Convex schema/functions to **Pons**, then the corresponding Pons
   signer/Vercel code. Do not point either component at Arc/Argos credentials.
2. Run the import script in dry-run mode, then explicitly with `--import` to
   activate new-wallet assignment. It can import the currently verified subset;
   rerunning later adds newly verified reserves idempotently.
3. Complete remaining browser enrollments using Pons's normal verification.
   Sign-in, human verification and access refusals are not network retries.
4. Perform an authorized end-to-end live launch separately. Unit tests and account
   reads do not prove successful production launch execution.

Official references checked during implementation:
- https://docs.ponsfamily.com/launch-api/overview
- https://docs.ponsfamily.com/launch-api/launching
- https://docs.ponsfamily.com/launch-api/reference
