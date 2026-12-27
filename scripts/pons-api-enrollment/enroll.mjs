import { randomUUID } from "node:crypto";
import { recoverMessageAddress } from "viem";
import { PONS_ORIGIN, TERMS_VERSION, signatureKind, captureKey } from "./core.mjs";
import { prepareReserveProfile } from "./profile.mjs";

export const KEY_TERMS_VERSION = "2026-10-07";
const KEY_STATEMENT = `Unlock Pons launch API key management for this wallet for 24 hours: list, show, create and revoke its key without signing again. Signing accepts the Pons terms, version ${KEY_TERMS_VERSION} (${PONS_ORIGIN}/terms).`;

export function validateKeyChallenge(challenge, wallet, now = Date.now()) {
  const lines = typeof challenge?.message === "string" ? challenge.message.split("\n") : [];
  if (lines.length !== 11 || lines[0] !== "ponsfamily.com wants you to sign in with your Ethereum account:"
    || lines[1].toLowerCase() !== wallet.toLowerCase() || lines[2] !== "" || lines[3] !== KEY_STATEMENT || lines[4] !== ""
    || lines[5] !== `URI: ${PONS_ORIGIN}` || lines[6] !== "Version: 1" || lines[7] !== "Chain ID: 4663"
    || !/^[A-Za-z0-9_-]{8,256}$/.test(challenge.nonce ?? "") || lines[8] !== `Nonce: ${challenge.nonce}`
    || !lines[9].startsWith("Issued At: ") || !lines[10].startsWith("Expiration Time: ")) throw new Error("Unrecognized key authorization. Stop for review.");
  const issued = Date.parse(lines[9].slice(11)), expires = Date.parse(lines[10].slice(17));
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued > now + 30_000 || issued < now - 300_000
    || expires <= now || expires <= issued || expires - issued > 900_000) throw new Error("Expired key authorization. No signature made.");
  return challenge.message;
}

