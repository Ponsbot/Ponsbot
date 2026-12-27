import { describe, it, expect, vi, afterEach } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { TERMS_VERSION, CDP_ACCOUNT_NAME, reserveAccountName, captureKey, equalToken, observeGrant, personalMessage, publicInventory, requirePonsEnvironment, signatureKind, validateCount } from "../scripts/pons-api-enrollment/core.mjs";
import { EnrollmentStore } from "../scripts/pons-api-enrollment/store.mjs";
import { startEnrollmentServer } from "../scripts/pons-api-enrollment/server.mjs";

// Public, deterministic test fixture. Never funded or used with CDP.
const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const address = account.address;
const key = "pons_live_test_only_abcdefghijklmnopqrstuvwxyz";
const login = (now = Date.now(), wallet = address) => `pons sign in\nConfirm this wallet is yours. No gas, no transaction.\napp:pons\norigin:https://ponsfamily.com\naction:wallet-session\nchain:4663\nwallet:${wallet.toLowerCase()}\nnonce:synthetic-nonce-123456\nissuedAt:${now}\nexpiresAt:${now + 120000}`;
const terms = (now = Date.now()) => `pons terms\nI accept the Pons Terms of Use and Privacy Policy, and confirm I am not in a restricted jurisdiction. No gas, no transaction.\ndocuments:/terms /privacy\nversion:${TERMS_VERSION}\napp:pons\norigin:https://ponsfamily.com\naction:legal-accept\nchain:4663\nwallet:${address.toLowerCase()}\nnonce:synthetic-terms-nonce\nissuedAt:${now}\nexpiresAt:${now + 120000}`;
const grantMessage = `Pons Launch API key authorization\nWallet: ${address}\nSynthetic test nonce: 12345678`;
const signingParams = message => [`0x${Buffer.from(message).toString("hex")}`, address];
const record = () => ({ id: "fixture", name: "ponsbot-api-reserve-fixture-1", address, status: "wallet_ready" });

describe("Pons-only enrollment policy", () => {
  it("uses valid CDP account names for every supported batch index", () => {
    for (let index = 1; index <= 20; index++) { const name = reserveAccountName("0123456789abcdef", index); expect(name.length).toBeLessThanOrEqual(36); expect(CDP_ACCOUNT_NAME.test(name)).toBe(true); }
    expect(CDP_ACCOUNT_NAME.test("ponsbot-api-reserve-0123456789abcdef-1")).toBe(false);
  });
  it("accepts a correctly scoped fresh login", () => expect(signatureKind(login(), address)).toBe("wallet-session"));
  it("recognizes only the exact reviewed terms version and scope", () => {
    expect(signatureKind(terms(), address)).toBe("legal-accept");
    for (const message of [terms().replace(TERMS_VERSION, "2027-01-01-v2"), terms().replace("action:legal-accept", "action:transfer"), terms().replace("chain:4663", "chain:1"), terms(Date.now() - 600000)]) expect(() => signatureKind(message, address)).toThrow();
  });
  it.each(["origin:https://evil.example", "chain:1", "action:transfer"])("rejects login scope mutation %s", text => expect(() => signatureKind(login().replace(/origin:https:\/\/ponsfamily\.com|chain:4663|action:wallet-session/, text), address)).toThrow());
  it("rejects expired and wrong-wallet messages", () => {
    expect(() => signatureKind(login(Date.now() - 600000), address)).toThrow();
    expect(() => signatureKind(login(), `0x${"22".repeat(20)}`)).toThrow();
  });
  it("requires exact observed grant and a fresh observation", () => {
    const grant = { ...observeGrant(grantMessage, address), approved: true };
    expect(signatureKind(grantMessage, address, grant)).toBe("api-key-grant");
    expect(() => signatureKind(grantMessage + " altered", address, grant)).toThrow();
    expect(() => signatureKind(grantMessage, address, grant, Date.now() + 200000)).toThrow();
    expect(() => signatureKind(grantMessage, address)).toThrow();
    expect(() => signatureKind(grantMessage, address, { ...grant, approved: false })).toThrow();
  });
  it("rejects generic and wrong-wallet grant observations", () => {
    expect(() => observeGrant("Please approve everything", address)).toThrow();
    expect(() => observeGrant(grantMessage, `0x${"22".repeat(20)}`)).toThrow();
  });
  it("decodes only bounded text for the selected wallet", () => {
    expect(personalMessage(signingParams(login()), address)).toContain("pons sign in");
    expect(() => personalMessage(["0xff", address], address)).toThrow();
    expect(() => personalMessage(["0x00", address], address)).toThrow();
    expect(() => personalMessage(["0x123", address], address)).toThrow();
    expect(() => personalMessage(["0x" + "61".repeat(5000), address], address)).toThrow();
    expect(() => personalMessage(signingParams(login()), `0x${"22".repeat(20)}`)).toThrow();
  });
  it("pins Pons configuration instead of inherited credentials", () => {
    const env = { NEXT_PUBLIC_CONVEX_URL: "https://brave-puffin-339.convex.cloud", CDP_API_KEY_ID: "local", CDP_API_KEY_SECRET: "local", CDP_WALLET_SECRET: "local", AUTOMATED_FEE_ADMIN_CDP_ACCOUNT_NAME: "witness", AUTOMATED_FEE_ADMIN_ADDRESS: address };
    expect(() => requirePonsEnvironment(env)).not.toThrow();
    expect(() => requirePonsEnvironment({ ...env, NEXT_PUBLIC_CONVEX_URL: "https://another.convex.cloud" })).toThrow();
    expect(() => requirePonsEnvironment({ ...env, CDP_API_KEY_SECRET: "", CDP_API_SECRET: "wrong-alias" })).toThrow();
  });
  it("validates counts and exact tokens", () => {
    expect(validateCount(1)).toBe(1); expect(validateCount(20)).toBe(20);
    for (const count of [0, 21, -1, 1.5, "1"]) expect(() => validateCount(count)).toThrow();
    expect(equalToken("abc", "abc")).toBe(true); expect(equalToken("abc", "ab")).toBe(false); expect(equalToken(null, "abc")).toBe(false);
  });
  it("binds captured keys, rejects overwrites, and never exposes them in inventory", () => {
    const saved = captureKey(record(), { wallet: address, key, id: "key-id" });
    expect(saved.status).toBe("key_captured");
    expect(captureKey(saved, { wallet: address, key }).apiKey).toBe(key);
    expect(() => captureKey(saved, { wallet: address, key: key + "other" })).toThrow();
    expect(() => captureKey(record(), { wallet: `0x${"22".repeat(20)}`, key })).toThrow();
    expect(() => captureKey({ ...record(), status: "assigned" }, { wallet: address, key })).toThrow();
    expect(JSON.stringify(publicInventory({ version: 1, wallets: [saved] }))).not.toContain(key);
  });
});

