import http from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { recoverMessageAddress } from "viem";
import { CHAIN_ID, PORT, TERMS_VERSION, CDP_ACCOUNT_NAME, reserveAccountName, captureKey, equalToken, observeGrant, personalMessage, publicInventory, signatureKind, validateCount } from "./core.mjs";
import { enrollReserve, KEY_TERMS_VERSION, validateKeyChallenge } from "./enroll.mjs";
import { alternateReserveUsername } from "./profile.mjs";
import { enrollmentRecovery } from "./recovery.mjs";

const UI = new URL("./ui/", import.meta.url);
const forbidden = new Set(["eth_sendTransaction", "eth_sendRawTransaction", "eth_sign", "eth_signTypedData", "eth_signTypedData_v4", "wallet_sendCalls", "wallet_addEthereumChain"]);

export async function startEnrollmentServer({ store, cdp, port = PORT, operatorToken = randomBytes(32).toString("hex"), bridgeToken = randomBytes(32).toString("hex"), apiFetcher = fetch, batchPrepare = enrollReserve, batchDelayMs = 5000, publishReserve, retryBaseMs = 300_000 }) {
  const state = await store.read();
  let busy = false, active = false, stopped = false;
  const grants = new Map(), signed = new Map(), verifiedSessions = new Map(), signatureCache = new Map(), audit = [];
  let batch = { running: false, phase: "idle", reason: null }, batchIds = new Set(), advanceTimer = null;
  let pipeline = false, publish = false, retryAttempt = 0;
  const origin = `http://127.0.0.1:${port}`;
  const selected = () => state.wallets.find(wallet => wallet.id === state.selectedId);
  const event = (kind, text) => { audit.push({ at: new Date().toISOString(), kind, text }); if (audit.length > 60) audit.shift(); };
  const grantDigest = grant => createHash("sha256").update(grant.message).digest("hex");
  const safeState = () => {
    const grant = grants.get(state.selectedId);
    return { ...publicInventory(state), active, busy, audit, autoBatch: batchStatus(), authorizedTermsVersion: state.termsAuthorization?.version ?? null, pendingGrant: grant && !grant.approved && grant.expiresAt > Date.now()
      ? { address: grant.address, message: grant.message, digest: grantDigest(grant), expiresAt: grant.expiresAt } : null };
  };
  const batchStatus = () => ({ ...batch, target: batchIds.size, selectedId: state.selectedId,
    verified: state.wallets.filter(wallet => batchIds.has(wallet.id) && wallet.apiVerifiedAt).length,
    captured: state.wallets.filter(wallet => batchIds.has(wallet.id) && wallet.status === "key_captured").length,
    imported: state.wallets.filter(wallet => batchIds.has(wallet.id) && wallet.productionImportedAt).length, pipeline, publish });
  function clearSigning() {
    for (const grant of grants.values()) grant.waiting?.reject();
    grants.clear(); signed.clear(); verifiedSessions.clear(); signatureCache.clear();
  }
  function pauseBatch(reason) {
    batch = { running: false, phase: "paused", reason };
    if (advanceTimer) clearTimeout(advanceTimer); advanceTimer = null;
    event("batch_paused", reason);
  }
  async function recoverBatch(error) {
    if (!pipeline) { pauseBatch("The batch preparation or verification step did not finish. Resume the same reserve after review."); return; }
    const recovery = enrollmentRecovery(error, retryAttempt, Date.now(), retryBaseMs);
    if (recovery.kind === "cloudflare") {
      active = selected()?.status === "wallet_ready";
      batch = { running: true, phase: "cloudflare", reason: "Complete the Cloudflare challenge in the Pons tab. Enrollment resumes automatically afterward." };
      event("cloudflare", batch.reason); return;
    }
    if (recovery.kind === "retry") {
      retryAttempt++; active = false; clearSigning();
      batch = { running: true, phase: "cooldown", retryAt: recovery.retryAt, reason: `Automatic same-wallet retry ${retryAttempt}/5. No other wallet will be tried during this cooldown.` };
      state.pipelineCooldown = { retryAt: recovery.retryAt, attempt: retryAttempt, walletId: state.selectedId };
      try { await store.write(state); }
      catch { active = false; pauseBatch("Encrypted retry journal could not be saved. No further enrollment was attempted."); return; }
      event("retry", batch.reason); scheduleAdvance(Math.min(recovery.retryAt - Date.now(), 2_147_000_000), true); return;
    }
    active = false; clearSigning();
    batch = { running: false, phase: "failed", reason: recovery.reason };
    event("batch_failed", recovery.reason);
  }
  async function verifyReserve(record) {
    let response;
    try { response = await apiFetcher("https://launchapi.ponsfamily.com/v1/account/limits", {
      headers: { authorization: `Bearer ${record.apiKey}`, accept: "application/json", "user-agent": "PonsBot-ReserveEnrollment/1.0" },
      redirect: "error", signal: AbortSignal.timeout(20_000),
    }); } catch { throw Object.assign(Error("Account verification unavailable."), { retryable: true }); }
    const value = await response.json().catch(() => null);
    if (!response.ok || value?.wallet?.toLowerCase() !== record.address.toLowerCase()) throw Object.assign(new Error(`Account verification paused (HTTP ${response.status}).`), { status: response.status, retryAfter: response.headers.get("retry-after") });
    record.apiVerifiedAt = new Date().toISOString(); await store.write(state);
    event("api_verified", `API key verified for ${record.address}. No launch was submitted.`);
  }
  function scheduleAdvance(delay = batchDelayMs, preservePhase = false) {
    if (!batch.running || advanceTimer) return;
    if (!preservePhase) batch.phase = "preparing";
    advanceTimer = setTimeout(async () => {
      advanceTimer = null;
      if (!batch.running || stopped) return;
      if (batch.retryAt && batch.retryAt > Date.now()) { scheduleAdvance(Math.min(batch.retryAt - Date.now(), 2_147_000_000), true); return; }
      delete batch.retryAt;
      if (busy) { scheduleAdvance(); return; }
      try {
        await exclusive(async () => {
          if (pipeline && state.wallets.some(wallet => batchIds.has(wallet.id) && wallet.status === "planned")) await provision();
          for (const wallet of state.wallets.filter(wallet => batchIds.has(wallet.id) && wallet.status === "key_captured" && (!wallet.apiVerifiedAt || publish && !wallet.productionImportedAt))) {
            if (!batch.running || stopped) return;
            state.selectedId = wallet.id;
            batch.phase = "verifying";
            if (!wallet.apiVerifiedAt) await verifyReserve(wallet);
            if (!batch.running || stopped) return;
            if (publish && !wallet.productionImportedAt) {
              batch.phase = "importing"; await publishReserve(wallet);
              wallet.productionImportedAt = new Date().toISOString(); await store.write(state);
              event("reserve_imported", `Verified reserve ${wallet.address} is in the Pons production pool. User assignment remains atomic and launch-triggered.`);
            }
            retryAttempt = 0; delete state.pipelineCooldown; await store.write(state);
          }
          if (!batch.running || stopped) return;
          const wallet = state.wallets.find(wallet => batchIds.has(wallet.id) && wallet.status === "wallet_ready");
          if (!wallet) { batch = { running: false, phase: "complete", reason: null }; active = false; clearSigning(); event("batch_complete", "All authorized reserve keys are enrolled and verified."); return; }
          state.selectedId = wallet.id; await store.write(state);
          batch.phase = "preparing";
          if (!wallet.profilePreparedAt) {
            const client = await cdp();
            let prepared = false;
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                await batchPrepare({ record: wallet, cdp: client, prepareOnly: true, authorization: state.batchAuthorization,
                  save: async updated => { Object.assign(wallet, updated); await store.write(state); } });
                prepared = true; break;
              } catch (error) {
                if (error.code === "PONS_RESERVE_USERNAME_REJECTED" && !wallet.profileUsernameCandidate && attempt < 2) {
                  wallet.profileUsernameCandidate = alternateReserveUsername(wallet.address); await store.write(state);
                  event("profile_username", `Trying the alternate neutral wallet-derived username for ${wallet.address}. Wallet identity unchanged.`);
                  continue;
                }
                if (error.message !== "Legal acceptance was not confirmed." || attempt === 2) throw error;
                await new Promise(resolve => setTimeout(resolve, 20_000));
                if (!batch.running || stopped) return;
              }
            }
            if (!prepared) return;
          }
          if (!batch.running || stopped) return;
          clearSigning(); state.selectedId = wallet.id; await store.write(state); active = true;
          batch.phase = "browser"; batch.reason = null;
          event("selected", `Browser batch selected ${wallet.address}. One reserve per distinct future X user.`);
        });
      } catch (error) {
        if (pipeline) { await recoverBatch(error); return; }
        active = false;
        const message = typeof error.message === "string" && /^(Pons enrollment paused|Account verification paused|Legal acceptance was not confirmed|The wallet-derived Pons username|Wallet screening|Unrecognized legal|Pons profile check failed|Pons rejected this generated reserve username)/.test(error.message)
          ? error.message.slice(0, 260) : "The batch preparation or verification step did not finish. Resume the same reserve after review.";
        pauseBatch(message);
      }
    }, Math.max(0, delay));
  }
  function fail(message, code = 400) { throw Object.assign(new Error(message), { safe: true, status: code }); }
  async function exclusive(fn) {
    if (busy) fail("Another enrollment step is in progress.", 409);
    busy = true;
    try { return await fn(); } finally { busy = false; }
  }
  async function bridge({ method, params = [] }) {
    if (forbidden.has(method)) fail("Transactions, typed-data signatures, and raw signing are disabled.");
    const record = selected();
    if (method === "selection") return { address: active ? record?.address ?? null : null, active, captured: record?.status === "key_captured", recoverKey: Boolean(record?.browserKeyCreationRequestedAt && record.status === "wallet_ready"), autoBatch: batchStatus() };
    if (method === "batchPause") { if (batch.running) { if (pipeline) await recoverBatch({}); else pauseBatch("The Edge helper paused this reserve for verification or review."); } return batchStatus(); }
    if (method === "batchChallenge") return exclusive(async () => {
      if (!pipeline || !batch.running || !record || params[0]?.toLowerCase() !== record.address?.toLowerCase()) fail("Challenge wallet mismatch.");
      if (params[1] === true && ["browser", "cloudflare"].includes(batch.phase)) {
        if (params[2] === 403 && record.browserKeyCreationRequestedAt) {
          record.browserKeyCreationRejectedAt = new Date().toISOString(); delete record.browserKeyCreationRequestedAt; await store.write(state);
        }
        await recoverBatch({ cloudflare: true });
      }
      else if (params[1] === false && batch.phase === "cloudflare") {
        batch = { running: true, phase: "browser", reason: null }; active = record.status === "wallet_ready";
        event("cloudflare_cleared", "Cloudflare challenge cleared. Continuing this same wallet automatically.");
      }
      return batchStatus();
    });
    if (method === "batchFault") return exclusive(async () => {
      if (!pipeline || !batch.running || !record || params[0]?.toLowerCase() !== record.address?.toLowerCase()) fail("Failure wallet mismatch.");
      if (batch.phase === "cooldown") return batchStatus();
      const fault = params[1];
      if (!fault || !["network", "http", "stalled", "unsafe"].includes(fault.kind)) fail("Invalid enrollment failure.");
      if (fault.kind === "unsafe") { await recoverBatch({}); return batchStatus(); }
      if (fault.kind === "http" && fault.status === 429 && record.browserKeyCreationRequestedAt) {
        record.browserKeyCreationRejectedAt = new Date().toISOString(); delete record.browserKeyCreationRequestedAt; await store.write(state);
      }
      if (record.browserKeyCreationRequestedAt && record.status === "wallet_ready") {
        // Never replay an uncertain create. The page may recover its existing
        // key with the normal Show key control, but cannot create another.
        record.browserRecoveryCount = (record.browserRecoveryCount ?? 0) + 1; await store.write(state);
        if (record.browserRecoveryCount > 2) { await recoverBatch({}); return batchStatus(); }
        active = true; batch = { running: true, phase: "browser", reason: "Recovering the same key; creation will not be repeated." };
        event("key_recovery", batch.reason);
      } else await recoverBatch({ status: Number(fault.status), retryAfter: typeof fault.retryAfter === "string" ? fault.retryAfter.slice(0, 128) : undefined,
        retryable: ["network", "stalled"].includes(fault.kind) });
      return batchStatus();
    });
    if (method === "batchLocked") {
      if (!batch.running || record?.status !== "key_captured" || params[0]?.toLowerCase() !== record.address.toLowerCase()) fail("Only the captured current reserve may advance.");
      active = false; scheduleAdvance(); return batchStatus();
    }
    if (!active || !record?.address || record.status !== "wallet_ready") fail("Select and start an unassigned reserve wallet in the operator page.");
    if (["eth_accounts", "eth_requestAccounts"].includes(method)) return [record.address];
    if (method === "eth_chainId") return `0x${CHAIN_ID.toString(16)}`;
    if (method === "net_version") return String(CHAIN_ID);
    if (method === "wallet_switchEthereumChain" && params?.[0]?.chainId?.toLowerCase() === "0x1237") return null;
    if (method === "wallet_getCapabilities") return {};
    if (method === "wallet_getPermissions") return [{ parentCapability: "eth_accounts" }];
    if (method === "wallet_requestPermissions" && Object.keys(params?.[0] ?? {}).every(key => key === "eth_accounts")) return [{ parentCapability: "eth_accounts" }];
    if (method === "observeSession") {
      if (params[0]?.toLowerCase() !== record.address.toLowerCase()) { verifiedSessions.delete(record.id); fail("Pons is signed into a different wallet. Sign out there and reconnect the enrollment wallet."); }
      verifiedSessions.set(record.id, record.address.toLowerCase());
      return true;
    }
    if (method === "observeGrant") {
      if (grants.get(record.id)?.waiting) fail("The previous key authorization still needs operator review.");
      const grant = observeGrant(params[0], record.address);
      if (batch.running && batchIds.has(record.id)) {
        const nonce = /^Nonce: (.+)$/m.exec(grant.message)?.[1];
        try { validateKeyChallenge({ message: grant.message, nonce }, record.address); }
        catch { if (pipeline) await recoverBatch({}); else pauseBatch("Pons changed its key authorization. No signature was made."); fail("Unrecognized batch key authorization. No signature was made."); }
        grant.approved = true;
        event("grant_reviewed", `Exact version-bound batch key authorization approved for ${record.address}.`);
      }
      grants.set(record.id, grant); return true;
    }
    if (["batchBeforeCreate", "batchCanCreate"].includes(method)) return exclusive(async () => {
      if (!batch.running || batch.phase !== "browser" || !batchIds.has(record.id) || params[0]?.toLowerCase() !== record.address.toLowerCase()
        || verifiedSessions.get(record.id) !== record.address.toLowerCase() || !signed.get(record.id)?.has("wallet-session") || !signed.get(record.id)?.has("api-key-grant")) fail("The matching authorized browser session is required.");
      if (record.browserKeyCreationRequestedAt) { if (pipeline) await recoverBatch({}); else pauseBatch("A previous browser key request has an uncertain outcome. Recover that key; do not create a replacement."); fail("The previous browser key request must be recovered first."); }
      if (method === "batchCanCreate") return { permitted: true, wallet: record.address };
      record.browserKeyCreationRequestedAt = new Date().toISOString(); await store.write(state);
      return { permitted: true, wallet: record.address };
    });
    if (method === "captureKey") return exclusive(async () => {
      if (verifiedSessions.get(record.id) !== record.address.toLowerCase() || !signed.get(record.id)?.has("api-key-grant")) fail("A matching signed Pons session and API authorization must be observed before key capture.");
      const updated = captureKey(record, params[0]);
      await store.write({ ...state, wallets: state.wallets.map(wallet => wallet.id === record.id ? updated : wallet) });
      Object.assign(record, updated); active = false;
      if (batch.running) batch.phase = "captured";
      grants.delete(record.id); signed.delete(record.id); verifiedSessions.delete(record.id);
      event("key_captured", `Key encrypted for ${record.address}. This reserve is not assigned to a user or enabled for launches.`);
      return { stored: true, fingerprint: record.keyFingerprint };
    });
    if (method !== "personal_sign") fail("This enrollment wallet supports only Pons login and API-key authorization.");
    return exclusive(async () => {
      const message = personalMessage(params, record.address);
      const grant = grants.get(record.id);
      if (grant?.message === message && !grant.approved) {
        if (!signed.get(record.id)?.has("wallet-session") || verifiedSessions.get(record.id) !== record.address.toLowerCase()) fail("Complete Pons wallet sign-in before unlocking key management.");
        // The server-generated grant template is not published. Codex reviews the
        // exact challenge locally; the user still only handles verification.
        // Never turn a keyword match into an unattended arbitrary-message signer.
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { grant.waiting = null; reject(Object.assign(new Error("API-key authorization review timed out. Retry Unlock on Pons after operator review."), { safe: true, status: 408 })); }, 45_000);
          grant.waiting = { resolve: () => { clearTimeout(timer); grant.waiting = null; resolve(); }, reject: () => { clearTimeout(timer); grant.waiting = null; reject(Object.assign(new Error("Enrollment stopped."), { safe: true, status: 409 })); } };
        });
      }
      const kind = signatureKind(message, record.address, grants.get(record.id));
      if (kind === "legal-accept" && state.termsAuthorization?.version !== TERMS_VERSION) fail("The operator must record the user's authorization for this exact Pons terms version before it can be signed.");
      if (kind === "api-key-grant" && (!signed.get(record.id)?.has("wallet-session") || verifiedSessions.get(record.id) !== record.address.toLowerCase())) fail("Complete Pons wallet sign-in before unlocking key management.");
      const hash = createHash("sha256").update(message).digest("hex");
      for (const [key, cached] of signatureCache) if (cached.until <= Date.now()) signatureCache.delete(key);
      const cacheKey = `${record.id}:${hash}`;
      const cached = signatureCache.get(cacheKey);
      if (cached?.signature) return cached.signature;
      if (!cached && signatureCache.size >= 20) fail("Enrollment signature limit reached. Stop and review the session before continuing.");
      const attempt = cached ?? { idempotencyKey: randomUUID(), until: Date.now() + 180_000 };
      signatureCache.set(cacheKey, attempt);
      let signature;
      try {
        const client = await cdp();
        const account = await client.evm.getAccount({ name: record.name });
        if (account.address.toLowerCase() !== record.address.toLowerCase()) fail("CDP reserve wallet does not match the saved address.");
        ({ signature } = await client.evm.signMessage({ address: account.address, message, idempotencyKey: attempt.idempotencyKey }));
        if ((await recoverMessageAddress({ message, signature })).toLowerCase() !== record.address.toLowerCase()) fail("The returned signature did not match the selected wallet.");
      } catch (error) { if (error.safe) throw error; fail("CDP could not sign the enrollment message. No transaction was submitted.", 502); }
      if (stopped || !active || selected()?.id !== record.id) fail("The enrollment session stopped before the signature was delivered.");
      const history = signed.get(record.id) ?? new Set(); history.add(kind); signed.set(record.id, history);
      attempt.signature = signature;
      event("signed", `${kind} signed for ${record.address}. No transaction.`);
      return signature;
    });
  }
  async function operator(route, body) {
    if (route === "/operator/state") return safeState();
    if (route === "/operator/connection") return { token: bridgeToken, port };
    if (route === "/operator/pipeline/start") return exclusive(async () => {
      if (body.confirmAuthorized !== true || body.oneWalletPerDistinctXUser !== true || body.keyTermsVersion !== KEY_TERMS_VERSION || body.legalTermsVersion !== TERMS_VERSION
        || !Number.isInteger(body.target) || body.target < 1 || body.target > 200) fail("Exact distinct-user pipeline scope and reviewed terms are required.");
      if (batch.running || state.wallets.length > body.target || state.wallets.some(wallet => wallet.xUserId || wallet.assignedTo || wallet.ownerId
        || !["planned", "wallet_ready", "key_captured"].includes(wallet.status))) fail("Pipeline inventory scope does not match.");
      if (body.publish !== false && typeof publishReserve !== "function") fail("Production reserve import is not configured.");
      // Journal every identity before creating anything. Each random group is
      // at most 20 names, within CDP's account-name limits.
      while (state.wallets.length < body.target) {
        const group = randomUUID().replaceAll("-", "").slice(0, 16), count = Math.min(20, body.target - state.wallets.length);
        for (let i = 1; i <= count; i++) state.wallets.push({ id: randomUUID(), name: reserveAccountName(group, i), status: "planned", createdAt: new Date().toISOString() });
      }
      const existing = state.wallets.filter(wallet => wallet.address).map(wallet => wallet.address.toLowerCase());
      if (new Set(existing).size !== existing.length) fail("Duplicate reserve identities.");
      pipeline = true; publish = body.publish !== false; retryAttempt = state.pipelineCooldown?.attempt ?? 0;
      batchIds = new Set(state.wallets.map(wallet => wallet.id));
      state.batchAuthorization = { keyTermsVersion: KEY_TERMS_VERSION, legalTermsVersion: TERMS_VERSION, oneWalletPerDistinctXUser: true, targetTotal: body.target, authorizedAt: new Date().toISOString() };
      state.termsAuthorization = { version: TERMS_VERSION, authorizedAt: new Date().toISOString(), scope: "Pons API reserve enrollment" };
      await store.write(state); active = false; clearSigning();
      const retryAt = state.pipelineCooldown?.retryAt;
      batch = retryAt && retryAt > Date.now() ? { running: true, phase: "cooldown", retryAt, reason: "Honoring the saved same-wallet cooldown." } : { running: true, phase: "preparing", reason: null };
      scheduleAdvance(retryAt && retryAt > Date.now() ? Math.min(retryAt - Date.now(), 2_147_000_000) : batchDelayMs, batch.phase === "cooldown");
      return safeState();
    });
    if (route === "/operator/batch/start") return exclusive(async () => {
      if (body.confirmAuthorized !== true || body.target !== 200 || body.oneWalletPerDistinctXUser !== true || body.keyTermsVersion !== KEY_TERMS_VERSION || body.legalTermsVersion !== TERMS_VERSION) fail("Exact distinct-user batch authorization is required.");
      if (batch.running || state.wallets.length !== 200 || new Set(state.wallets.map(wallet => wallet.address?.toLowerCase())).size !== 200
        || state.wallets.some(wallet => !wallet.address || !["wallet_ready", "key_captured"].includes(wallet.status) || wallet.xUserId || wallet.assignedTo || wallet.ownerId)) fail("The 200-wallet unassigned batch scope does not match.");
      batchIds = new Set(state.wallets.map(wallet => wallet.id));
      pipeline = false; publish = false; retryAttempt = 0;
      state.batchAuthorization = { keyTermsVersion: KEY_TERMS_VERSION, legalTermsVersion: TERMS_VERSION, oneWalletPerDistinctXUser: true, targetTotal: 200, authorizedAt: new Date().toISOString() };
      await store.write(state); active = false; clearSigning(); batch = { running: true, phase: "preparing", reason: null }; scheduleAdvance();
      return safeState();
    });
    if (route === "/operator/authorize-terms") return exclusive(async () => {
      if (body.version !== TERMS_VERSION || body.confirmAuthorized !== true) fail("Only the reviewed Pons terms version can be authorized.");
      const authorization = { version: TERMS_VERSION, authorizedAt: new Date().toISOString(), scope: "Pons API reserve-wallet enrollment" };
      await store.write({ ...state, termsAuthorization: authorization }); state.termsAuthorization = authorization;
      event("terms_authorized", `Operator recorded user authorization for Pons terms ${TERMS_VERSION}. Changed versions require a new review.`);
      return safeState();
    });
    if (route === "/operator/approve-grant") {
      const grant = grants.get(state.selectedId);
      if (!active || !grant || grant.expiresAt <= Date.now() || !equalToken(body.digest, grantDigest(grant))) fail("The exact authorization challenge must be reviewed before approval.");
      grant.approved = true; grant.waiting?.resolve();
      event("grant_reviewed", `Exact Pons API-key challenge reviewed for ${grant.address}.`);
      return safeState();
    }
    if (route === "/operator/stop") {
      active = false; if (batch.running) pauseBatch("Operator stopped browser enrollment."); clearSigning(); return safeState();
    }
    if (route === "/operator/create") return exclusive(async () => {
      if (batch.running) fail("Stop the active pipeline before changing its wallet scope.");
      validateCount(body.count);
      if (state.wallets.some(wallet => wallet.status === "planned")) fail("Resume the saved wallet-creation plan before creating another batch.");
      const group = randomUUID().replaceAll("-", "").slice(0, 16);
      for (let i = 0; i < body.count; i++) state.wallets.push({ id: randomUUID(), name: reserveAccountName(group, i + 1), status: "planned", createdAt: new Date().toISOString() });
      await store.write(state); // Save deterministic identities before any CDP write.
      await provision(); return safeState();
    });
    if (route === "/operator/resume") return exclusive(async () => { if (batch.running) fail("The pipeline already manages its saved creation plan."); await provision(); return safeState(); });
    if (route === "/operator/select") return exclusive(async () => {
      if (batch.running) fail("Stop the active pipeline before selecting another reserve.");
      const wallet = state.wallets.find(item => item.id === body.id && item.status === "wallet_ready");
      if (!wallet) fail("Choose an unassigned wallet that has not already captured a key.");
      state.selectedId = wallet.id; await store.write(state);
      grants.clear(); signed.clear(); verifiedSessions.clear(); signatureCache.clear(); active = true;
      event("selected", `Enrollment enabled for ${wallet.address}. Reload Pons and choose Pons Bot Enrollment.`);
      return safeState();
    });
    fail("Unknown operator operation.", 404);
  }
  async function provision() {
    let client;
    try { client = await cdp(); } catch { fail("Could not verify Pons's CDP project. No reserve wallets were created.", 502); }
    for (const record of state.wallets.filter(item => item.status === "planned")) {
      if (pipeline && (!batch.running || stopped)) return;
      let account;
      if (!CDP_ACCOUNT_NAME.test(record.name)) {
        if (!/^ponsbot-api-reserve-[a-f0-9]{16}-(?:[1-9]|1[0-9]|20)$/.test(record.name)) fail("Invalid reserve account name. Stop and review the saved plan.");
        // Recover an existing account first, even for an old invalid-length name.
        // Only a definitive 404 permits changing the never-created identity.
        try { account = await client.evm.getAccount({ name: record.name }); }
        catch (error) {
          if (error.statusCode !== 404) fail("Could not verify whether the original planned wallet exists. Its identity was not changed.", 502);
          const previousName = record.name;
          record.name = previousName.replace("ponsbot-api-reserve-", "pons-api-");
          record.previousPlannedName = previousName;
          await store.write(state);
          event("plan_corrected", "Confirmed the old planned wallet did not exist and corrected its CDP name length.");
        }
      }
      try { account ??= await client.evm.getOrCreateAccount({ name: record.name }); }
      catch { fail("CDP wallet creation did not finish. The saved plan can be resumed without changing account names.", 502); }
      if (!/^0x[0-9a-f]{40}$/i.test(account.address) || state.wallets.some(item => item.id !== record.id && item.address?.toLowerCase() === account.address.toLowerCase())) fail("CDP returned an invalid or duplicate reserve address.");
      record.address = account.address; record.status = "wallet_ready"; await store.write(state);
      event("wallet_ready", `Created reserve ${record.address}. No funds or user assignment.`);
    }
  }
  const assets = { "/": ["index.html", "text/html"], "/app.js": ["app.js", "text/javascript"], "/style.css": ["style.css", "text/css"] };
  const server = http.createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store"); response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer"); response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const send = (status, value) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(value)); };
    try {
      if (request.headers.host !== `127.0.0.1:${port}`) return send(403, { error: "Invalid host." });
      const pathname = new URL(request.url, origin).pathname;
      if (request.method === "GET" && assets[pathname]) {
        response.writeHead(200, { "Content-Type": `${assets[pathname][1]}; charset=utf-8` });
        response.end(await readFile(new URL(assets[pathname][0], UI))); return;
      }
      const extension = pathname === "/bridge", expected = extension ? bridgeToken : operatorToken;
      const source = request.headers.origin;
      if (source && source !== origin && !(extension && /^chrome-extension:\/\/[a-p]{32}$/.test(source))) return send(403, { error: "Origin not allowed." });
      if (request.method === "OPTIONS") {
        if (extension && source) { response.setHeader("Access-Control-Allow-Origin", source); response.setHeader("Access-Control-Allow-Headers", "authorization,content-type"); response.setHeader("Access-Control-Allow-Methods", "POST"); response.writeHead(204); response.end(); return; }
        return send(403, { error: "Not allowed." });
      }
      if (!equalToken(request.headers.authorization, `Bearer ${expected}`)) return send(401, { error: "Operator connection is missing or expired." });
      if (pathname === "/operator/state" && request.method === "GET") return send(200, await operator(pathname, {}));
      if (request.method !== "POST" || !request.headers["content-type"]?.startsWith("application/json")) return send(405, { error: "JSON POST required." });
      let buffer = "", bytes = 0;
      for await (const chunk of request) { bytes += chunk.length; if (bytes > 24_000) fail("Request too large.", 413); buffer += chunk; }
      let body; try { body = JSON.parse(buffer); } catch { fail("Invalid JSON."); }
      const result = extension ? await bridge(body) : await operator(pathname, body);
      send(200, { result });
    } catch (error) { send(error.safe ? error.status : 500, { error: error.safe ? error.message : "Enrollment storage or local service failed. No plaintext diagnostics are exposed." }); }
  });
  server.requestTimeout = 90_000; server.headersTimeout = 10_000; server.maxConnections = 20;
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
  return { server, url: `${origin}/#${operatorToken}`,
    startPipeline: ({ target, publish = true }) => operator("/operator/pipeline/start", { target, publish, confirmAuthorized: true, oneWalletPerDistinctXUser: true, legalTermsVersion: TERMS_VERSION, keyTermsVersion: KEY_TERMS_VERSION }),
    close: async () => { stopped = true; active = false; if (advanceTimer) clearTimeout(advanceTimer); clearSigning(); await new Promise(resolve => server.close(resolve)); await store.close(); } };
}
