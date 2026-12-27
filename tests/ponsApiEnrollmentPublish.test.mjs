import { expect, it, vi } from "vitest";
import { productionReservePublisher } from "../scripts/pons-api-enrollment/publish.mjs";
import { decryptPonsApiKey } from "../lib/wallet-signer/pons-api-secrets";
import { createHash } from "node:crypto";
const address = `0x${"12".repeat(20)}`, apiKey = `pons_live_${"test".repeat(12)}`;
const env = { NEXT_PUBLIC_CONVEX_URL: "https://brave-puffin-339.convex.cloud", CDP_API_KEY_ID: "test", CDP_API_KEY_SECRET: "test", CDP_WALLET_SECRET: "test",
  AUTOMATED_FEE_ADMIN_CDP_ACCOUNT_NAME: "test-admin", AUTOMATED_FEE_ADMIN_ADDRESS: address,
  WALLET_SIGNER_TOKEN: "offline-test-only-authentication-token", WALLET_SIGNER_IDEMPOTENCY_SECRET: "offline-encryption-secret-at-least-thirty-two" };
const record = { address, apiKey, name: "ponsbot-api-1234567890abcdef-1", status: "key_captured", apiVerifiedAt: new Date().toISOString() };
function fixture(wrongProof = false) {
  const fetcher = vi.fn(async () => Response.json({ verified: true, keyFingerprint: wrongProof ? "0".repeat(64) : createHash("sha256").update(apiKey).digest("hex") }));
  const convex = { mutation: vi.fn(async () => ({ imported: true })) };
  const cdp = async () => ({ evm: { getAccount: async () => ({ address }) } });
  return { fetcher, convex, cdp, run: productionReservePublisher(env, { fetcher, convex, cdp }) };
}
it("imports only address-bound ciphertext to the pinned Pons project", async () => {
  const f = fixture(); await f.run(record);
  expect(f.fetcher.mock.calls[0][0]).toBe("https://www.ponsbot.family/api/wallet-signer/v1/launch-api/validate-reserve");
  const payload = f.convex.mutation.mock.calls[0][1];
  expect(JSON.stringify(payload)).not.toContain(apiKey);
  expect(decryptPonsApiKey(payload.encryptedApiKey, address, env.WALLET_SIGNER_IDEMPOTENCY_SECRET)).toBe(apiKey);
  expect(payload.accountName).toBe(record.name);
});
it("rejects other projects and signer origins before sending anything", () => {
  const f = fixture();
  for (const change of [{ NEXT_PUBLIC_CONVEX_URL: "https://other-project.convex.cloud" }, { WALLET_SIGNER_URL: "https://example.com/api/wallet-signer" }, { WALLET_SIGNER_URL: "https://www.ponsbot.family/api/wallet-signer?token=test" }]) {
    expect(() => productionReservePublisher({ ...env, ...change }, f)).toThrow();
  }
  expect(f.fetcher).not.toHaveBeenCalled();
});
it("rejects the wrong key proof and assigned reserves without a production mutation", async () => {
  const f = fixture(true); await expect(f.run(record)).rejects.toThrow("proof mismatch");
  await expect(f.run({ ...record, assignedTo: "123" })).rejects.toThrow("unassigned");
  expect(f.convex.mutation).not.toHaveBeenCalled();
});
