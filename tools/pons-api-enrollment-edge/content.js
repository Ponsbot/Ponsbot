"use strict";
// Isolated-world bridge. Never passes CDP credentials or local bearer tokens to Pons.
window.addEventListener("message", event => {
  if (event.source !== window || event.origin !== "https://ponsfamily.com" || location.pathname !== "/profile/api-keys") return;
  const data = event.data;
  if (!data || data.channel !== "ponsbot-enrollment-request" || typeof data.id !== "string" || data.id.length > 80) return;
  chrome.runtime.sendMessage(data.request, response => {
    const error = chrome.runtime.lastError;
    window.postMessage({ channel: "ponsbot-enrollment-response", id: data.id, ...(error ? { error: "Edge extension connection ended.", status: 503 } : response) }, "https://ponsfamily.com");
  });
});
