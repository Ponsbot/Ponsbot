// Same-wallet recovery only. A cooldown is shared by the whole pipeline, not
// evaded by choosing another wallet. Unknown/security failures fail closed.
export function enrollmentRecovery(error, attempt, now = Date.now(), baseMs = 300_000) {
  const status = error?.status ?? error?.statusCode;
  if (error?.cloudflare === true) return { kind: "cloudflare" };
  if (attempt >= 5) return { kind: "failed", reason: "Automatic retry limit reached for this same reserve." };
  if (status === 429 || [408, 425, 500, 502, 503, 504].includes(status) || error?.retryable === true) {
    const header = error.retryAfter;
    const seconds = typeof header === "string" && /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000 : NaN;
    const specified = Number.isFinite(seconds) ? now + seconds : typeof header === "string" ? Date.parse(header) : NaN;
    const retryAt = Math.max(now + Math.min(baseMs * 2 ** attempt, 30 * 60_000), Number.isFinite(specified) ? specified : now);
    return { kind: "retry", retryAt };
  }
  return { kind: "failed", reason: "Enrollment stopped safely: identity, authorization, access or an uncertain key outcome needs investigation." };
}
