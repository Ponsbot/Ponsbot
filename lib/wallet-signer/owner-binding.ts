import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";

export type PonsApiBinding = { address: string; accountName: string; encryptedApiKey: string };
export async function ponsApiOwnerBinding(ownerReference: string): Promise<PonsApiBinding | null> {
  if (/^agent:[a-zA-Z0-9_-]{8,100}$/.test(ownerReference)) return null;
  if (!/^x:\d{1,30}$/.test(ownerReference)) throw new Error("Invalid wallet owner");
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) return null; // Offline/unit-test/legacy standalone compatibility.
  const secret = process.env.WALLET_SIGNER_TOKEN;
  if (!secret) throw new Error("Wallet binding service unavailable");
  // Transport/auth errors must fail closed; never create a legacy replacement.
  const binding = await new ConvexHttpClient(url).query(makeFunctionReference<"query", {secret:string;ownerReference:string}, PonsApiBinding | null>("ponsApiWallets:signerBinding"), { secret, ownerReference });
  if (binding && (!/^0x[\da-f]{40}$/i.test(binding.address) || !/^pons(?:bot)?-api-[a-f0-9]{16}-\d{1,3}$/.test(binding.accountName))) throw new Error("Wallet binding mismatch");
  return binding;
}
