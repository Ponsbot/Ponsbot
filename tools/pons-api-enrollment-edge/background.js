"use strict";
const methods = new Set(["selection", "eth_accounts", "eth_requestAccounts", "eth_chainId", "net_version", "wallet_switchEthereumChain", "wallet_getCapabilities", "wallet_getPermissions", "wallet_requestPermissions", "personal_sign", "observeSession", "observeGrant", "captureKey", "batchBeforeCreate", "batchCanCreate", "batchLocked", "batchPause", "batchChallenge", "batchFault"]);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.url || new URL(sender.url).origin !== "https://ponsfamily.com" || new URL(sender.url).pathname !== "/profile/api-keys") return false;
  if (!message || !methods.has(message.method) || JSON.stringify(message).length > 20_000) { reply({ error: "Unsupported enrollment request." }); return false; }
  (async () => {
    try {
      const { connection } = await chrome.storage.session.get("connection");
      if (!/^[0-9a-f]{64}$/.test(connection || "")) throw new Error("Connect this Edge extension to the local operator first.");
      const response = await fetch("http://127.0.0.1:38473/bridge", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${connection}` }, body: JSON.stringify(message), signal: AbortSignal.timeout(60_000) });
      const value = await response.json();
      reply(response.ok ? { result: value.result } : { error: value.error || "Enrollment request rejected.", status: response.status });
    } catch { reply({ error: "The local enrollment operator is disconnected, rejected this request, or did not finish. Check its progress page." }); }
  })();
  return true;
});
