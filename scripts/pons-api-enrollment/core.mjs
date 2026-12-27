import { createHash, timingSafeEqual } from "node:crypto";

export const PONS_ORIGIN = "https://ponsfamily.com";
export const CHAIN_ID = 4663;
export const TERMS_VERSION = "2026-07-16-v1";
export const PORT = 38473;
export const ADDRESS = /^0x[0-9a-f]{40}$/i;
export const CDP_ACCOUNT_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,34}[A-Za-z0-9]$/;

export function reserveAccountName(batch, index) {
  if (!/^[a-f0-9]{16}$/.test(batch) || !Number.isInteger(index) || index < 1 || index > 20) throw new Error("Invalid reserve identity.");
  const name = `ponsbot-api-${batch}-${index}`;
  if (!CDP_ACCOUNT_NAME.test(name)) throw new Error("Invalid CDP account name.");
  return name;
}

export function requirePonsEnvironment(env) {
  if (env.NEXT_PUBLIC_CONVEX_URL !== "https://brave-puffin-339.convex.cloud") {
    throw new Error("This tool requires the Pons Bot .env.local, not another project's environment.");
  }
  for (const key of ["CDP_API_KEY_ID", "CDP_API_KEY_SECRET", "CDP_WALLET_SECRET", "AUTOMATED_FEE_ADMIN_CDP_ACCOUNT_NAME", "AUTOMATED_FEE_ADMIN_ADDRESS"]) {
    if (!env[key]?.trim()) throw new Error(`Pons configuration is missing ${key}.`);
  }
  if (!ADDRESS.test(env.AUTOMATED_FEE_ADMIN_ADDRESS)) throw new Error("Invalid Pons CDP witness address.");
}

export function equalToken(actual, expected) {
  if (typeof actual !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function personalMessage(params, address) {
  if (!Array.isArray(params) || params.length !== 2 || !ADDRESS.test(address)) throw new Error("Invalid signing request.");
  const [raw, signer] = params;
  if (typeof signer !== "string" || signer.toLowerCase() !== address.toLowerCase()) throw new Error("The signing address does not match the selected reserve wallet. Reload Pons.");
  if (typeof raw !== "string" || !/^0x(?:[0-9a-f]{2})+$/i.test(raw) || raw.length > 8194) throw new Error("Only bounded UTF-8 personal_sign messages are supported.");
  let message;
  try { message = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(raw.slice(2), "hex")); }
  catch { throw new Error("The signing message is not UTF-8 text."); }
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(message)) throw new Error("Control characters are not allowed in signing messages.");
  return message;
}

export function signatureKind(message, address, grant, now = Date.now()) {
  // Match the complete message constructed by Pons's wallet-session frontend.
  const match = /^pons sign in\nConfirm this wallet is yours\. No gas, no transaction\.\napp:pons\norigin:https:\/\/ponsfamily\.com\naction:wallet-session\nchain:4663\nwallet:(0x[0-9a-f]{40})\nnonce:([^\n]{8,256})\nissuedAt:(\d{13})\nexpiresAt:(\d{13})$/.exec(message);
  if (match) {
    const issued = Number(match[3]), expires = Number(match[4]);
    if (match[1] !== address.toLowerCase() || issued > now + 30_000 || issued < now - 300_000 || expires <= now || expires <= issued || expires - issued > 900_000) {
      throw new Error("The Pons login challenge is expired, incorrectly scoped, or belongs to another wallet.");
    }
    return "wallet-session";
  }
  const terms = /^pons terms\nI accept the Pons Terms of Use and Privacy Policy, and confirm I am not in a restricted jurisdiction\. No gas, no transaction\.\ndocuments:\/terms \/privacy\nversion:2026-07-16-v1\napp:pons\norigin:https:\/\/ponsfamily\.com\naction:legal-accept\nchain:4663\nwallet:(0x[0-9a-f]{40})\nnonce:([^\n]{8,256})\nissuedAt:(\d{13})\nexpiresAt:(\d{13})$/.exec(message);
  if (terms) {
    const issued = Number(terms[3]), expires = Number(terms[4]);
    if (terms[1] !== address.toLowerCase() || issued > now + 30_000 || issued < now - 300_000 || expires <= now || expires <= issued || expires - issued > 900_000) throw new Error("The Pons terms challenge is expired, incorrectly scoped, or belongs to another wallet.");
    return "legal-accept";
  }
  // A grant must be the exact challenge observed from Pons's normal response.
  // Unknown formats stop here rather than enabling a general-purpose signer.
  if (grant?.approved === true && grant.address.toLowerCase() === address.toLowerCase() && grant.message === message && grant.expiresAt > now
    && /api/i.test(message) && /key/i.test(message) && message.toLowerCase().includes(address.toLowerCase())) return "api-key-grant";
  throw new Error("Unsupported authorization message. No signature was made. The enrollment adapter needs review if Pons changed its format.");
}

export function observeGrant(value, address, now = Date.now()) {
  if (typeof value !== "string" || value.length < 20 || value.length > 4096 || !/api/i.test(value) || !/key/i.test(value)
    || !value.toLowerCase().includes(address.toLowerCase()) || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value)) {
    throw new Error("Unrecognized Pons API-key challenge. Stop and review the message format.");
  }
  return { message: value, address, expiresAt: now + 180_000 };
}

export function captureKey(record, { wallet, key, id }, now = Date.now()) {
  if (!record || !["wallet_ready", "key_captured"].includes(record.status) || !ADDRESS.test(wallet || "") || wallet.toLowerCase() !== record.address.toLowerCase()) {
    throw new Error("The Pons session does not match the selected reserve wallet. Key not stored.");
  }
  if (typeof key !== "string" || !/^pons_live_[A-Za-z0-9_-]{16,512}$/.test(key)) throw new Error("Unrecognized Pons API-key format.");
  if (record.apiKey && record.apiKey !== key) throw new Error("This wallet already has a different captured key. No overwrite was performed.");
  return { ...record, apiKey: key, apiKeyId: typeof id === "string" ? id.slice(0, 128) : null,
    keyFingerprint: createHash("sha256").update(key).digest("hex").slice(0, 12), status: "key_captured", capturedAt: new Date(now).toISOString() };
}

export function publicInventory(state) {
  return { version: state.version, selectedId: state.selectedId,
    wallets: state.wallets.map(({ id, name, address, status, createdAt, capturedAt, keyFingerprint, apiVerifiedAt, productionImportedAt }) => ({ id, name, address, status, createdAt, capturedAt, keyFingerprint, apiVerifiedAt, productionImportedAt })) };
}

export function validateCount(count) {
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error("Choose between 1 and 20 reserve wallets. Start with one; batch enrollment requires Pons permission.");
  return count;
}