// Normal signed website requests, with a fresh, memory-only cookie jar per reserve.
// No browser cookies, CAPTCHA tokens, launch endpoints, revocation, or transactions.
export async function enrollReserve({ record, cdp, save, fetcher = fetch, authorization, now = Date.now, prepareOnly = false }) {
  if (authorization?.keyTermsVersion !== KEY_TERMS_VERSION || authorization?.legalTermsVersion !== TERMS_VERSION
    || authorization?.oneWalletPerDistinctXUser !== true) throw new Error("Explicit batch authorization is missing.");
  if (!record?.address || record.status !== "wallet_ready" || !/^(?:ponsbot-api-|pons-api-)[a-f0-9]{16}-\d{1,2}$/.test(record.name)) throw new Error("Choose an unassigned enrollment reserve.");
  const wallet = record.address;
  const account = await cdp.evm.getAccount({ name: record.name });
  if (account.address.toLowerCase() !== wallet.toLowerCase()) throw new Error("CDP reserve identity mismatch.");
  const cookies = new Map();
  let sessionStarted = false;
  async function sessionFetch(url, options = {}) {
    const target = new URL(url);
    if (target.origin !== PONS_ORIGIN) throw new Error("Enrollment request destination mismatch.");
    const headers = new Headers(options.headers);
    headers.set("accept", "application/json"); headers.set("origin", PONS_ORIGIN);
    headers.set("referer", `${PONS_ORIGIN}/profile/api-keys`);
    headers.set("user-agent", "PonsBot-ReserveEnrollment/1.0");
    headers.set("cache-control", "no-cache");
    if (cookies.size) headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    const response = await fetcher(target.href, { ...options, headers, redirect: "error", signal: AbortSignal.timeout(20_000) });
    for (const value of response.headers.getSetCookie?.() ?? []) {
      const pair = value.split(";", 1)[0], equals = pair.indexOf("=");
      if (equals > 0) cookies.set(pair.slice(0, equals), pair.slice(equals + 1));
    }
    return response;
  }
  async function request(route, body, method = body ? "POST" : "GET") {
    let response;
    try { response = await sessionFetch(`${PONS_ORIGIN}${route}`, { method,
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) }); }
    catch { throw Object.assign(new Error(`Enrollment response uncertain at ${route}. Resume the same reserve.`), { retryable: true }); }
    const value = await response.json().catch(() => null);
    if (!response.ok || !value) {
      const code = typeof value?.error === "string" ? value.error : value?.error?.code;
      const safeCode = typeof code === "string" && /^[a-z][a-z0-9_ -]{0,100}$/i.test(code) ? code : "unclassified";
      const failure = new Error(`Pons enrollment paused at ${method} ${route} (HTTP ${response.status}; ${safeCode}). Do not rotate wallets around verification or rate limits.`);
      failure.status = response.status;
      failure.retryAfter = response.headers.get("retry-after");
      failure.cloudflare = response.headers.get("cf-mitigated") === "challenge";
      throw failure;
    }
    return value;
  }
  async function sign(message, kind) {
    if (kind !== "api-key-grant" && signatureKind(message, wallet, null, now()) !== kind) throw new Error("Unexpected signature scope.");
    const { signature } = await cdp.evm.signMessage({ address: account.address, message, idempotencyKey: randomUUID() });
    if ((await recoverMessageAddress({ message, signature })).toLowerCase() !== wallet.toLowerCase()) throw new Error("Signature identity mismatch.");
    return signature;
  }
  async function canonical(action) {
    const { authorization: challenge } = await request("/api/profile/nonce", { wallet, action });
    if (challenge?.origin !== PONS_ORIGIN) throw new Error("Unexpected challenge origin.");
    const start = action === "wallet-session"
      ? ["pons sign in", "Confirm this wallet is yours. No gas, no transaction."]
      : ["pons terms", "I accept the Pons Terms of Use and Privacy Policy, and confirm I am not in a restricted jurisdiction. No gas, no transaction.", "documents:/terms /privacy", `version:${TERMS_VERSION}`];
    const message = [...start, "app:pons", `origin:${challenge.origin}`, `action:${action}`, "chain:4663", `wallet:${wallet.toLowerCase()}`,
      `nonce:${challenge.nonce}`, `issuedAt:${challenge.issuedAtMs}`, `expiresAt:${challenge.expiresAtMs}`].join("\n");
    return { wallet, authorization: challenge, signature: await sign(message, action) };
  }
  try {
    let legal = await request(`/api/legal/acceptance?wallet=${wallet.toLowerCase()}`);
    if (legal.blocked === true || legal.version !== TERMS_VERSION) throw new Error("Wallet screening or changed legal terms require review. No alternate wallet attempted.");
    if (legal.accepted !== true) {
      if (legal.signing !== true) throw new Error("Unrecognized legal acceptance flow.");
      await request("/api/legal/acceptance", await canonical("legal-accept"));
      for (let attempt = 0; attempt < 3; attempt++) {
        legal = await request(`/api/legal/acceptance?wallet=${wallet.toLowerCase()}`);
        if (legal.accepted === true || legal.blocked === true) break;
        await new Promise(resolve => setTimeout(resolve, 700));
      }
      if (legal.accepted !== true || legal.blocked === true) throw new Error("Legal acceptance was not confirmed.");
    }
    if (!record.profilePreparedAt) {
      const profile = await prepareReserveProfile({ record, cdp, fetcher: sessionFetch, now, verifiedLegal: { ...legal, wallet: wallet.toLowerCase() } });
      record.profilePreparedAt = new Date(now()).toISOString(); record.username = profile.username; await save(record);
    }
    if (prepareOnly) return record;
    await request("/api/session", await canonical("wallet-session"));
    sessionStarted = true;
    const session = await request("/api/session");
    if (session.wallet?.toLowerCase() !== wallet.toLowerCase()) throw new Error("Website session identity mismatch.");
    const challenge = await request("/api/launch-keys/challenge", {});
    const message = validateKeyChallenge(challenge, wallet, now());
    await request("/api/launch-keys/grant", { nonce: challenge.nonce, signature: await sign(message, "api-key-grant") });
    const listing = await request("/api/launch-keys");
    if (!Array.isArray(listing.keys) || listing.keys.length > 1) throw new Error("Unexpected key inventory. No key created.");
    let result;
    if (listing.keys.length) {
      const key = listing.keys[0];
      if (typeof key.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(key.id) || key.revealable === false) throw new Error("Existing key needs review. No replacement created.");
      result = { ...await request(`/api/launch-keys/${key.id}/secret`), id: key.id };
    } else {
      if (record.keyCreationRequestedAt) throw new Error("Earlier key creation has uncertain outcome. Stop rather than resubmit.");
      throw new Error("Browser verification required for key creation. Continue this same reserve in Edge.");
    }
    const captured = captureKey(record, { wallet, key: result.key, id: result.id }, now());
    await save(captured);
    return captured;
  } finally {
    if (sessionStarted) {
      await sessionFetch(`${PONS_ORIGIN}/api/launch-keys/grant`, { method: "DELETE" }).catch(() => {});
      await sessionFetch(`${PONS_ORIGIN}/api/session`, { method: "DELETE" }).catch(() => {});
    }
    cookies.clear();
  }
}
