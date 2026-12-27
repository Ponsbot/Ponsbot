"use strict";
const field = document.querySelector("#token"), status = document.querySelector("#status");
chrome.storage.session.get("connection").then(value => { status.textContent = value.connection ? "Connected for this Edge session." : "Not connected."; });
document.querySelector("#connect").onclick = async () => {
  const token = field.value.trim();
  if (!/^[0-9a-f]{64}$/.test(token)) { status.textContent = "Paste the connection code from the local operator."; return; }
  await chrome.storage.session.set({ connection: token }); field.value = ""; status.textContent = "Connected. Reload the Pons API-key page and select Pons Bot Enrollment.";
};
document.querySelector("#disconnect").onclick = async () => { await chrome.storage.session.remove("connection"); field.value = ""; status.textContent = "Disconnected."; };
