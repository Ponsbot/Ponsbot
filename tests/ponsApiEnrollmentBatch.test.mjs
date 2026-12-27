import { describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { enrollReserve, validateKeyChallenge, KEY_TERMS_VERSION } from "../scripts/pons-api-enrollment/enroll.mjs";

const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const clock = Date.now();
const statement = "Unlock Pons launch API key management for this wallet for 24 hours: list, show, create and revoke its key without signing again. Signing accepts the Pons terms, version 2026-10-07 (https://ponsfamily.com/terms).";
const challenge = () => ({ nonce: "test_nonce_12345", message: ["ponsfamily.com wants you to sign in with your Ethereum account:", account.address, "", statement, "", "URI: https://ponsfamily.com", "Version: 1", "Chain ID: 4663", "Nonce: test_nonce_12345", `Issued At: ${new Date(clock).toISOString()}`, `Expiration Time: ${new Date(clock + 300_000).toISOString()}`].join("\n") });
const authorization = { keyTermsVersion: KEY_TERMS_VERSION, legalTermsVersion: "2026-07-16-v1", oneWalletPerDistinctXUser: true };
function setup(overrides = {}) {
  const calls = [], saves = []; let accepted = false;
  const record = { name: "ponsbot-api-1234567890abcdef-1", address: account.address, status: "wallet_ready", ...overrides.record };
  const cdp = { evm: { getAccount: vi.fn(async () => ({ address: overrides.cdpAddress ?? account.address })), signMessage: vi.fn(async ({ message }) => ({ signature: await account.signMessage({ message }) })) } };
  const fetcher = vi.fn(async (url, options = {}) => {
    const route = new URL(url).pathname, method = options.method ?? "GET", body = typeof options.body === "string" ? JSON.parse(options.body) : options.body;
    calls.push({ route, method, body, cookie: new Headers(options.headers).get("cookie"), redirect: options.redirect });
    const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });
    if (route === "/api/legal/acceptance") { if (method === "POST") accepted = true; return json({ accepted, blocked: overrides.blocked ?? false, signing: true, version: overrides.legalVersion ?? "2026-07-16-v1" }); }
    if (route === "/api/profile/username") return json({ available: true });
    if (route === "/api/profile/nonce") return json({ authorization: { origin: "https://ponsfamily.com", nonce: "test_nonce_12345", issuedAtMs: clock, expiresAtMs: clock + 300_000 } });
    if (route === "/api/profile/identity") return json({ identity: { username: body.get("username") } });
    if (route === "/api/session") return json({ wallet: overrides.sessionAddress ?? account.address }, 200, method === "POST" ? { "set-cookie": "pons-test=walletsession; Path=/; Secure; HttpOnly" } : {});
    if (route === "/api/launch-keys/challenge") return json(overrides.challenge ?? challenge());
    if (route === "/api/launch-keys/grant") return json({ ok: true });
    if (route === "/api/launch-keys" && method === "GET") return overrides.listStatus ? json({ error: "verification required" }, overrides.listStatus) : json({ keys: overrides.existingKeys ?? [{ id: "test_key_id", revealable: true }] });
    if (route === "/api/launch-keys" && method === "POST") return overrides.createStatus ? json({ error: "verification required" }, overrides.createStatus) : json({ key: `pons_live_${"a".repeat(24)}`, id: "test_key_id" });
    if (route === "/api/launch-keys/test_key_id/secret") return json({ key: `pons_live_${"a".repeat(24)}` });
    throw new Error("Unexpected test endpoint");
  });
  const save = vi.fn(async value => { saves.push(structuredClone(value)); });
  const run = () => enrollReserve({ record, cdp, fetcher, save, authorization: overrides.authorization ?? authorization, now: () => clock, prepareOnly: overrides.prepareOnly ?? false });
  return { record, calls, saves, cdp, fetcher, save, run };
}

