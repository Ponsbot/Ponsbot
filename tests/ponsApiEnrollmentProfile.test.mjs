import { describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { prepareReserveProfile, reserveUsername, alternateReserveUsername } from "../scripts/pons-api-enrollment/profile.mjs";

const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const record = { name: "pons-api-0123456789abcdef-1", address: account.address, status: "wallet_ready" };
function fixture() {
  const authorization = { origin: "https://ponsfamily.com", nonce: "synthetic-nonce-for-profile", issuedAtMs: Date.now(), expiresAtMs: Date.now() + 120000 };
  const sign = vi.fn(async ({ message }) => ({ signature: await account.signMessage({ message }) }));
  const fetcher = vi.fn(async (url, options) => {
    const route = new URL(url).pathname;
    const body = route === "/api/legal/acceptance" ? { accepted: true, blocked: false, version: "2026-07-16-v1" }
      : route === "/api/profile/username" ? { available: true }
      : route === "/api/profile/nonce" ? { authorization }
      : { identity: { username: options.body.get("username") } };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  return { authorization, sign, fetcher, cdp: { evm: { getAccount: async () => account, signMessage: sign } } };
}
describe("restricted first-time Pons reserve profile", () => {
  it("creates only a wallet-derived 20-character username, without transactions or personal metadata", async () => {
    const f = fixture(); expect(reserveUsername(account.address)).toHaveLength(20);
    const result = await prepareReserveProfile({ record, ...f }); expect(result.username).toBe(reserveUsername(account.address));
    expect(f.sign).toHaveBeenCalledTimes(1);
    const call = f.fetcher.mock.calls.at(-1); expect(call[1].method).toBe("PUT");
    expect(call[1].body.get("description")).toBe(""); expect(call[1].body.get("displayName")).toBe("");
    expect(f.sign.mock.calls[0][0].message).toContain("action:wallet-profile\nchain:4663");
  });
  it("refuses existing user or assigned wallet records", async () => {
    const f = fixture(); await expect(prepareReserveProfile({ record: { ...record, name: "user-wallet" }, ...f })).rejects.toThrow("unassigned");
    await expect(prepareReserveProfile({ record: { ...record, status: "assigned" }, ...f })).rejects.toThrow("unassigned"); expect(f.sign).not.toHaveBeenCalled();
  });
  it("rejects a foreign-origin or expired nonce before signing", async () => {
    for (const patch of [{ origin: "https://evil.example" }, { expiresAtMs: 1 }]) {
      const f = fixture(); Object.assign(f.authorization, patch); await expect(prepareReserveProfile({ record, ...f })).rejects.toThrow("invalid profile"); expect(f.sign).not.toHaveBeenCalled();
    }
  });
  it("does not sign when terms have not been accepted", async () => {
    const f = fixture(); f.fetcher.mockImplementationOnce(async () => new Response(JSON.stringify({ accepted: false }), { status: 200 }));
    await expect(prepareReserveProfile({ record, ...f })).rejects.toThrow("terms"); expect(f.sign).not.toHaveBeenCalled();
  });
  it("accepts only the second neutral wallet-derived candidate, not arbitrary profile names", async () => {
    const f = fixture(); const candidate = alternateReserveUsername(account.address);
    expect((await prepareReserveProfile({ record: { ...record, profileUsernameCandidate: candidate }, ...f })).username).toBe(candidate);
    expect(f.sign.mock.calls[0][0].message).toContain(`username:${candidate}`);
    await expect(prepareReserveProfile({ record: { ...record, profileUsernameCandidate: "arbitrary-name" }, ...fixture() })).rejects.toThrow("candidate");
  });
  it("classifies only the specific generated-username rejection", async () => {
    const f = fixture(), original = f.fetcher.getMockImplementation();
    f.fetcher.mockImplementation(async (url, options) => new URL(url).pathname === "/api/profile/identity"
      ? new Response(JSON.stringify({ error: "That username is not allowed." }), { status: 422 }) : original(url, options));
    await expect(prepareReserveProfile({ record, ...f })).rejects.toMatchObject({ code: "PONS_RESERVE_USERNAME_REJECTED" });
  });
});
