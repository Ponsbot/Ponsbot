"use strict";
const token = location.hash.slice(1);
history.replaceState(null, "", "/");
const status = document.querySelector("#status");
async function call(route, body) {
  const response = await fetch(route, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || "Local enrollment check failed.");
  return value.result ?? value;
}
async function action(fn) { document.querySelector("#issue").textContent = ""; try { await fn(); await refresh(); } catch (error) { document.querySelector("#issue").textContent = error.message; } }
let prior = "";
let pendingGrant = null;
async function refresh() {
  const state = await call("/operator/state");
  status.textContent = state.busy ? "Working…" : state.active ? "Enrollment active. Complete verification on Pons when it appears." : "Enrollment signing stopped. Select a reserve wallet to begin.";
  const batch = state.autoBatch;
  document.querySelector("#pipeline-status").textContent = batch?.target ? `${batch.phase}: ${batch.captured}/${batch.target} captured, ${batch.verified}/${batch.target} verified, ${batch.imported}/${batch.target} imported.${batch.reason ? ` ${batch.reason}` : ""}${batch.retryAt ? ` Next attempt: ${new Date(batch.retryAt).toLocaleTimeString()}.` : ""}` : "Ready to start.";
  document.querySelector("#pipeline-start").disabled = Boolean(batch?.running || state.busy);
  if (batch?.pipeline) status.textContent = batch.phase === "cloudflare" ? "Complete Cloudflare verification in the Pons tab. The pipeline resumes automatically." : batch.running ? "Pipeline running automatically." : batch.phase === "complete" ? "Pipeline complete." : batch.reason || "Pipeline stopped.";
  pendingGrant = state.pendingGrant;
  document.querySelector("#terms-status").textContent = state.authorizedTermsVersion ? `User-authorized Pons terms: ${state.authorizedTermsVersion}` : "Terms acceptance is not authorized in this inventory.";
  document.querySelector("#authorize-terms").hidden = Boolean(state.authorizedTermsVersion);
  document.querySelector("#grant").hidden = !pendingGrant;
  document.querySelector("#grant-message").textContent = pendingGrant?.message || "";
  const snapshot = JSON.stringify(state.wallets) + state.selectedId + state.active;
  if (snapshot !== prior) {
    prior = snapshot;
    const list = document.querySelector("#wallets"); list.replaceChildren();
    for (const wallet of state.wallets) {
      const row = document.createElement("div"), label = document.createElement("span");
      label.textContent = `${wallet.name}\n${wallet.address || "Creation planned"}\n${wallet.status}${wallet.keyFingerprint ? ` · key fingerprint ${wallet.keyFingerprint}` : ""}`; row.append(label);
      if (wallet.status === "wallet_ready") { const button = document.createElement("button"); button.textContent = "Enroll this wallet"; button.onclick = () => action(() => call("/operator/select", { id: wallet.id })); row.append(button); }
      row.className = "wallet"; list.append(row);
    }
  }
  document.querySelector("#events").textContent = state.audit.map(event => `${event.at} ${event.text}`).join("\n");
}
document.querySelector("#create").onclick = () => action(() => call("/operator/create", { count: Number(document.querySelector("#count").value) }));
document.querySelector("#resume").onclick = () => action(() => call("/operator/resume", {}));
document.querySelector("#stop").onclick = () => action(() => call("/operator/stop", {}));
document.querySelector("#pipeline-start").onclick = () => action(() => call("/operator/pipeline/start", {
  target: Number(document.querySelector("#pipeline-target").value), publish: true,
  confirmAuthorized: true, oneWalletPerDistinctXUser: true, legalTermsVersion: "2026-07-16-v1", keyTermsVersion: "2026-10-07",
}));
document.querySelector("#authorize-terms").onclick = () => action(() => call("/operator/authorize-terms", { version: "2026-07-16-v1", confirmAuthorized: true }));
document.querySelector("#approve-grant").onclick = () => action(() => call("/operator/approve-grant", { digest: pendingGrant?.digest }));
document.querySelector("#connection").onclick = () => action(async () => { const result = await call("/operator/connection", {}); await navigator.clipboard.writeText(result.token); document.querySelector("#connection-status").textContent = "Copied. Paste into the Edge extension popup, then click Connect."; });
async function poll() { try { await refresh(); } catch (error) { status.textContent = error.message; } setTimeout(poll, 3000); }
poll();