const cleanup = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()(); });
async function fixture(wallets = [record()]) {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  let stored = { version: 1, selectedId: null, wallets };
  const store = { read: async () => structuredClone(stored), write: vi.fn(async state => { stored = structuredClone(state); }), close: vi.fn(async () => {}) };
  const sign = vi.fn(async ({ message }) => ({ signature: await account.signMessage({ message }) }));
  const create = vi.fn(async ({ name }) => ({ name, address: `0x${"33".repeat(20)}` }));
  const get = vi.fn(async () => ({ address }));
  const client = { evm: { signMessage: sign, getOrCreateAccount: create, getAccount: get } };
  const running = await startEnrollmentServer({ store, cdp: async () => client, port, operatorToken: "operator", bridgeToken: "bridge" });
  cleanup.push(() => running.close());
  const call = async (route, body, token = "operator", origin) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, ...(origin ? { origin } : {}), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, value: await response.json() };
  };
  const bridge = (method, params = []) => call("/bridge", { method, params }, "bridge");
  const approveGrant = async () => { const state = (await call("/operator/state")).value; return call("/operator/approve-grant", { digest: state.pendingGrant?.digest }); };
  return { call, bridge, approveGrant, store, sign, create, get, client, stored: () => stored };
}

describe("local operator HTTP integration with mocked CDP", () => {
  it("requires explicit version-bound authorization before signing terms", async () => {
    const f = await fixture(); await f.call("/operator/select", { id: "fixture" });
    const params = signingParams(terms());
    expect((await f.bridge("personal_sign", params)).status).toBe(400); expect(f.sign).not.toHaveBeenCalled();
    expect((await f.call("/operator/authorize-terms", { version: "other", confirmAuthorized: true })).status).toBe(400);
    expect((await f.call("/operator/authorize-terms", { version: TERMS_VERSION, confirmAuthorized: true })).status).toBe(200);
    expect((await f.bridge("personal_sign", params)).status).toBe(200);
    expect(f.stored().termsAuthorization.version).toBe(TERMS_VERSION);
  });
  it("never creates, signs, or selects a wallet on startup", async () => {
    const f = await fixture(); expect(f.create).not.toHaveBeenCalled(); expect(f.sign).not.toHaveBeenCalled();
    expect((await f.bridge("selection")).value.result.active).toBe(false);
  });
  it("separates tokens and rejects cross-origin callers", async () => {
    const f = await fixture();
    expect((await f.call("/operator/state", null, "bridge")).status).toBe(401);
    expect((await f.call("/operator/state", null, "operator", "https://ponsfamily.com")).status).toBe(403);
    expect((await f.call("/bridge", { method: "selection" }, "bridge", "https://evil.example")).status).toBe(403);
  });
  it("rejects every financial and raw-signing method", async () => {
    const f = await fixture(); await f.call("/operator/select", { id: "fixture" });
    for (const method of ["eth_sendTransaction", "eth_sendRawTransaction", "eth_sign", "eth_signTypedData_v4", "wallet_sendCalls", "wallet_addEthereumChain"]) expect((await f.bridge(method)).status).toBe(400);
    expect(f.sign).not.toHaveBeenCalled();
  });
  it("completes enrollment, caches duplicate signing, encrypts via store, and stops signing", async () => {
    const f = await fixture(); await f.call("/operator/select", { id: "fixture" });
    expect((await f.bridge("captureKey", [{ wallet: address, key }])).status).toBe(400);
    const params = signingParams(login());
    expect((await f.bridge("personal_sign", params)).status).toBe(200);
    expect((await f.bridge("personal_sign", params)).status).toBe(200); expect(f.sign).toHaveBeenCalledTimes(1);
    await f.bridge("observeSession", [address]); await f.bridge("observeGrant", [grantMessage]);
    await f.approveGrant();
    expect((await f.bridge("personal_sign", signingParams(grantMessage))).status).toBe(200);
    expect((await f.bridge("captureKey", [{ wallet: address, key }])).value.result.stored).toBe(true);
    const state = (await f.call("/operator/state")).value;
    expect(state.active).toBe(false); expect(JSON.stringify(state)).not.toContain(key); expect(f.stored().wallets[0].apiKey).toBe(key);
    expect((await f.bridge("personal_sign", params)).status).toBe(400);
  });
  it("requires the actual Pons session and refuses a different CDP account", async () => {
    const f = await fixture(); await f.call("/operator/select", { id: "fixture" });
    expect((await f.bridge("observeSession", [`0x${"22".repeat(20)}`])).status).toBe(400);
    f.get.mockResolvedValue({ address: `0x${"22".repeat(20)}` });
    expect((await f.bridge("personal_sign", signingParams(login()))).status).toBe(400); expect(f.sign).not.toHaveBeenCalled();
  });
  it("waits for exact operator review without asking the user for a signature click", async () => {
    const f = await fixture(); await f.call("/operator/select", { id: "fixture" });
    await f.bridge("personal_sign", signingParams(login())); await f.bridge("observeSession", [address]); await f.bridge("observeGrant", [grantMessage]);
    const waiting = f.bridge("personal_sign", signingParams(grantMessage));
    await vi.waitFor(async () => expect((await f.call("/operator/state")).value.busy).toBe(true));
    expect(f.sign).toHaveBeenCalledTimes(1);
    expect((await f.call("/operator/approve-grant", { digest: "wrong" })).status).toBe(400);
    await f.approveGrant(); expect((await waiting).status).toBe(200); expect(f.sign).toHaveBeenCalledTimes(2);
  });
  it("can stop an authorization waiting for review without signing it", async () => {
    const f = await fixture(); await f.call("/operator/select", { id: "fixture" });
    await f.bridge("personal_sign", signingParams(login())); await f.bridge("observeSession", [address]); await f.bridge("observeGrant", [grantMessage]);
    const waiting = f.bridge("personal_sign", signingParams(grantMessage));
    await vi.waitFor(async () => expect((await f.call("/operator/state")).value.busy).toBe(true));
    expect((await f.call("/operator/stop", {})).status).toBe(200); expect((await waiting).status).toBe(409); expect(f.sign).toHaveBeenCalledTimes(1);
  });
  it("retains a resumable creation plan on provider errors without leaking diagnostics", async () => {
    const f = await fixture(); f.create.mockRejectedValue(new Error("SECRET_PROVIDER_DIAGNOSTIC"));
    const failed = await f.call("/operator/create", { count: 1 });
    expect(failed.status).toBe(502); expect(JSON.stringify(failed)).not.toContain("SECRET_PROVIDER_DIAGNOSTIC");
    const name = f.stored().wallets.find(wallet => wallet.status === "planned").name;
    f.create.mockResolvedValue({ address: `0x${"33".repeat(20)}` }); await f.call("/operator/resume", {});
    expect(f.create.mock.calls[1][0].name).toBe(name);
    expect(CDP_ACCOUNT_NAME.test(name)).toBe(true);
  });
  it("corrects a legacy invalid-length plan only after a definitive account-not-found response", async () => {
    const name = "ponsbot-api-reserve-0123456789abcdef-1";
    const f = await fixture([{ ...record(), address: undefined, status: "planned", name }]);
    f.get.mockRejectedValueOnce(Object.assign(new Error("not found"), { statusCode: 404 }));
    expect((await f.call("/operator/resume", {})).status).toBe(200);
    expect(f.get).toHaveBeenCalledWith({ name });
    expect(f.create).toHaveBeenCalledWith({ name: "pons-api-0123456789abcdef-1" });
    expect(f.stored().wallets[0].previousPlannedName).toBe(name);
    expect(f.stored().wallets[0].status).toBe("wallet_ready");
  });
  it("never changes a legacy identity when existence checking fails ambiguously", async () => {
    const name = "ponsbot-api-reserve-0123456789abcdef-1";
    const f = await fixture([{ ...record(), address: undefined, status: "planned", name }]);
    f.get.mockRejectedValueOnce(Object.assign(new Error("upstream unavailable"), { statusCode: 503 }));
    expect((await f.call("/operator/resume", {})).status).toBe(502);
    expect(f.create).not.toHaveBeenCalled(); expect(f.stored().wallets[0].name).toBe(name);
  });
  it("recovers an existing legacy account instead of generating another identity", async () => {
    const name = "ponsbot-api-reserve-0123456789abcdef-1";
    const f = await fixture([{ ...record(), address: undefined, status: "planned", name }]);
    expect((await f.call("/operator/resume", {})).status).toBe(200);
    expect(f.create).not.toHaveBeenCalled(); expect(f.stored().wallets[0].name).toBe(name);
    expect(f.stored().wallets[0].address).toBe(address);
  });
  it("keeps capture retryable if encrypted persistence fails", async () => {
    const f = await fixture(); await f.call("/operator/select", { id: "fixture" });
    await f.bridge("personal_sign", signingParams(login())); await f.bridge("observeSession", [address]); await f.bridge("observeGrant", [grantMessage]); await f.approveGrant(); await f.bridge("personal_sign", signingParams(grantMessage));
    f.store.write.mockRejectedValueOnce(new Error("DISK_SECRET"));
    expect((await f.bridge("captureKey", [{ wallet: address, key }])).status).toBe(500);
    expect((await f.bridge("captureKey", [{ wallet: address, key }])).status).toBe(200);
  });
});

