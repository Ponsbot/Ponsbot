import { expect, it } from "vitest";
import { enrollmentRecovery } from "../scripts/pons-api-enrollment/recovery.mjs";
it("respects Retry-After as a global cooldown rather than rotating wallets", () => {
  expect(enrollmentRecovery({ status: 429, retryAfter: "600" }, 0, 1000).retryAt).toBe(601000);
  expect(enrollmentRecovery({ status: 429, retryAfter: new Date(901000).toUTCString() }, 0, 1000).retryAt).toBe(901000);
});
it("uses bounded exponential retries for temporary failures only", () => {
  expect(enrollmentRecovery({ status: 503 }, 0, 1000)).toEqual({ kind: "retry", retryAt: 301000 });
  expect(enrollmentRecovery({ retryable: true }, 1, 1000).retryAt).toBe(601000);
  expect(enrollmentRecovery({ status: 503 }, 5, 1000).kind).toBe("failed");
});
it("only classifies an actual Cloudflare signal as a human handoff", () => {
  expect(enrollmentRecovery({ cloudflare: true }, 0).kind).toBe("cloudflare");
  for (const status of [400, 401, 403, 451, 200]) expect(enrollmentRecovery({ status }, 0).kind).toBe("failed");
});
