# Automated Pons API enrollment in Microsoft Edge

This is a local Pons-only provisioning tool. The automated pipeline creates missing
reserves, operates Pons's normal website forms, signs exact reviewed messages,
captures keys encrypted, validates them, and imports verified reserves into the
existing production pool. It does not migrate existing users, deploy code, edit
secrets, or submit blockchain transactions. Arc/Argos projects are out of scope.

## Automated pipeline (Edge helper 0.3.0)

Normal enrollment has no per-wallet operator signing or approval clicks. **Only
an actual Cloudflare challenge needs a human.** The helper never clicks inside
the challenge frame, obtains solver tokens, or bypasses verification. When the
challenge is completed normally, the same wallet resumes automatically, including
when the success widget remains visible.

After the one-time Edge extension setup below, start the dashboard and pipeline:

```powershell
npm run pons-api:enroll -- --edge-launcher --pipeline-target 200
```

The number is the **total saved inventory target**, not 200 additional wallets.
Existing saved identities are reused; only missing wallets are planned. Starting
without `--pipeline-target` opens the dashboard without creating or enrolling
anything. Its **Start automated pipeline** button provides the same operation.
After editing/reloading the extension or restarting the operator, reconnect the
extension to that operator session once. Do not run a second operator over the
same inventory. An older running operator keeps its old implementation until it
is stopped and restarted; loading new files is not evidence a batch is running.

The pipeline automatically:

1. Journals account names before creating wallets with the Pons CDP witness.
2. Prepares the normal wallet-bound profile and selects the enrollment provider.
3. Signs only the recognized, fresh, origin/chain/wallet/terms-bound messages.
4. Operates normal Verify, Unlock and Create key forms. Key submission is journaled
   immediately before the website's actual POST, not while its handler waits for
   Cloudflare. No hidden key-creation endpoint client is added.
5. Captures the normal key response into Windows DPAPI storage. A local save
   failure retries capture from page memory without requesting another key.
6. Locks the normal key-management form, validates `/v1/account/limits`, obtains
   the production signer's matching-key proof, and imports address-bound
   AES-GCM ciphertext into the pinned Pons Convex deployment.
7. Advances to the next reserve. The existing production wallet-provisioning
   mutation assigns a ready reserve atomically only for an eligible new launch;
   this operator never chooses or changes an X user's wallet.

Temporary failures retry the same wallet up to five times, starting at five
minutes with exponential backoff. `Retry-After` is honored across the whole
pipeline and saved encrypted across restarts; another wallet is not tried during
the cooldown. A definitive refused creation can be retried after its cooldown.
An uncertain creation cannot be replayed: recover the existing key through the
normal Show key control if available, otherwise stop safely. Identity mismatches,
changed authorization, access restrictions, and exhausted retries are failures,
not instructions to perform manual enrollment or bypass controls.

DPAPI is local staging protection. Once imported, the deployed signer uses the
production encrypted reserve, not this PC's DPAPI file. Local progress and browser
storage contain no raw key. Inventory writes are serialized and atomic.

The individual-wallet and older batch controls documented below remain available
for diagnostics; they are not the automated pipeline's normal path.

## Intended division of work

After one-time Edge setup, the pipeline operates the normal dashboard and Pons
forms. **The user's per-wallet enrollment step exists only if Cloudflare presents
a human challenge.**
The extension does not solve Turnstile, forge verification tokens, silently accept
legal terms, revoke keys, or bypass enrollment restrictions. If Pons introduces another
consent requirement, unavailable keys, or an unknown message, stop and report it.
Normal browser verification still applies to every key enrollment.
The normal website's read-only `GET /api/launch-keys` may return HTTP 401
before its separate key-management grant is unlocked. The helper leaves that
response unchanged and continues the normal Verify/Unlock flow; it does not
treat the probe as a failed enrollment. Unauthorized writes or signatures,
other authorization failures, screening, HTTP 403 and rate limits retain their
existing fail-closed or same-wallet cooldown behavior.
The user clarified that reserves are one per distinct future X user, not a rotating
quota pool. That authorizes this local provisioning task; it is not a statement
that Pons has endorsed the integration or waived any service restrictions.

## One-time setup

1. From the Pons Bot repository run `npm run pons-api:enroll:check`.
   This validates local project identity and a synthetic Windows DPAPI round-trip.
   It does not contact CDP or Pons.
2. Run `npm run pons-api:enroll`. Open the private loopback URL printed in the
   terminal in **Microsoft Edge**. Do not paste that URL into chat, a report, or logs.
3. In `edge://extensions`, enable Developer mode and use **Load unpacked** for:
   `C:\Users\potato\Documents\Ponsbot\Ponsbot\tools\pons-api-enrollment-edge`.
   The extension requires explicit installation approval. No Chrome profile is used.
4. On the operator page copy the extension connection code. Paste it into the
   extension popup once. It is stored in Edge's temporary session storage, never
   in Pons's page or in synced extension settings.
