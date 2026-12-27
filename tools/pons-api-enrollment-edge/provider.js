(() => {
  "use strict";
  if (window.top !== window || location.origin !== "https://ponsfamily.com" || location.pathname !== "/profile/api-keys") return;
  const pending = new Map(), listeners = new Map();
  let current = null, sessionWallet = null, enabled = false, pendingCapture = null;
  function request(method, params = []) {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => { pending.delete(id); reject(Object.assign(new Error("Enrollment request timed out. Check the local operator."), { code: 4900 })); }, 65_000);
      pending.set(id, { resolve, reject, timer });
      window.postMessage({ channel: "ponsbot-enrollment-request", id, request: { method, params } }, location.origin);
    });
  }
  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.channel !== "ponsbot-enrollment-response") return;
    const entry = pending.get(event.data.id); if (!entry) return;
    pending.delete(event.data.id); clearTimeout(entry.timer);
    if (event.data.error) entry.reject(Object.assign(new Error(event.data.error), { code: 4001, status: event.data.status })); else entry.resolve(event.data.result);
  });
  const emit = (name, value) => { for (const fn of listeners.get(name) || []) { try { fn(value); } catch { /* A third-party listener must not break enrollment. */ } } };
  const provider = {
    isPonsBotEnrollment: true,
    request: async ({ method, params = [] }) => {
      const allowed = ["eth_accounts", "eth_requestAccounts", "eth_chainId", "net_version", "personal_sign", "wallet_switchEthereumChain", "wallet_getCapabilities", "wallet_getPermissions", "wallet_requestPermissions"];
      if (!allowed.includes(method)) throw Object.assign(new Error("This wallet only signs Pons enrollment messages. Transactions and other signatures are disabled."), { code: 4200 });
      let result;
      try { result = await request(method, params); }
      catch (error) {
        if (method === "personal_sign" && [408, 502, 503, 504].includes(error.status)) {
          const state = await request("selection").catch(() => null);
          if (state?.autoBatch?.pipeline && state.address) await request("batchFault", [state.address, { kind: "http", status: error.status }]).catch(() => {});
        }
        throw error;
      }
      if (["eth_requestAccounts", "eth_accounts"].includes(method) && result.length) { enabled = true; current = result[0] ?? null; emit("connect", { chainId: "0x1237" }); }
      return result;
    },
    on: (name, fn) => { const set = listeners.get(name) || new Set(); set.add(fn); listeners.set(name, set); return provider; },
    removeListener: (name, fn) => { listeners.get(name)?.delete(fn); return provider; },
    isConnected: () => enabled && Boolean(current)
  };
  const detail = Object.freeze({ info: Object.freeze({ uuid: "a45b6fe8-a48b-4aca-b367-37df19d54059", name: "Pons Bot Enrollment", rdns: "family.ponsbot.enrollment", icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='%231b6241'/><text x='18' y='47' font-size='44' fill='white'>P</text></svg>" }), provider });
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
  window.addEventListener("eip6963:requestProvider", announce); announce();
  // Do not replace another extension's window.ethereum or imitate MetaMask.
  if (!window.ethereum) Object.defineProperty(window, "ethereum", { value: provider, configurable: true });

  // Observe normal website responses. The explicitly enabled batch driver below
  // clicks only the regular forms; it never constructs key-creation requests,
  // reads browser cookies, solves CAPTCHA puzzles, or forges verification tokens.
  const originalFetch = window.fetch.bind(window);
  window.fetch = async function(input, init) {
    const target = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
    const verb = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (target.origin === location.origin && target.pathname === "/api/launch-keys" && verb === "POST") {
      const state = await request("selection");
      if (state.autoBatch?.pipeline) {
        if (state.autoBatch.phase === "cloudflare" && !cloudflareChallenge()) await request("batchChallenge", [state.address || driverWallet, false]);
        // Journal at the real website POST, not before its handler waits for
        // Cloudflare. A challenge alone is not an uncertain key submission.
        await request("batchBeforeCreate", [state.address || driverWallet]);
      }
    }
    let response;
    try { response = await originalFetch(input, init); }
    catch (error) {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
      if (url.origin === location.origin && /^\/api\/(launch-keys|session|legal)/.test(url.pathname)) {
        const state = await request("selection").catch(() => null);
        if (state?.autoBatch?.pipeline && (state.address || driverWallet)) await request("batchFault", [state.address || driverWallet, { kind: "network" }]).catch(() => {});
      }
      throw error;
    }
    try {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
      const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (url.origin !== location.origin) return response;
      if (!response.ok) {
        // Pons probes the key list before its separate key-management grant is
        // unlocked. This read-only 401 is the normal locked state, not a failed
        // enrollment. Preserve it for the page's normal Verify/Unlock flow.
        // Failed signatures, writes, screening, 403 and 429 still stop/retry.
        if (method === "GET" && url.pathname === "/api/launch-keys" && response.status === 401) return response;
        if (/^\/api\/(launch-keys|session|legal)/.test(url.pathname)) {
          const state = await request("selection");
          if (state.autoBatch?.pipeline && (state.address || driverWallet)) {
            if (response.headers.get("cf-mitigated") === "challenge") await request("batchChallenge", [state.address || driverWallet, true, response.status]);
            else await request("batchFault", [state.address || driverWallet, { kind: "http", status: response.status, retryAfter: response.headers.get("retry-after") }]);
          } else if ([403, 429, 451].includes(response.status)) await request("batchPause");
        }
        return response;
      }
      if (url.pathname === "/api/launch-keys/grant" && method === "DELETE") {
        const state = await request("selection");
        if (state.autoBatch?.running && state.captured) await request("batchLocked", [sessionWallet || driverWallet]);
      }
      if (url.pathname === "/api/session") {
        const value = await response.clone().json().catch(() => null);
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
        const wallet = value?.wallet || (method === "POST" ? body?.wallet : null);
        if (wallet) { await request("observeSession", [wallet]); sessionWallet = wallet; }
      } else if (method === "POST" && url.pathname === "/api/launch-keys/challenge") {
        const value = await response.clone().json();
        await request("observeGrant", [value.message]);
      } else if ((method === "POST" && url.pathname === "/api/launch-keys") || (method === "GET" && /^\/api\/launch-keys\/[^/]+\/secret$/.test(url.pathname))) {
        const value = await response.clone().json();
        if (value.key) {
          // Retain only in this page's memory until encrypted capture succeeds.
          // Never put a key in DOM diagnostics, storage, or a retry URL.
          pendingCapture = { wallet: sessionWallet, key: value.key, id: value.id || url.pathname.split("/")[3] };
          await request("captureKey", [pendingCapture]); pendingCapture = null;
          emit("message", { type: "ponsbot-enrollment", data: "API key encrypted locally." });
        }
      }
    } catch {
      // The normal Pons response remains available, including its own key display.
      // Do not resubmit key creation on an uncertain capture outcome.
      console.warn("Pons Bot Enrollment: a local enrollment observation did not finish. Check the operator page before proceeding.");
    }
    return response;
  };
  let driverWallet = null, driverStarted = 0, driverBusy = false, driverSteps = {}, notice = null;
  const driverStorage = "ponsbot-enrollment-batch-progress-v1";
  function visible(element) {
    return element && element.isConnected && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  }
  function formButton(label) {
    const main = document.querySelector("main");
    if (!main) return null;
    const candidates = [...main.querySelectorAll("section")].filter(section => [...section.querySelectorAll("h2")].some(heading => ["Your key", "Sign in to manage your API key"].includes(heading.textContent.trim())))
      .flatMap(section => [...section.querySelectorAll("button")]).filter(button => visible(button) && !button.disabled && button.textContent.trim() === label);
    return candidates.length === 1 ? candidates[0] : null;
  }
  function cloudflareChallenge() {
    // Observe completion only; never retain, forward or replay this value.
    const completed = document.querySelector('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]');
    if (typeof completed?.value === "string" && completed.value.length > 0) return false;
    const marker = document.querySelector("#challenge-running, #cf-challenge-running, form#challenge-form");
    if (visible(marker)) return true;
    return [...document.querySelectorAll('iframe[src^="https://challenges.cloudflare.com/"]')].some(frame => visible(frame)
      && [...frame.getClientRects()].some(rect => rect.width >= 150 && rect.height >= 40));
  }
  async function driverPause(kind = "unsafe") {
    const state = await request("selection");
    if (state.autoBatch?.pipeline && driverWallet) await request("batchFault", [driverWallet, { kind }]);
    else await request("batchPause");
  }
  function connectEnrollmentWallet() {
    // Exact labels only. Never select another wallet, touch a CAPTCHA frame,
    // or click a general approval/transaction control.
    const buttons = [...document.querySelectorAll("button")].filter(button => visible(button) && !button.disabled);
    for (const label of ["Pons Bot Enrollment", "Connect wallet", "Connect Wallet"]) {
      const matches = buttons.filter(button => button.textContent.trim() === label);
      if (matches.length === 1 && !driverSteps[label]) {
        driverSteps[label] = true; sessionStorage.setItem(driverStorage, JSON.stringify({ wallet: driverWallet, steps: driverSteps }));
        matches[0].click(); return true;
      }
    }
    return false;
  }
  async function runDriver(state) {
    if (typeof document === "undefined" || !document.body || !state.autoBatch?.target) return;
    const batch = state.autoBatch;
    if (!notice) {
      notice = document.createElement("div"); notice.id = "ponsbot-enrollment-batch-notice";
      notice.setAttribute("role", "status");
      Object.assign(notice.style, { position: "fixed", bottom: "12px", right: "12px", zIndex: "2147483647", padding: "12px", background: "#122d24", color: "#fff", borderRadius: "10px", font: "14px system-ui", maxWidth: "400px" });
      document.body.append(notice);
    }
    notice.textContent = `Pons Bot enrollment: ${batch.verified}/${batch.target} verified. ${batch.phase}${batch.reason ? `: ${batch.reason}` : ""}`;
    if (!batch.running || driverBusy) return;
    const expected = state.address?.toLowerCase();
    if (["browser", "cloudflare"].includes(batch.phase) && expected) {
      let remembered;
      try { remembered = JSON.parse(sessionStorage.getItem(driverStorage) || "null"); } catch { /* No executable data is read from storage. */ }
      if (remembered?.wallet !== expected) {
        sessionStorage.setItem(driverStorage, JSON.stringify({ wallet: expected, steps: {} }));
        location.reload(); return;
      }
      if (driverWallet !== expected) { driverWallet = expected; driverSteps = remembered.steps || {}; driverStarted = Date.now(); }
    }
    if (batch.pipeline && driverWallet) {
      if (cloudflareChallenge()) {
        driverStarted = Date.now();
        if (batch.phase !== "cloudflare") await request("batchChallenge", [driverWallet, true]);
        return; // Human handles the challenge itself. No frame interaction.
      }
      if (batch.phase === "cloudflare") {
        await request("batchChallenge", [driverWallet, false]); driverStarted = Date.now(); return;
      }
    }
    if (!["browser", "captured"].includes(batch.phase) || !driverWallet) return;
    if (Date.now() - driverStarted > 180_000) { await driverPause("stalled"); return; }
    const main = document.querySelector("main");
    if (!main) return;
    const walletProfile = [...main.querySelectorAll("a[href]")].some(link => link.href.toLowerCase() === `${location.origin}/profile/${driverWallet}`);
    if (!walletProfile) { if (batch.pipeline) connectEnrollmentWallet(); return; }
    const errors = [...main.querySelectorAll('[role="alert"]')].filter(element => visible(element) && element.textContent.trim());
    if (errors.length) {
      const temporary = errors.every(element => /temporarily unavailable|network error|request timed out|verification (?:failed|expired)/i.test(element.textContent));
      await driverPause(temporary ? "network" : "unsafe"); return;
    }
    const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(visible);
    if (dialogs.length) {
      const dialog = dialogs[0], heading = dialog.querySelector("h2");
      const links = [...dialog.querySelectorAll("a[href]")].map(link => link.href);
      if (dialogs.length !== 1 || heading?.textContent.trim() !== "Agree to the terms to continue"
        || !dialog.textContent.includes("Your wallet signs to confirm it: no gas, no transaction.")
        || !links.includes(`${location.origin}/terms`) || !links.includes(`${location.origin}/privacy`)
        || links.some(link => ![`${location.origin}/terms`, `${location.origin}/privacy`].includes(link))) { await driverPause(); return; }
      const checks = [...dialog.querySelectorAll('[role="checkbox"]')];
      if (checks.length !== 2 || checks.some(check => !["Terms of Use", "Privacy Policy"].includes(check.textContent.trim()))) { await driverPause(); return; }
      const unchecked = checks.find(check => check.getAttribute("aria-checked") === "false");
      if (unchecked) { unchecked.click(); return; }
      if (checks.some(check => check.getAttribute("aria-checked") !== "true")) { await driverPause(); return; }
      const agree = [...dialog.querySelectorAll("button")].find(button => visible(button) && !button.disabled && button.textContent.trim() === "Agree and continue");
      if (agree && !driverSteps["Agree and continue"]) {
        driverSteps["Agree and continue"] = true;
        sessionStorage.setItem(driverStorage, JSON.stringify({ wallet: driverWallet, steps: driverSteps }));
        agree.click(); // The backend signer still rejects any changed terms version.
      }
      return;
    }
    const labels = batch.phase === "captured" ? ["Lock now"] : ["Verify", "Unlock", state.recoverKey ? "Show key" : "Create key"];
    for (const label of labels) {
      const button = formButton(label);
      if (!button || driverSteps[label]) continue;
      if (label === "Create key" && driverSteps.unlockAt && Date.now() - driverSteps.unlockAt < 5000) return;
      driverBusy = true;
      try {
        if (label === "Create key") {
          const permitted = await request(batch.pipeline ? "batchCanCreate" : "batchBeforeCreate", [driverWallet]);
          if (!permitted.permitted || permitted.wallet.toLowerCase() !== driverWallet) throw new Error("Create permission mismatch.");
        }
        if (!button.isConnected || button.disabled || button.textContent.trim() !== label) { await driverPause(); return; }
        driverSteps[label] = true;
        if (label === "Unlock") driverSteps.unlockAt = Date.now();
        sessionStorage.setItem(driverStorage, JSON.stringify({ wallet: driverWallet, steps: driverSteps }));
        button.click(); // The regular Pons handler performs its own Cloudflare check.
      } catch { await driverPause().catch(() => {}); }
      finally { driverBusy = false; }
      break;
    }
  }
  async function poll() {
    try {
      const state = await request("selection"), next = state.address || null;
      if (state.captured && pendingCapture?.wallet?.toLowerCase() === driverWallet) pendingCapture = null;
      if (state.autoBatch?.pipeline && state.autoBatch.phase === "cooldown") {
        // On the next retry, reload the same wallet's normal page and sign a
        // fresh scoped session. The backend journal still blocks repeat creates.
        sessionStorage.removeItem(driverStorage);
      }
      if (pendingCapture && state.active && pendingCapture.wallet?.toLowerCase() === next?.toLowerCase()) {
        await request("captureKey", [pendingCapture]).then(() => { pendingCapture = null; }).catch(() => {});
      }
      // Keep the captured wallet connected just long enough to click normal Lock.
      if (enabled && next !== current && !(state.autoBatch?.running && !next)) { current = next; sessionWallet = null; emit("accountsChanged", next ? [next] : []); if (!next) { enabled = false; emit("disconnect", { code: 4900, message: "Enrollment stopped or key captured." }); } }
      await runDriver(state);
    } catch { if (enabled) { enabled = false; current = null; sessionWallet = null; emit("accountsChanged", []); emit("disconnect", { code: 4900, message: "Local operator disconnected." }); } }
    setTimeout(poll, 2000);
  }
  poll();
})();
