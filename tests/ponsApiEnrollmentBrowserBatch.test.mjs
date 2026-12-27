import { afterEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { createServer } from "node:net";
import { startEnrollmentServer } from "../scripts/pons-api-enrollment/server.mjs";

const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const address = account.address;
const key = "pons_live_browser_batch_test_abcdefghijklmnopqrstuvwxyz";
const cleanup = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()(); });
const approval = { confirmAuthorized: true, target: 200, oneWalletPerDistinctXUser: true, legalTermsVersion: "2026-07-16-v1", keyTermsVersion: "2026-10-07" };
function login() { const now = Date.now(); return `pons sign in\nConfirm this wallet is yours. No gas, no transaction.\napp:pons\norigin:https://ponsfamily.com\naction:wallet-session\nchain:4663\nwallet:${address.toLowerCase()}\nnonce:test-login-nonce\nissuedAt:${now}\nexpiresAt:${now + 120_000}`; }
function grant() { const now = Date.now(); return ["ponsfamily.com wants you to sign in with your Ethereum account:", address, "", "Unlock Pons launch API key management for this wallet for 24 hours: list, show, create and revoke its key without signing again. Signing accepts the Pons terms, version 2026-10-07 (https://ponsfamily.com/terms).", "", "URI: https://ponsfamily.com", "Version: 1", "Chain ID: 4663", "Nonce: test-grant-nonce", `Issued At: ${new Date(now).toISOString()}`, `Expiration Time: ${new Date(now + 120_000).toISOString()}`].join("\n"); }
async function fixture(options = {}) {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const wallets = Array.from({ length: options.walletCount ?? 200 }, (_, index) => ({ id: `w${index}`, name: `ponsbot-api-0123456789abcdef-${index % 20 + 1}`,
    address: index ? `0x${(index + 1).toString(16).padStart(40, "0")}` : address, status: index ? "key_captured" : "wallet_ready",
    ...(index ? { apiKey: key, apiVerifiedAt: new Date().toISOString(), ...(options.publishReserve ? { productionImportedAt: new Date().toISOString() } : {}) } : options.rejectUsername ? {} : { profilePreparedAt: new Date().toISOString() }) }));
  let stored = { version: 1, selectedId: null, wallets, termsAuthorization: { version: "2026-07-16-v1" } };
  const store = { read: async () => structuredClone(stored), write: vi.fn(async value => { stored = structuredClone(value); }), close: async () => {} };
  const sign = vi.fn(async ({ message }) => ({ signature: await account.signMessage({ message }) }));
  const create = vi.fn(async () => { expect(stored.wallets[0].status).toBe("planned"); return { address }; });
  const client = { evm: { getAccount: async () => ({ address }), signMessage: sign, getOrCreateAccount: create } };
  let requests = 0;
  const apiFetcher = vi.fn(async () => new Response(JSON.stringify({ wallet: options.wrongWallet ? wallets[1].address : address }), { status: options.failOnce && requests++ === 0 ? 503 : options.status ?? 200 }));
  const batchPrepare = vi.fn(async ({ record, save }) => {
    if (!record.profileUsernameCandidate || options.rejectBothUsernames) throw Object.assign(new Error("Pons rejected this generated reserve username."), { code: "PONS_RESERVE_USERNAME_REJECTED" });
    record.profilePreparedAt = new Date().toISOString(); await save(record);
  });
  const running = await startEnrollmentServer({ store, cdp: async () => client, port, operatorToken: "operator", bridgeToken: "bridge", apiFetcher, batchPrepare, batchDelayMs: 1, retryBaseMs: 10, publishReserve: options.publishReserve });
  cleanup.push(() => running.close());
  async function call(route, body, token = "operator") {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, value: await response.json() };
  }
  const bridge = (method, params = []) => call("/bridge", { method, params }, "bridge");
  const state = async () => (await call("/operator/state")).value;
  async function start() { expect((await call("/operator/batch/start", approval)).status).toBe(200); await vi.waitFor(async () => expect((await state()).autoBatch.phase).toBe("browser")); }
  async function startPipeline(target = options.walletCount || 200) { expect((await call("/operator/pipeline/start", { ...approval, target, publish: Boolean(options.publishReserve) })).status).toBe(200); await vi.waitFor(async () => expect((await state()).autoBatch.phase).toBe("browser")); }
  async function signedSession() {
    const params = message => [`0x${Buffer.from(message).toString("hex")}`, address];
    expect((await bridge("personal_sign", params(login()))).status).toBe(200);
    expect((await bridge("observeSession", [address])).status).toBe(200);
    const message = grant(); expect((await bridge("observeGrant", [message])).status).toBe(200);
    expect((await bridge("personal_sign", params(message))).status).toBe(200);
  }
  return { call, bridge, state, start, startPipeline, signedSession, apiFetcher, batchPrepare, sign, create, stored: () => stored };
}

