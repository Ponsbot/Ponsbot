import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

function key(secret: string) {
  if (secret.length < 32) throw new Error("PONS_API_ENCRYPTION_NOT_CONFIGURED");
  return createHmac("sha256", secret).update("ponsbot:launch-api:at-rest:v1").digest();
}
export function encryptPonsApiKey(apiKey: string, address: string, secret: string) {
  if (!/^pons_live_[A-Za-z0-9_-]{16,200}$/.test(apiKey) || !/^0x[\da-f]{40}$/i.test(address)) throw new Error("PONS_API_INVALID_KEY");
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  cipher.setAAD(Buffer.from(address.toLowerCase()));
  return ["v1", iv.toString("base64url"), Buffer.concat([cipher.update(apiKey, "utf8"), cipher.final()]).toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
}
export function decryptPonsApiKey(envelope: string, address: string, secret: string) {
  const [version, iv, ciphertext, tag, extra] = envelope.split(".");
  if (version !== "v1" || extra || !iv || !ciphertext || !tag) throw new Error("PONS_API_INVALID_KEY");
  try {
    const cipher = createDecipheriv("aes-256-gcm", key(secret), Buffer.from(iv, "base64url"));
    cipher.setAAD(Buffer.from(address.toLowerCase())); cipher.setAuthTag(Buffer.from(tag, "base64url"));
    const value = Buffer.concat([cipher.update(Buffer.from(ciphertext, "base64url")), cipher.final()]).toString("utf8");
    if (!/^pons_live_[A-Za-z0-9_-]{16,200}$/.test(value)) throw new Error();
    return value;
  } catch { throw new Error("PONS_API_INVALID_KEY"); }
}
