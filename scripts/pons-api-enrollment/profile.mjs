import { recoverMessageAddress } from "viem";
import { randomUUID } from "node:crypto";
import { ADDRESS, PONS_ORIGIN, TERMS_VERSION } from "./core.mjs";

export function reserveUsername(address) {
  if (!ADDRESS.test(address)) throw new Error("Invalid reserve address.");
  return `pbw_${address.slice(2, 18).toLowerCase()}`;
}
export function alternateReserveUsername(address) {
  if (!ADDRESS.test(address)) throw new Error("Invalid reserve address.");
  return `pbw_${address.slice(-12).toLowerCase()}`;
}

// This follows the normal website's signed profile setup, not its Launch API.
// It cannot change ownership, send funds, accept new terms, or create API keys.
export async function prepareReserveProfile({ record, cdp, fetcher = fetch, now = Date.now, verifiedLegal }) {
  if (!record?.name || !/^(?:ponsbot-api-|pons-api-)[a-f0-9]{16}-\d{1,2}$/.test(record.name) || record.status !== "wallet_ready" || !ADDRESS.test(record.address)) throw new Error("Only an unassigned enrollment reserve may receive a setup profile.");
  const wallet = record.address, username = record.profileUsernameCandidate ?? reserveUsername(wallet);
  if (![reserveUsername(wallet), alternateReserveUsername(wallet)].includes(username)) throw new Error("Unrecognized reserve username candidate.");
  const request = async (route, options = {}) => {
    let response;
    try { response = await fetcher(`${PONS_ORIGIN}${route}`, { ...options, signal: AbortSignal.timeout(15_000), headers: { accept: "application/json", origin: PONS_ORIGIN, ...options.headers } }); }
    catch { throw Object.assign(Error("Pons profile request unavailable."), { retryable: true }); }
    const body = await response.json().catch(() => null);
    if (route === "/api/profile/identity" && response.status === 422 && body?.error === "That username is not allowed.") {
      throw Object.assign(new Error("Pons rejected this generated reserve username."), { code: "PONS_RESERVE_USERNAME_REJECTED" });
    }
    if (!response.ok || !body) throw Object.assign(new Error(`Pons profile check failed (${response.status}) at ${route.split("?")[0]}.`), {
      status: response.status, retryAfter: response.headers.get("retry-after"), cloudflare: response.headers.get("cf-mitigated") === "challenge",
    });
    return body;
  };
  if (verifiedLegal && verifiedLegal.wallet !== wallet.toLowerCase()) throw new Error("Legal verification belongs to another reserve.");
  const legal = verifiedLegal ?? await request(`/api/legal/acceptance?wallet=${wallet.toLowerCase()}`);
  if (legal.accepted !== true || legal.blocked === true || legal.version !== TERMS_VERSION) throw new Error("The reviewed Pons terms must be accepted for this reserve first.");
  const availability = await request(`/api/profile/username?username=${username}&for=${wallet}`);
  if (availability.available !== true) throw new Error("The wallet-derived Pons username is unavailable. No profile was changed.");
  const { authorization } = await request("/api/profile/nonce", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet, action: "wallet-profile" }) });
  const timestamp = now();
  if (!authorization || authorization.origin !== PONS_ORIGIN || !/^[A-Za-z0-9_-]{8,256}$/.test(authorization.nonce || "")
    || !Number.isSafeInteger(authorization.issuedAtMs) || !Number.isSafeInteger(authorization.expiresAtMs)
    || authorization.issuedAtMs > timestamp + 30_000 || authorization.issuedAtMs < timestamp - 300_000
    || authorization.expiresAtMs <= timestamp || authorization.expiresAtMs <= authorization.issuedAtMs
    || authorization.expiresAtMs - authorization.issuedAtMs > 900_000) throw new Error("Pons returned an invalid profile authorization challenge.");
  const values = { wallet, username, displayName: "", description: "", avatarAction: "keep", avatarDigest: "unchanged", bannerAction: "keep", bannerDigest: "unchanged" };
  const message = ["pons wallet profile", "app:pons", `origin:${PONS_ORIGIN}`, "action:wallet-profile", "chain:4663", `wallet:${wallet.toLowerCase()}`, `username:${username}`, "displayName:", "description:", "avatarAction:keep", "avatarDigest:unchanged", "bannerAction:keep", "bannerDigest:unchanged", `nonce:${authorization.nonce}`, `issuedAt:${authorization.issuedAtMs}`, `expiresAt:${authorization.expiresAtMs}`].join("\n");
  const account = await cdp.evm.getAccount({ name: record.name });
  if (account.address.toLowerCase() !== wallet.toLowerCase()) throw new Error("CDP reserve identity mismatch.");
  const { signature } = await cdp.evm.signMessage({ address: account.address, message, idempotencyKey: randomUUID() });
  if ((await recoverMessageAddress({ message, signature })).toLowerCase() !== wallet.toLowerCase()) throw new Error("Profile signature did not match the reserve wallet.");
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  form.set("authorization", JSON.stringify(authorization)); form.set("signature", signature);
  const result = await request("/api/profile/identity", { method: "PUT", body: form });
  if (result.identity?.username !== username) throw new Error("Pons did not confirm the expected username. Inspect the profile before retrying.");
  return { wallet, username };
}
