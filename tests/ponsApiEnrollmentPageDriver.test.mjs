import { describe, expect, it, vi } from "vitest";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const wallet = `0x${"12".repeat(20)}`;
async function fixture({ label = "Verify", profile = wallet, error = false, remembered = true, legalDialog = false, wrongLegalLink = false, pipeline = false, cloudflare = false, hiddenCloudflare = false, failCaptureOnce = false } = {}) {
  const calls = [], clicks = [], timers = new Map(), storage = new Map(); let timerId = 0, clock = Date.now(), dialogVisible = legalDialog;
  const state = { address: wallet, active: true, captured: false, autoBatch: { running: true, phase: "browser", target: 200, verified: 3, captured: 3, pipeline } };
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
  const frame = { isConnected: true, getClientRects: () => [{ width: hiddenCloudflare ? 1 : 300, height: hiddenCloudflare ? 1 : 80 }], click: vi.fn() };
  const connection = { textContent: "Pons Bot Enrollment", disabled: false, isConnected: true, getClientRects: () => [{}], click() { clicks.push(this.textContent); } };
  let challengeVisible = cloudflare, completed = false, captures = 0;
  const document = { body: { append() {} }, querySelector: selector => selector === "main" ? main : selector.startsWith('input[name="cf-turnstile-response"') && completed ? { value: "synthetic-completed-token" } : null,
    querySelectorAll: selector => selector === '[role="dialog"]' ? dialogVisible ? [dialog] : [] : selector.startsWith("iframe") ? challengeVisible ? [frame] : [] : selector === "button" ? [connection] : [],
    createElement: () => ({ style: {}, setAttribute() {} }) };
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
      if (method === "captureKey" && failCaptureOnce && captures++ === 0) {
        queueMicrotask(() => { for (const fn of handlers.get("message") || []) fn({ source: window, origin: location.origin, data: { channel: "ponsbot-enrollment-response", id: data.id, error: "Temporary local storage failure", status: 503 } }); });
        return;
      }
      if (method === "batchPause") state.autoBatch.running = false;
      if (method === "batchChallenge") state.autoBatch.phase = data.request.params[1] ? "cloudflare" : "browser";
      if (method === "batchFault") state.autoBatch.phase = data.request.params[1].kind === "stalled" ? "cooldown" : "failed";
      const result = method === "selection" ? structuredClone(state) : ["batchBeforeCreate", "batchCanCreate"].includes(method) ? { permitted: true, wallet } : true;
      queueMicrotask(() => { for (const fn of handlers.get("message") || []) fn({ source: window, origin: location.origin, data: { channel: "ponsbot-enrollment-response", id: data.id, result } }); });
    },
  };
  window.top = window;
  const context = { window, document, location, crypto: { randomUUID }, Request, URL, Date: class extends Date { static now() { return clock; } },
    getComputedStyle: () => ({ visibility: "visible" }), sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id; }, clearTimeout: id => timers.delete(id), console: { warn() {} } };
  vm.runInNewContext(await readFile(new URL("../tools/pons-api-enrollment-edge/provider.js", import.meta.url), "utf8"), context);
  await vi.waitFor(() => expect([...timers.values()].some(timer => timer.delay === 2000)).toBe(true));
  async function tick(advance = 6000) { clock += advance; const [id, timer] = [...timers].find(([, value]) => value.delay === 2000); timers.delete(id); await timer.fn(); }
  return { state, calls, clicks, button, location, tick, window, upstream, frame, storage, setChallenge: value => { challengeVisible = value; }, completeChallenge: () => { completed = true; } };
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