describe("encrypted inventory", () => {
  it("writes only protected data and prevents concurrent writers", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "pons-enrollment-test-")); cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const protect = async (value, decrypt) => decrypt ? Buffer.from(value.slice(7), "base64").toString() : "SEALED:" + Buffer.from(value).toString("base64");
    const store = new EnrollmentStore(directory, protect); await store.lock(); cleanup.push(() => store.close());
    await expect(new EnrollmentStore(directory, protect).lock()).rejects.toThrow("locked");
    const state = { version: 1, wallets: [captureKey(record(), { wallet: address, key })] }; await store.write(state);
    expect(await readFile(store.file, "utf8")).not.toContain(key); expect(await store.read()).toEqual(state);
  });
  it("serializes concurrent encrypted checkpoints without racing their temporary files", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "pons-enrollment-test-")); cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const protect = async (value, decrypt) => decrypt ? Buffer.from(value.slice(7), "base64").toString() : "SEALED:" + Buffer.from(value).toString("base64");
    const store = new EnrollmentStore(directory, protect); await store.lock(); cleanup.push(() => store.close());
    await Promise.all([store.write({ version: 1, wallets: [], checkpoint: 1 }), store.write({ version: 1, wallets: [], checkpoint: 2 })]);
    expect((await store.read()).checkpoint).toBe(2);
  });
});

