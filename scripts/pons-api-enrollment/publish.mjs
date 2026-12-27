import { createHash } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { encryptPonsApiKey } from "../../lib/wallet-signer/pons-api-secrets.ts";
import { requirePonsEnvironment } from "./core.mjs";

/** Idempotent import of one verified reserve, never assignment to an X user.
 * Existing serializable production provisioning owns the one-user assignment.
 */
export function productionReservePublisher(env, { cdp, fetcher = fetch, convex } = {}) {
  requirePonsEnvironment(env);
  if (!env.WALLET_SIGNER_TOKEN || !env.WALLET_SIGNER_IDEMPOTENCY_SECRET || env.WALLET_SIGNER_IDEMPOTENCY_SECRET.length < 32) throw Error("Pons reserve encryption is not configured.");
  const signer = new URL(env.WALLET_SIGNER_URL || "https://www.ponsbot.family/api/wallet-signer");
  if (signer.protocol !== "https:" || !["ponsbot.family", "www.ponsbot.family"].includes(signer.hostname)
    || signer.pathname.replace(/\/$/, "") !== "/api/wallet-signer" || signer.port || signer.username || signer.password || signer.search || signer.hash) throw Error("Pons signer destination mismatch.");
  const client = convex ?? new ConvexHttpClient(env.NEXT_PUBLIC_CONVEX_URL);
  return async record => {
    if (record.status !== "key_captured" || !record.apiVerifiedAt || !record.apiKey || record.xUserId || record.assignedTo || record.ownerId) throw Error("Only verified unassigned reserves can be imported.");
    const account = await (await cdp()).evm.getAccount({ name: record.name });
    if (account.address.toLowerCase() !== record.address.toLowerCase()) throw Error("Reserve identity mismatch.");
    const encryptedApiKey = encryptPonsApiKey(record.apiKey, record.address, env.WALLET_SIGNER_IDEMPOTENCY_SECRET);
    const keyFingerprint = createHash("sha256").update(record.apiKey).digest("hex");
    let response;
    try {
      response = await fetcher(`${signer.href.replace(/\/$/, "")}/v1/launch-api/validate-reserve`, {
        method: "POST", headers: { authorization: `Bearer ${env.WALLET_SIGNER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ address: record.address, accountName: record.name, encryptedApiKey }),
        redirect: "error", signal: AbortSignal.timeout(45_000),
      });
    } catch { throw Object.assign(Error("Reserve validation unavailable."), { retryable: true }); }
    const proof = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(Error("Reserve validation refused."), { status: response.status, retryAfter: response.headers.get("retry-after") });
    if (proof?.verified !== true || proof.keyFingerprint !== keyFingerprint) throw Error("Reserve proof mismatch.");
    // Retrying the same address/fingerprint is safe even if the mutation response
    // is lost: importReserve rejects conflicts and never recycles an assignment.
    try {
      await client.mutation(makeFunctionReference("ponsApiWallets:importReserve"), {
        secret: env.WALLET_SIGNER_TOKEN, address: record.address, accountName: record.name,
        encryptedApiKey, keyFingerprint, apiVerifiedAt: Date.now(),
      });
    } catch (error) {
      if (/Reserve.*conflict|Reserve already in use|Unauthorized|Invalid verified reserve/.test(String(error?.message))) throw Error("Production reserve import refused.");
      throw Object.assign(Error("Production reserve import response uncertain; retry this same reserve."), { retryable: true });
    }
    return { imported: true };
  };
}
