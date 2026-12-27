import { describe, expect, it, vi } from "vitest";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const wallet = `0x${"12".repeat(20)}`;
async function fixture({ label = "Verify", profile = wallet, error = false, remembered = true, legalDialog = false, wrongLegalLink = false } = {}) {
  const calls = [], clicks = [], timers = new Map(), storage = new Map(); let timerId = 0, clock = Date.now(), dialogVisible = legalDialog;
  const state = { address: wallet, active: true, captured: false, autoBatch: { running: true, phase: "browser", target: 200, verified: 3, captured: 3 } };
  const button = { textContent: label, disabled: false, isConnected: true, getClientRects: () => [{}], click() { clicks.push(this.textContent); } };
  const section = { querySelectorAll: selector => selector === "h2" ? [{ textContent: "Your key" }] : selector === "button" ? [button] : [] };
  const alert = { textContent: "Verification required", isConnected: true, getClientRects: () => [{}] };
  const main = { querySelectorAll: selector => selector === "section" ? [section] : selector === "a[href]" ? [{ href: `https://ponsfamily.com/profile/${profile}` }] : selector === '[role="alert"]' && error ? [alert] : [] };
  const checks = ["Terms of Use", "Privacy Policy"].map(textContent => ({ textContent, checked: false,
    getAttribute() { return String(this.checked); }, click() { this.checked = true; clicks.push(textContent); } }));
  const agree = { textContent: "Agree and continue", disabled: false, isConnected: true, getClientRects: () => [{}], click() { clicks.push(this.textContent); dialogVisible = false; } };
  const dialog = { textContent: "Your wallet signs to confirm it: no gas, no transaction.", isConnected: true, getClientRects: () => [{}],
    querySelector: () => ({ textContent: "Agree to the terms to continue" }),
    querySelectorAll: selector => selector === "a[href]" ? [{ href: wrongLegalLink ? "https://other.example/terms" : "https://ponsfamily.com/terms" }, { href: "https://ponsfamily.com/privacy" }]
      : selector === '[role="checkbox"]' ? checks : selector === "button" ? [agree] : [] };
  const document = { body: { append() {} }, querySelector: selector => selector === "main" ? main : null, querySelectorAll: () => dialogVisible ? [dialog] : [], createElement: () => ({ style: {}, setAttribute() {} }) };
  const location = { origin: "https://ponsfamily.com", pathname: "/profile/api-keys", href: "https://ponsfamily.com/profile/api-keys", reload: vi.fn() };
  if (remembered) storage.set("ponsbot-enrollment-batch-progress-v1", JSON.stringify({ wallet, steps: {} }));
  const handlers = new Map();
  const upstream = vi.fn(async () => new Response("{}", { status: 200 }));
  const window = {
    addEventListener(name, fn) { const values = handlers.get(name) || []; values.push(fn); handlers.set(name, values); },
    dispatchEvent() {},
    fetch: upstream,
    postMessage(data) {
      if (data.channel !== "ponsbot-enrollment-request") return;
      calls.push(data.request);
      const method = data.request.method;
      if (method === "batchPause") state.autoBatch.running = false;
      const result = method === "selection" ? structuredClone(state) : method === "batchBeforeCreate" ? { permitted: true, wallet } : true;
      queueMicrotask(() => { for (const fn of handlers.get("message") || []) fn({ source: window, origin: location.origin, data: { channel: "ponsbot-enrollment-response", id: data.id, result } }); });
    },
  };
  window.top = window;
  const context = { window, document, location, crypto: { randomUUID }, Request, URL, Date: class extends Date { static now() { return clock; } },
    getComputedStyle: () => ({ visibility: "visible" }), sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id; }, clearTimeout: id => timers.delete(id), console: { warn() {} } };
  vm.runInNewContext(await readFile(new URL("../tools/pons-api-enrollment-edge/provider.js", import.meta.url), "utf8"), context);
  await vi.waitFor(() => expect([...timers.values()].some(timer => timer.delay === 2000)).toBe(true));
  async function tick(advance = 6000) { clock += advance; const [id, timer] = [...timers].find(([, value]) => value.delay === 2000); timers.delete(id); await timer.fn(); }
  return { state, calls, clicks, button, location, tick, window, upstream };
}

describe("explicitly enabled Edge normal-form driver", () => {
  it("clicks only the exact allowed form steps for the expected wallet", async () => {
    const f = await fixture(); expect(f.clicks).toEqual(["Verify"]);
    f.button.textContent = "Unlock"; await f.tick(); expect(f.clicks).toEqual(["Verify", "Unlock"]);
    f.button.textContent = "Create key"; await f.tick(); expect(f.calls.some(call => call.method === "batchBeforeCreate" && call.params[0] === wallet)).toBe(true);
    expect(f.clicks).toEqual(["Verify", "Unlock", "Create key"]); expect(f.upstream).not.toHaveBeenCalled();
    await f.tick(); expect(f.clicks).toHaveLength(3);
  });
  it("never operates another wallet's form", async () => { const f = await fixture({ profile: `0x${"34".repeat(20)}` }); expect(f.clicks).toEqual([]); });
  it("refreshes once for a newly selected wallet instead of using a stale session", async () => { const f = await fixture({ remembered: false }); expect(f.location.reload).toHaveBeenCalledTimes(1); expect(f.clicks).toEqual([]); });
  it("pauses on a visible error rather than retrying or creating another key", async () => { const f = await fixture({ error: true }); expect(f.clicks).toEqual([]); expect(f.calls.some(call => call.method === "batchPause")).toBe(true); });
  it("will not click unrelated transaction or authorization buttons", async () => { const f = await fixture({ label: "Launch token" }); await f.tick(); expect(f.clicks).toEqual([]); });
  it("handles only the reviewed consent dialog before continuing normally", async () => {
    const f = await fixture({ legalDialog: true }); expect(f.clicks).toEqual(["Terms of Use"]);
    await f.tick(); await f.tick(); await f.tick(); expect(f.clicks).toEqual(["Terms of Use", "Privacy Policy", "Agree and continue", "Verify"]);
  });
  it("does not accept a consent dialog linked to another origin", async () => {
    const f = await fixture({ legalDialog: true, wrongLegalLink: true }); expect(f.clicks).toEqual([]);
    expect(f.calls.some(call => call.method === "batchPause")).toBe(true);
  });
  it("locks only after capture and advances only after the normal lock response", async () => {
    const f = await fixture({ label: "Lock now" }); expect(f.clicks).toEqual([]);
    f.state.captured = true; f.state.address = null; f.state.active = false; f.state.autoBatch.phase = "captured";
    await f.tick(); expect(f.clicks).toEqual(["Lock now"]);
    expect(f.calls.some(call => call.method === "batchLocked")).toBe(false);
    await f.window.fetch("/api/launch-keys/grant", { method: "DELETE" }); expect(f.calls.some(call => call.method === "batchLocked")).toBe(true);
  });
});