5. Open `https://ponsfamily.com/profile/api-keys` directly in Edge (reload if the
   extension was loaded after the page opened). Select **Pons Bot Enrollment** as
   the browser wallet, not MetaMask or a pre-existing wallet.

The operator's fragment token is distinct from the extension token. Both expire
when the local process stops. Reloading the operator page without its original
private URL requires reopening that URL from the terminal. Do not port-forward
the operator or expose it on the LAN.

For assisted operation, `npm run pons-api:enroll -- --edge-launcher` creates a
temporary `open-operator.html` in the same gitignored private folder instead of
printing the operator URL. Open that local file in Edge to reach the dashboard
without putting its token into chat or browser-automation arguments. This file
contains a short-lived local control token, not CDP credentials or Pons API keys;
keep it private. It is removed on a normal shutdown and becomes unusable whenever
the operator stops. The dashboard copies the separate extension token directly to
the clipboard rather than rendering it on screen.

## Per-wallet operation (Codex handles these controls)

1. Create **one** reserve wallet first. Creation requires an explicit local operator
   action and a read-only CDP witness check before any CDP write. Intended random
   account names are encrypted to disk before creating accounts. A resumed plan
   uses the same names and cannot accidentally create a second set.
2. Select **Enroll this wallet**. Check the displayed address matches Pons's
   selected wallet. For the next wallet, reload Pons and sign in as that wallet;
   do not carry another wallet's session forward.
3. In individual-wallet mode, use Pons's regular sign-in and **Unlock** controls. The extension relays only
   an exact, fresh, origin/chain/wallet-bound `wallet-session` message, or the exact
   API-key challenge observed from Pons's normal challenge response. Because the
   grant template is not published, Codex reviews and approves its exact text in
   the operator page before signing. This is an operator task, not another step
   for the user. Review times out after 45 seconds rather than signing blindly.
   CDP returns
   personal-message signatures; they are independently recovered and checked.
   All transaction methods, raw `eth_sign`, typed data, and network changes away
   from Robinhood are rejected. No funds or gas are needed for these messages.
   The user explicitly authorized Pons's current Terms and Privacy acceptance for
   reserve enrollment on 2026-12-26. Record that instruction using the local
   **Record user authorization** control. Only the exact published
   `2026-07-16-v1` `legal-accept` message is supported; it is bound to origin,
   chain, wallet, nonce, and expiry. The authorization is encrypted with the
   inventory and covers subsequent reserve wallets using the same terms version.
   New versions require a new review and authorization. Do not accept materially
   changed terms using this standing instruction.
4. If a human Cloudflare challenge appears, let the user complete it. The automated pipeline uses the normal
   **Create key** control when verification is ready. No hidden key-creation calls
   are made by the extension. Persistent-key creation must receive the applicable
   action-time approval; explain the wallet and scope at the verification handoff.
5. The normal response is captured into encrypted storage. The operator must show
   `key_captured` and a fingerprint, never the raw key. Capture requires the Pons
   session wallet to match and both authorization signatures to have occurred in
   this enrollment run. Signing stops after capture.
6. If capture fails, **do not create or revoke another key**. Leave the Pons page
   open, inspect the local progress, and use Pons's normal **Show key** recovery if
   available. Its response can also be captured, after a matching authorization.

## Storage, isolation, and recovery

- `.deployment-private/pons-api-enrollment/inventory.dpapi` contains the reserve
  inventory and keys, protected by **Windows DPAPI CurrentUser**. This folder is
  already gitignored. No plaintext fallback, private-key export, environment edit,
  or secret-printing command exists. DPAPI protects data at rest, not a compromised
  logged-in Windows account. Preserve the encrypted file and the Windows profile.
- A local inventory lock prevents concurrent operators. After a crash, verify the
  old process is stopped before manually removing only `operator.lock` in that
  folder. A `.tmp` file, if present, is also encrypted.
- Only this repository's `.env.local` is read. Inherited Arc/Argos/CDP variables are
  ignored; no process/global credentials are changed. The Pons Convex identity,
  workspace, and an existing Pons admin wallet's CDP name/address are checked.
- If CDP creation times out, resume the saved plan. If the service shuts down,
  reconnect the extension and redo the normal sign-in/unlock. Secrets and sessions
  are not written to browser localStorage, terminal diagnostics, or progress logs.
- `key_captured` means a key was received from the website and encrypted. It does
  **not** mean `/account/limits`, a launch preview, or a live launch was tested.

## Not activated by this enrollment tool

- No user assignment or recycling, key rotation to evade limits, shared quota pool,
  live Launch API submissions, or replacement of existing users' wallets.
- The individual-wallet mode alone does not import reserves. The automated
  pipeline imports verified reserves through the existing production interface;
  see [pons-api-launch-integration.md](pons-api-launch-integration.md).
