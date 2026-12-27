import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";

export function authorizePonsApiServer(secret: string) {
  const expected = process.env.WALLET_SIGNER_TOKEN;
  if (!expected || expected.length < 32 || secret.length !== expected.length) throw new Error("Unauthorized");
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ secret.charCodeAt(i);
  if (difference) throw new Error("Unauthorized");
}
export const importReserve = mutation({
  args: { secret: v.string(), address: v.string(), accountName: v.string(), encryptedApiKey: v.string(), keyFingerprint: v.string(), apiVerifiedAt: v.number() },
  handler: async (ctx, { secret, ...record }) => {
    authorizePonsApiServer(secret);
    if (!/^0x[\da-f]{40}$/i.test(record.address) || !/^pons(?:bot)?-api-[a-f0-9]{16}-\d{1,3}$/.test(record.accountName)
      || !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(record.encryptedApiKey)
      || record.encryptedApiKey.length > 600 || !/^[a-f0-9]{64}$/.test(record.keyFingerprint)
      || record.apiVerifiedAt > Date.now() + 60_000 || record.apiVerifiedAt < Date.now() - 24 * 3600_000) throw new Error("Invalid verified reserve");
    const address = record.address.toLowerCase();
    const existing = await ctx.db.query("ponsApiWalletReserves").withIndex("by_address", q => q.eq("address", address)).unique();
    if (existing) {
      if (existing.accountName !== record.accountName || existing.keyFingerprint !== record.keyFingerprint) throw new Error("Reserve identity conflict");
      return { imported: false };
    }
    if (await ctx.db.query("ponsApiWalletReserves").withIndex("by_account", q => q.eq("accountName", record.accountName)).unique()) throw new Error("Reserve account conflict");
    if (await ctx.db.query("cryptoWallets").withIndex("by_normalized_address", q => q.eq("normalizedAddress", address)).unique()) throw new Error("Reserve already in use");
    await ctx.db.insert("ponsApiWalletReserves", { ...record, address, status: "ready", createdAt: Date.now() });
    return { imported: true };
  },
});

export async function ownerApiReserve(ctx: QueryCtx | MutationCtx, xUserId: string) {
  return ctx.db.query("ponsApiWalletReserves").withIndex("by_owner", q => q.eq("ownerXUserId", xUserId)).unique();
}

// Called inside the same serializable mutation that leases wallet provisioning.
// Assigned reserves are never released/recycled, even after a worker failure.
export async function claimNewApiReserve(ctx: MutationCtx, xUserId: string) {
  const assigned = await ownerApiReserve(ctx, xUserId);
  if (assigned) return assigned;
  const first = await ctx.db.query("ponsApiWalletReserves").first();
  if (!first) return null; // Pre-import deployment compatibility only.
  const ready = await ctx.db.query("ponsApiWalletReserves").withIndex("by_status", q => q.eq("status", "ready")).first();
  if (!ready) throw new Error("PONS_API_WALLET_POOL_EMPTY");
  await ctx.db.patch(ready._id, { status: "assigned", ownerXUserId: xUserId, assignedAt: Date.now() });
  return { ...ready, status: "assigned" as const, ownerXUserId: xUserId };
}

// Server credential only. No unauthenticated website query exposes bindings,
// account names or encrypted keys, and no caller can choose another CDP account.
export const signerBinding = query({
  args: { secret: v.string(), ownerReference: v.string() },
  handler: async (ctx, { secret, ownerReference }) => {
    authorizePonsApiServer(secret);
    if (!/^x:\d{1,30}$/.test(ownerReference)) throw new Error("Invalid owner");
    const record = await ownerApiReserve(ctx, ownerReference.slice(2));
    if (!record) return null;
    if (record.status !== "assigned") throw new Error("Reserve unavailable");
    return { address: record.address, accountName: record.accountName, encryptedApiKey: record.encryptedApiKey };
  },
});