describe("pipeline Cloudflare-only human handoff", () => {
  it("continues normal Unlock after the key-list probe reports its expected locked 401", async () => {
    const f = await fixture({ pipeline: true });
    f.upstream.mockResolvedValue(new Response('{}', { status: 401 }));
    const response = await f.window.fetch('/api/launch-keys');
    expect(response.status).toBe(401);
    expect(f.calls.some(call => call.method === 'batchFault')).toBe(false);
    expect(f.state.autoBatch.running).toBe(true);
    expect(f.state.autoBatch.phase).toBe('browser');
    f.button.textContent='Unlock'; await f.tick();
    expect(f.clicks).toEqual(['Verify','Unlock']);
  });
  it.each([
    ['/api/launch-keys','POST',401], ['/api/session','POST',401],
    ['/api/launch-keys/challenge','POST',401], ['/api/launch-keys','GET',403],
    ['/api/launch-keys','GET',429], ['/api/launch-keys','POST',403],
  ])("does not ignore an actual authorization/write restriction: %s %s %s", async (path,method,status) => {
    const f = await fixture({ pipeline: true });
    f.upstream.mockResolvedValue(new Response('{}',{status}));
    await f.window.fetch(path,{method});
    expect(f.calls.some(call => call.method==='batchFault' && call.params[1].kind==='http' && call.params[1].status===status)).toBe(true);
    expect(f.state.autoBatch.phase).toBe('failed');
  });
  it("continues ordinary enrollment without requesting human verification", async () => {
    const f = await fixture({ pipeline: true });
    expect(f.clicks).toEqual(["Verify"]);
    expect(f.calls.some(call => call.method === "batchChallenge")).toBe(false);
  });
  it("waits for the human challenge without interacting with its frame, then resumes", async () => {
    const f = await fixture({ pipeline: true, cloudflare: true });
    expect(f.state.autoBatch.phase).toBe("cloudflare"); expect(f.clicks).toEqual([]);
    await f.tick(600000); expect(f.state.autoBatch.phase).toBe("cloudflare");
    expect(f.frame.click).not.toHaveBeenCalled(); expect(f.calls.some(call => call.method === "batchFault")).toBe(false);
    f.setChallenge(false); await f.tick(); expect(f.state.autoBatch.phase).toBe("browser");
    await f.tick(); expect(f.clicks).toEqual(["Verify"]);
  });
  it("does not misclassify an invisible managed verification frame as a human puzzle", async () => {
    const f = await fixture({ pipeline: true, cloudflare: true, hiddenCloudflare: true });
    expect(f.clicks).toEqual(["Verify"]); expect(f.state.autoBatch.phase).toBe("browser");
  });
  it("selects only the named enrollment provider rather than another browser wallet", async () => {
    const f = await fixture({ pipeline: true, profile: "unconnected" });
    expect(f.clicks).toEqual(["Pons Bot Enrollment"]);
  });
  it("recovers an existing key instead of repeating an uncertain creation", async () => {
    const f = await fixture({ pipeline: true, label: "Show key" }); f.state.recoverKey = true;
    await f.tick(); expect(f.clicks).toEqual(["Show key"]);
    expect(f.calls.some(call => call.method === "batchBeforeCreate")).toBe(false);
  });
  it("routes a normal page stall into automatic same-wallet recovery", async () => {
    const f = await fixture({ pipeline: true, label: "Unknown control" }); await f.tick(181000);
    expect(f.calls.some(call => call.method === "batchFault" && call.params[1].kind === "stalled")).toBe(true);
    expect(f.calls.some(call => call.method === "batchPause")).toBe(false);
  });
  it("resumes after verification completes even if its success widget remains visible", async () => {
    const f = await fixture({ pipeline: true, cloudflare: true }); f.completeChallenge();
    await f.tick(); expect(f.state.autoBatch.phase).toBe("browser");
    expect(JSON.stringify(f.calls)).not.toContain("synthetic-completed-token");
    expect(f.frame.click).not.toHaveBeenCalled();
  });
  it("journals the normal creation POST, not the button's pre-verification handler", async () => {
    const f = await fixture({ pipeline: true, label: "Create key" });
    expect(f.calls.some(call => call.method === "batchCanCreate")).toBe(true);
    expect(f.calls.some(call => call.method === "batchBeforeCreate")).toBe(false);
    await f.window.fetch("/api/launch-keys", { method: "POST" });
    expect(f.calls.filter(call => call.method === "batchBeforeCreate")).toHaveLength(1);
    expect(f.upstream).toHaveBeenCalledTimes(1);
  });
  it("retries local encrypted capture from page memory without requesting another key", async () => {
    const f = await fixture({ pipeline: true, failCaptureOnce: true });
    const secret = "pons_live_synthetic_capture_retry_only_123456";
    f.upstream.mockImplementation(async url => Response.json(url === "/api/session" ? { wallet } : { key: secret, id: "test-key" }));
    await f.window.fetch("/api/session"); await f.window.fetch("/api/launch-keys", { method: "POST" });
    expect(f.calls.filter(call => call.method === "captureKey")).toHaveLength(1);
    await f.tick();
    expect(f.calls.filter(call => call.method === "captureKey")).toHaveLength(2);
    expect(f.upstream).toHaveBeenCalledTimes(2); // One session read, one real key response.
    expect(JSON.stringify([...f.storage])).not.toContain(secret);
  });
});