describe("user-authorized normal-browser batch", () => {
  it("does not auto-start from stored authorization", async () => {
    const f = await fixture(); expect((await f.state()).autoBatch.running).toBe(false); expect(f.sign).not.toHaveBeenCalled();
  });
  it("requires exact versions, fixed target, and distinct-user authorization", async () => {
    const f = await fixture();
    for (const change of [{ target: 201 }, { oneWalletPerDistinctXUser: false }, { keyTermsVersion: "changed" }, { confirmAuthorized: false }]) expect((await f.call("/operator/batch/start", { ...approval, ...change })).status).toBe(400);
    expect(f.sign).not.toHaveBeenCalled();
  });
  it("allows only the exact known grant after a matching signed session", async () => {
    const f = await fixture(); await f.start(); await f.signedSession(); expect(f.sign).toHaveBeenCalledTimes(2);
    expect((await f.state()).pendingGrant).toBeNull();
  });
  it("pauses on changed grant text rather than broadening signing", async () => {
    const f = await fixture(); await f.start(); expect((await f.bridge("observeGrant", [grant().replace("version 2026-10-07", "version 2027-01-01")])).status).toBe(400);
    expect((await f.state()).autoBatch.phase).toBe("paused"); expect(f.sign).not.toHaveBeenCalled();
  });
  it("journals one browser create attempt and refuses a second", async () => {
    const f = await fixture(); await f.start(); expect((await f.bridge("batchBeforeCreate", [address])).status).toBe(400);
    await f.signedSession(); expect((await f.bridge("batchBeforeCreate", [address])).status).toBe(200);
    expect(f.stored().wallets[0].browserKeyCreationRequestedAt).toBeTruthy();
    expect((await f.bridge("batchBeforeCreate", [address])).status).toBe(400); expect((await f.state()).autoBatch.phase).toBe("paused");
  });
  it("journals a neutral alternate username without replacing the wallet", async () => {
    const f = await fixture({ rejectUsername: true }); await f.start();
    expect(f.batchPrepare).toHaveBeenCalledTimes(2); expect(f.stored().wallets[0].address).toBe(address);
    expect(f.stored().wallets[0].profileUsernameCandidate).toBe(`pbw_${address.slice(-12).toLowerCase()}`);
  });
  it("stops if both normal username candidates are refused", async () => {
    const f = await fixture({ rejectUsername: true, rejectBothUsernames: true }); await f.call("/operator/batch/start", approval);
    await vi.waitFor(async () => expect((await f.state()).autoBatch.phase).toBe("paused"));
    expect(f.batchPrepare).toHaveBeenCalledTimes(2); expect(f.stored().wallets[0].address).toBe(address);
  });
  it("requires key capture and a matching lock before verifying and completing", async () => {
    const f = await fixture(); await f.start(); expect((await f.bridge("batchLocked", [address])).status).toBe(400);
    await f.signedSession(); await f.bridge("batchBeforeCreate", [address]);
    expect((await f.bridge("captureKey", [{ wallet: address, key }])).status).toBe(200);
    expect((await f.state()).autoBatch.phase).toBe("captured"); expect(f.apiFetcher).not.toHaveBeenCalled();
    expect((await f.bridge("batchLocked", [`0x${"99".repeat(20)}`])).status).toBe(400);
    expect((await f.bridge("batchLocked", [address])).status).toBe(200);
    await vi.waitFor(async () => expect((await f.state()).autoBatch.phase).toBe("complete"));
    expect((await f.state()).autoBatch.verified).toBe(200); expect(f.stored().wallets[0].apiVerifiedAt).toBeTruthy();
    expect(f.apiFetcher.mock.calls[0][0]).toBe("https://launchapi.ponsfamily.com/v1/account/limits");
    expect(JSON.stringify(await f.state())).not.toContain(key);
  });
  it.each([{ status: 403 }, { status: 429 }, { wrongWallet: true }])("stops on failed verification without advancing or launching", async options => {
    const f = await fixture(options); await f.start(); await f.signedSession(); await f.bridge("captureKey", [{ wallet: address, key }]); await f.bridge("batchLocked", [address]);
    await vi.waitFor(async () => expect((await f.state()).autoBatch.phase).toBe("paused"));
    expect(f.apiFetcher).toHaveBeenCalledTimes(1); expect(f.stored().wallets[0].apiVerifiedAt).toBeUndefined();
    expect(f.apiFetcher.mock.calls.every(call => call[0].endsWith("/account/limits"))).toBe(true);
  });
});

