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
  const wallets = Array.from({ length: 200 }, (_, index) => ({ id: `w${index}`, name: `ponsbot-api-0123456789abcdef-${index % 20 + 1}`,
    address: index ? `0x${(index + 1).toString(16).padStart(40, "0")}` : address, status: index ? "key_captured" : "wallet_ready",
    ...(index ? { apiKey: key, apiVerifiedAt: new Date().toISOString() } : options.rejectUsername ? {} : { profilePreparedAt: new Date().toISOString() }) }));
  let stored = { version: 1, selectedId: null, wallets, termsAuthorization: { version: "2026-07-16-v1" } };
  const store = { read: async () => structuredClone(stored), write: vi.fn(async value => { stored = structuredClone(value); }), close: async () => {} };
  const sign = vi.fn(async ({ message }) => ({ signature: await account.signMessage({ message }) }));
  const client = { evm: { getAccount: async () => ({ address }), signMessage: sign } };
  const apiFetcher = vi.fn(async () => new Response(JSON.stringify({ wallet: options.wrongWallet ? wallets[1].address : address }), { status: options.status ?? 200 }));
  const batchPrepare = vi.fn(async ({ record, save }) => {
    if (!record.profileUsernameCandidate || options.rejectBothUsernames) throw Object.assign(new Error("Pons rejected this generated reserve username."), { code: "PONS_RESERVE_USERNAME_REJECTED" });
    record.profilePreparedAt = new Date().toISOString(); await save(record);
  });
  const running = await startEnrollmentServer({ store, cdp: async () => client, port, operatorToken: "operator", bridgeToken: "bridge", apiFetcher, batchPrepare, batchDelayMs: 1 });
  cleanup.push(() => running.close());
  async function call(route, body, token = "operator") {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, value: await response.json() };
  }
  const bridge = (method, params = []) => call("/bridge", { method, params }, "bridge");
  const state = async () => (await call("/operator/state")).value;
  async function start() { expect((await call("/operator/batch/start", approval)).status).toBe(200); await vi.waitFor(async () => expect((await state()).autoBatch.phase).toBe("browser")); }
  async function signedSession() {
    const params = message => [`0x${Buffer.from(message).toString("hex")}`, address];
    expect((await bridge("personal_sign", params(login()))).status).toBe(200);
    expect((await bridge("observeSession", [address])).status).toBe(200);
    const message = grant(); expect((await bridge("observeGrant", [message])).status).toBe(200);
    expect((await bridge("personal_sign", params(message))).status).toBe(200);
  }
  return { call, bridge, state, start, signedSession, apiFetcher, batchPrepare, sign, stored: () => stored };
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