describe("exact reserve API authorization", () => {
  it("accepts only the reviewed wallet-bound template", () => expect(validateKeyChallenge(challenge(), account.address, clock)).toBe(challenge().message));
  it.each(["Chain ID: 4663", statement, "URI: https://ponsfamily.com", account.address])("rejects changes to %s", value => {
    const changed = challenge(); changed.message = changed.message.replace(value, "something else");
    expect(() => validateKeyChallenge(changed, account.address, clock)).toThrow();
  });
  it("rejects expired authorizations", () => expect(() => validateKeyChallenge(challenge(), account.address, clock + 400_000)).toThrow());
});

describe("sequential reserve enrollment", () => {
  it("uses separate signed sessions, captures before returning, and locks afterward", async () => {
    const test = setup(); const captured = await test.run();
    expect(captured.status).toBe("key_captured"); expect(test.saves.at(-1).apiKey).toBe(captured.apiKey);
    expect(test.calls.find(call => call.route === "/api/launch-keys/challenge").cookie).toBe("pons-test=walletsession");
    expect(test.calls.every(call => call.redirect === "error")).toBe(true);
    expect(test.calls.slice(-2).map(call => [call.route, call.method])).toEqual([["/api/launch-keys/grant", "DELETE"], ["/api/session", "DELETE"]]);
    expect(test.calls.some(call => /launches|revoke/.test(call.route))).toBe(false);
  });
  it("requires explicit distinct-user and exact-version authorization", async () => {
    const test = setup({ authorization: { ...authorization, oneWalletPerDistinctXUser: false } });
    await expect(test.run()).rejects.toThrow("authorization"); expect(test.fetcher).not.toHaveBeenCalled();
  });
  it("rejects another CDP account before making website requests", async () => {
    const test = setup({ cdpAddress: `0x${"22".repeat(20)}` }); await expect(test.run()).rejects.toThrow("identity"); expect(test.fetcher).not.toHaveBeenCalled();
  });
  it.each([{ blocked: true }, { legalVersion: "changed-version" }])("stops for screening or changed terms", async override => {
    const test = setup(override); await expect(test.run()).rejects.toThrow("review"); expect(test.cdp.evm.signMessage).not.toHaveBeenCalled();
  });
  it("rejects a mismatched website session before requesting key permissions", async () => {
    const test = setup({ sessionAddress: `0x${"22".repeat(20)}` }); await expect(test.run()).rejects.toThrow("session identity");
    expect(test.calls.some(call => call.route.endsWith("/challenge"))).toBe(false);
  });
  it.each([403, 429, 451])("pauses instead of evading HTTP %i", async listStatus => {
    const test = setup({ listStatus }); await expect(test.run()).rejects.toThrow(`HTTP ${listStatus}`);
    expect(test.calls.filter(call => call.route === "/api/launch-keys" && call.method === "POST")).toHaveLength(0);
    expect(test.saves.at(-1).apiKey).toBeUndefined();
  });
  it("does not resubmit an uncertain creation", async () => {
    const test = setup({ existingKeys: [], record: { keyCreationRequestedAt: new Date(clock - 1_000).toISOString(), profilePreparedAt: new Date(clock - 1_000).toISOString() } });
    await expect(test.run()).rejects.toThrow("uncertain outcome"); expect(test.calls.some(call => call.route === "/api/launch-keys" && call.method === "POST")).toBe(false);
  });
  it("recovers the same existing key without creating or revoking one", async () => {
    const test = setup({ existingKeys: [{ id: "test_key_id", revealable: true }], record: { keyCreationRequestedAt: new Date(clock - 1_000).toISOString() } });
    expect((await test.run()).status).toBe("key_captured"); expect(test.calls.some(call => call.route === "/api/launch-keys" && call.method === "POST")).toBe(false);
  });
  it("does not send a key creation request without browser verification", async () => {
    const test = setup({ existingKeys: [] }); await expect(test.run()).rejects.toThrow("Browser verification required");
    expect(test.calls.some(call => call.route === "/api/launch-keys" && call.method === "POST")).toBe(false);
  });
  it("can prepare only a profile without creating a session or key", async () => {
    const test = setup({ prepareOnly: true }); const result = await test.run(); expect(result.profilePreparedAt).toBeTruthy();
    expect(test.calls.some(call => /launch-keys|session/.test(call.route))).toBe(false);
  });
});