describe("fully automated reserve pipeline", () => {
  it("waits only for a Cloudflare challenge and resumes the same wallet without an operator click", async () => {
    const f = await fixture(); await f.startPipeline();
    expect((await f.bridge("batchChallenge", [address, true])).status).toBe(200);
    expect((await f.state()).autoBatch.phase).toBe("cloudflare");
    expect((await f.state()).autoBatch.running).toBe(true);
    expect((await f.bridge("batchChallenge", [address, false])).status).toBe(200);
    expect((await f.state()).autoBatch.phase).toBe("browser");
    await f.signedSession(); expect(f.sign).toHaveBeenCalledTimes(2);
    expect(f.stored().selectedId).toBe("w0");
  });
  it("rejects a challenge notification for another wallet", async () => {
    const f = await fixture(); await f.startPipeline();
    expect((await f.bridge("batchChallenge", [`0x${"99".repeat(20)}`, true])).status).toBe(400);
    expect((await f.state()).autoBatch.phase).toBe("browser");
  });
  it("journals missing wallet identities and provisions them automatically", async () => {
    const f = await fixture({ walletCount: 0 }); await f.startPipeline(1);
    expect(f.create).toHaveBeenCalledTimes(1); expect(f.stored().wallets).toHaveLength(1);
    expect(f.stored().wallets[0].name).toMatch(/^ponsbot-api-[a-f0-9]{16}-1$/);
    expect(f.stored().wallets[0].address).toBe(address);
  });
  it("automatically retries a transient account check without rotating or creating another key", async () => {
    const f = await fixture({ failOnce: true }); await f.startPipeline(); await f.signedSession();
    await f.bridge("batchBeforeCreate", [address]); await f.bridge("captureKey", [{ wallet: address, key }]); await f.bridge("batchLocked", [address]);
    await vi.waitFor(async () => expect((await f.state()).autoBatch.phase).toBe("complete"));
    expect(f.apiFetcher).toHaveBeenCalledTimes(2); expect(f.create).not.toHaveBeenCalled();
    expect(f.apiFetcher.mock.calls.every(([, init]) => init.headers.authorization === `Bearer ${key}`)).toBe(true);
  });
  it("automatically imports the verified reserve and journals completion", async () => {
    const publishReserve = vi.fn(async () => ({ imported: true }));
    const f = await fixture({ publishReserve }); await f.startPipeline(); await f.signedSession();
    await f.bridge("captureKey", [{ wallet: address, key }]); await f.bridge("batchLocked", [address]);
    await vi.waitFor(async () => expect((await f.state()).autoBatch.phase).toBe("complete"));
    expect(publishReserve).toHaveBeenCalledTimes(1);
    expect(f.stored().wallets[0].productionImportedAt).toBeTruthy();
    expect((await f.state()).autoBatch.imported).toBe(200);
    expect(JSON.stringify(await f.state())).not.toContain(key);
  });
  it("stops rather than importing a key for the wrong wallet", async () => {
    const publishReserve = vi.fn(); const f = await fixture({ publishReserve, wrongWallet: true });
    await f.startPipeline(); await f.signedSession(); await f.bridge("captureKey", [{ wallet: address, key }]); await f.bridge("batchLocked", [address]);
    await vi.waitFor(async () => expect((await f.state()).autoBatch.phase).toBe("failed"));
    expect(publishReserve).not.toHaveBeenCalled(); expect(f.apiFetcher).toHaveBeenCalledTimes(1);
  });
  it("blocks manual wallet replacement while the pipeline is active", async () => {
    const f = await fixture(); await f.startPipeline();
    expect((await f.call("/operator/select", { id: "w0" })).status).toBe(400);
    expect((await f.call("/operator/create", { count: 1 })).status).toBe(400);
    expect(f.create).not.toHaveBeenCalled();
  });
  it("does not treat an unsafe request as a CAPTCHA or a retryable failure", async () => {
    const f = await fixture(); await f.startPipeline();
    await f.bridge("batchFault", [address, { kind: "unsafe" }]);
    expect((await f.state()).autoBatch.phase).toBe("failed"); expect(f.sign).not.toHaveBeenCalled();
  });
  it("recovers an uncertain key without enabling another creation", async () => {
    const f = await fixture(); await f.startPipeline(); await f.signedSession(); await f.bridge("batchBeforeCreate", [address]);
    await f.bridge("batchFault", [address, { kind: "network" }]);
    expect((await f.bridge("selection")).value.result.recoverKey).toBe(true);
    expect((await f.bridge("batchBeforeCreate", [address])).status).toBe(400);
    expect(f.create).not.toHaveBeenCalled();
  });
  it("does not journal a key submission merely because the normal form is about to run Cloudflare", async () => {
    const f = await fixture(); await f.startPipeline(); await f.signedSession();
    expect((await f.bridge("batchCanCreate", [address])).status).toBe(200);
    expect(f.stored().wallets[0].browserKeyCreationRequestedAt).toBeUndefined();
    await f.bridge("batchChallenge", [address, true]); await f.bridge("batchChallenge", [address, false]);
    expect((await f.bridge("batchBeforeCreate", [address])).status).toBe(200);
    expect(f.stored().wallets[0].browserKeyCreationRequestedAt).toBeTruthy();
  });
  it("honors a saved provider cooldown when the pipeline is explicitly restarted", async () => {
    const f = await fixture(); await f.startPipeline();
    await f.bridge("batchFault", [address, { kind: "http", status: 429, retryAfter: "60" }]);
    const retryAt = (await f.state()).autoBatch.retryAt;
    expect(f.stored().pipelineCooldown.retryAt).toBe(retryAt);
    await f.call("/operator/stop", {});
    expect((await f.call("/operator/pipeline/start", { ...approval, publish: false })).status).toBe(200);
    expect((await f.state()).autoBatch.phase).toBe("cooldown");
    expect((await f.state()).autoBatch.retryAt).toBe(retryAt);
    expect(f.create).not.toHaveBeenCalled();
  });
  it("distinguishes a definite HTTP 429 rejection from an unknown key outcome", async () => {
    const f = await fixture(); await f.startPipeline(); await f.signedSession(); await f.bridge("batchBeforeCreate", [address]);
    await f.bridge("batchFault", [address, { kind: "http", status: 429, retryAfter: "60" }]);
    expect(f.stored().wallets[0].browserKeyCreationRequestedAt).toBeUndefined();
    expect(f.stored().wallets[0].browserKeyCreationRejectedAt).toBeTruthy();
    expect((await f.state()).autoBatch.phase).toBe("cooldown");
  });
  it("retries an uncertain production import idempotently without recapturing or replacing its key", async () => {
    const publishReserve = vi.fn().mockRejectedValueOnce(Object.assign(Error("timeout"), { retryable: true })).mockResolvedValue({ imported: true });
    const f = await fixture({ publishReserve }); await f.startPipeline(); await f.signedSession();
    await f.bridge("captureKey", [{ wallet: address, key }]); await f.bridge("batchLocked", [address]);
    await vi.waitFor(async () => expect((await f.state()).autoBatch.phase).toBe("complete"));
    expect(publishReserve).toHaveBeenCalledTimes(2); expect(f.apiFetcher).toHaveBeenCalledTimes(1);
    expect(publishReserve.mock.calls.every(([record]) => record.address === address && record.apiKey === key)).toBe(true);
  });
});