describe("Edge page/provider integration simulation", () => {
  async function browser(bridge, fetcher, ethereum) {
    const handlers = new Map(), announced = [], warnings = [];
    const window = {
      addEventListener(name, fn) { const values = handlers.get(name) || []; values.push(fn); handlers.set(name, values); },
      dispatchEvent(event) { if (event.type === "eip6963:announceProvider") announced.push(event.detail); for (const fn of handlers.get(event.type) || []) fn(event); },
      postMessage(data) {
        if (data.channel !== "ponsbot-enrollment-request") return;
        Promise.resolve(bridge(data.request.method, data.request.params)).then(response => {
          const value = response.value;
          for (const fn of handlers.get("message") || []) fn({ source: window, origin: "https://ponsfamily.com", data: { channel: "ponsbot-enrollment-response", id: data.id, ...(response.status === 200 ? { result: value.result } : { error: value.error }) } });
        });
      },
      fetch: fetcher, ...(ethereum ? { ethereum } : {})
    };
    window.top = window;
    const context = { window, location: { origin: "https://ponsfamily.com", pathname: "/profile/api-keys", href: "https://ponsfamily.com/profile/api-keys" }, crypto: { randomUUID }, Request, URL,
      CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
      setTimeout: () => 1, clearTimeout: () => {}, console: { warn: value => warnings.push(value) } };
    vm.runInNewContext(await readFile(new URL("../tools/pons-api-enrollment-edge/provider.js", import.meta.url), "utf8"), context);
    return { window, provider: announced[0].provider, warnings };
  }
  it("uses normal website responses to sign and capture, without creating hidden requests", async () => {
    const f = await fixture(); await f.call("/operator/select", { id: "fixture" });
    const upstream = vi.fn(async input => new Response(JSON.stringify(input === "/api/session" ? {} : input === "/api/launch-keys/challenge" ? { message: grantMessage } : { key, id: "fixture-key" }), { status: 200, headers: { "content-type": "application/json" } }));
    const browser = await browserFixture(f, upstream);
    expect(await browser.provider.request({ method: "eth_requestAccounts" })).toEqual([address]);
    await browser.provider.request({ method: "personal_sign", params: signingParams(login()) });
    await browser.window.fetch("/api/session", { method: "POST", body: JSON.stringify({ wallet: address }) });
    await browser.window.fetch("/api/launch-keys/challenge", { method: "POST" });
    await f.approveGrant();
    await browser.provider.request({ method: "personal_sign", params: signingParams(grantMessage) });
    await browser.window.fetch("/api/launch-keys", { method: "POST" });
    expect(f.stored().wallets[0].apiKey).toBe(key); expect(browser.warnings).toEqual([]);
    expect(upstream.mock.calls.map(call => call[0])).toEqual(["/api/session", "/api/launch-keys/challenge", "/api/launch-keys"]);
  });
  async function browserFixture(f, fetcher) { return browser(f.bridge, fetcher); }
  it("rejects transactions before contacting the local signer and preserves another browser wallet", async () => {
    const bridge = vi.fn(async () => ({ status: 200, value: { result: { active: false } } }));
    const existing = { name: "Existing wallet" };
    const b = await browser(bridge, async () => new Response("{}"), existing);
    expect(b.window.ethereum).toBe(existing);
    await expect(b.provider.request({ method: "eth_sendTransaction", params: [{}] })).rejects.toThrow("disabled");
    expect(bridge.mock.calls.every(call => call[0] === "selection")).toBe(true);
  });
  it("does not suppress the normal key response if private capture fails", async () => {
    const b = await browser(async method => ({ status: method === "captureKey" ? 500 : 200, value: method === "captureKey" ? { error: "Disk unavailable" } : { result: {} } }), async () => new Response(JSON.stringify({ key })));
    const response = await b.window.fetch("/api/launch-keys", { method: "POST" });
    expect((await response.json()).key).toBe(key); expect(b.warnings).toHaveLength(1); expect(b.warnings[0]).not.toContain(key);
  });
  it("ships an Edge-compatible manifest with only loopback network access and top-frame Pons scripts", async () => {
    const manifest = JSON.parse(await readFile(new URL("../tools/pons-api-enrollment-edge/manifest.json", import.meta.url), "utf8"));
    expect(manifest.manifest_version).toBe(3); expect(manifest.name).toContain("Edge");
    expect(manifest.permissions).toEqual(["storage"]);
    expect(manifest.host_permissions).toEqual(["http://127.0.0.1:38473/*"]);
    for (const script of manifest.content_scripts) { expect(script.matches).toEqual(["https://ponsfamily.com/*"]); expect(script.all_frames).toBe(false); }
  });
});