- No automatic transfer of creator rights or changes to old fee contracts.

## Live compatibility evidence and remaining checks

The public frontend inspected on 2026-12-26 uses `/api/profile/nonce`, `/api/session`,
`/api/launch-keys/challenge`, `/api/launch-keys/grant`, and `/api/launch-keys`.
These are **website implementation details, not a supported enrollment API**.
One real reserve enrollment completed on 2026-12-26: wallet selection, legal
acceptance, wallet-derived public username setup, wallet-session signing, exact
key-management challenge review/signing, key creation, encrypted capture, and
browser locking. No manual Cloudflare challenge appeared in that attempt. This
does not establish that future enrollments will omit verification, or that batch
enrollment is approved by Pons.

The key-management challenge accepted terms dated `2026-10-07`; the user separately
approved that version at action time. It differs from the `2026-07-16-v1` label in
the website legal-accept flow. Do not infer authorization for changed terms.

The page's non-secret example is saved in
[pons-launch-api-page-example.md](pons-launch-api-page-example.md). No live launch
was tested. Unknown or changed formats fail closed; do not broaden this into a
general signer to get past a mismatch.

After the user resolved a local web-protection block, the first reserve's
authenticated `GET /v1/account/limits` returned HTTP 200 and its response wallet
matched the enrolled address. This verifies account-read access only; launch
execution and production integration remain untested.

## Distinct-user reserve batch

The user authorized a 200-wallet target, including the pilot, and confirmed one
wallet per distinct X user. All 200 CDP reserve addresses have been created and
encrypted. The first three keys were captured and verified against
`/v1/account/limits` before automatic enrollment began. Use live status for the
current count; a reserve is not launch-ready merely because its wallet exists.

The bounded local preparation worker signs only the reviewed legal/profile
messages, uses isolated memory-only website sessions, and journals profile progress.
It stops on screening, unknown authorization formats, HTTP 403/429/451, or ambiguous
key outcomes. Only a delayed acceptance read is retried, for the same wallet.
No production user mapping, key recycling, or live launch submission is included.

Pons's page runs managed Cloudflare verification even if no checkbox is shown.
Direct key creation returned HTTP 403 while ordinary Edge creation succeeded.
The adapter therefore does **not** submit new-key requests without normal browser
verification; key creation remains on the Pons page. No verification tokens are
forged, copied between wallets, or reused. Public profile preparation is not key
enrollment. Stored keys remain DPAPI-encrypted and no raw keys belong in reports.

## User-authorized Edge batch helper (0.2.1)

The user explicitly approved extending the installed helper to operate the normal
Pons enrollment forms for all 200 reserves. It still has only the original storage
permission and loopback host access. It does not touch other projects or wallets.

- Starting a batch requires the private local operator token and explicit target,
  distinct-user confirmation, and both reviewed terms versions. No batch resumes
  automatically merely because authorization is present on disk.
- Only the exact wallet-, origin-, chain-, nonce-, time-, and version-bound observed
  key-management challenge can be automatically approved. Changed text stops signing.
- The helper checks the current wallet's profile link and operates only the exact
  Verify, Unlock, Create key, and Lock now controls in the Pons key-management cards.
  Version 0.2.1 also handles the exact previously authorized Terms/Privacy dialog
  with the known Pons document links; changed message versions still fail in the
  backend signer. It waits briefly after unlocking before invoking verification.
  It does not launch tokens, solve verification puzzles, or create hidden HTTP
  key requests. Pons's own Create key handler runs its Cloudflare verification.
- Each browser create attempt is journaled before clicking. An uncertain attempt
  is not blindly repeated. Remote key responses must match the selected signed
  session before encrypted capture, and a different stored key cannot be overwritten.
- The normal browser Lock now response advances the batch. The local operator
  verifies the captured key using the read-only `/v1/account/limits` endpoint and
  checks its returned wallet before counting it as ready or selecting another.
- HTTP 403/429/451, a visible error/dialog, changed authorization text, wallet
  mismatch, or a three-minute stalled page pauses the batch on the same reserve.
  Only a delayed legal acceptance read has a bounded same-wallet retry.
- If Pons rejects the generated public profile username with its specific HTTP
  422 username-validation error, one alternate neutral wallet-derived candidate
  is journaled and tried for the **same wallet**. No screening, access, verification,
  or quota refusal is handled this way. A second username refusal stops the batch.
- Progress contains counts and public addresses, never raw credentials. A stopped
  process can be resumed from the encrypted inventory without creating more wallets.

The automated browser sequence was observed to enroll and verify additional
reserves successfully. Use live batch status for the current count; wallet
creation and profile preparation are not synonymous with verified key enrollment.

The local read-only status command is
`node --use-system-ca .deployment-private/control-pons-enrollment-batch.mjs status`.
Do not dump the private launcher or inventory to inspect progress. Keep the Pons
API-key tab, its Edge helper, and the local operator running during this batch.
