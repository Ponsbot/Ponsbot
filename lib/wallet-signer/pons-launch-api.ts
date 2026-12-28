import { createHash } from "node:crypto";
import { z } from "zod";
import sharp from "sharp";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { decodeEventLog, parseAbi, zeroAddress, type Address } from "viem";
import { ponsApiOwnerBinding } from "./owner-binding";
import { decryptPonsApiKey } from "./pons-api-secrets";
import { creatorBurnSignerContext } from "./service";
import { PONS_V3_FACTORY, ponsV3FactoryAbi, ponsPoolId } from "../pons-v3";
import type { ApiAdvanceResult } from "../pons-launch-api-policy";

const ownerFields = { ownerReference: z.string().regex(/^x:\d{1,30}$/), walletRef: z.string().regex(/^0x[\da-f]{40}$/i) };
const payloadSchema = z.object({
  name: z.string().regex(/^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u).refine(s => Array.from(s).length <= 32 && Buffer.byteLength(s) <= 64),
  symbol: z.string().regex(/^[\p{L}\p{N}]+$/u).refine(s => Array.from(s).length <= 10 && Buffer.byteLength(s) <= 16),
  pair_token: z.union([z.literal("ETH"), z.string().regex(/^0x[\da-f]{40}$/i)]),
  creator_tax_bps: z.number().int().min(0).max(1000), buyback_enabled: z.boolean(),
  socials: z.object({ website: z.string().max(256), twitter: z.string().max(256), telegram: z.string().max(256) }).strict(),
  image_base64: z.string().min(4).max(7_000_000),
}).strict();
const launchFields = { name: z.string(), symbol: z.string(), mediaUrl: z.string(), pairToken: z.string(),
  creatorTaxBps: z.number().int().min(0).max(1000).default(0), buybackEnabled: z.boolean().default(false),
  socials: z.object({ website: z.string(), twitter: z.string(), telegram: z.string() }).strict() };
const preflightSchema = z.object(launchFields).strict();
const prepareSchema = z.object({ ...ownerFields, ...launchFields }).strict();
const advanceSchema = z.object({ ...ownerFields, requestId: z.string().min(4).max(180) }).strict();
export async function validateApiReserve(input: unknown) {
  const record = z.object({address:z.string().regex(/^0x[\da-f]{40}$/i),accountName:z.string().regex(/^pons(?:bot)?-api-[a-f0-9]{16}-\d{1,3}$/),encryptedApiKey:z.string().max(600)}).strict().parse(input);
  const { cdp } = creatorBurnSignerContext();
  const account = await cdp.evm.getAccount({name:record.accountName});
  if(account.address.toLowerCase()!==record.address.toLowerCase())throw new Error("PONS_API_WALLET_BINDING_MISMATCH");
  const apiKey=decryptPonsApiKey(record.encryptedApiKey,record.address,process.env.WALLET_SIGNER_IDEMPOTENCY_SECRET||"");
  const response=await fetch("https://launchapi.ponsfamily.com/v1/account/limits",{headers:{authorization:`Bearer ${apiKey}`,"user-agent":"PonsBot-ReserveValidation/1.0"},redirect:"error",signal:AbortSignal.timeout(20_000)});
  const value=await response.json().catch(()=>null);
  if(!response.ok||value?.wallet?.toLowerCase()!==record.address.toLowerCase())throw new Error("PONS_API_RESERVE_VERIFICATION_FAILED");
  return {verified:true,keyFingerprint:createHash("sha256").update(apiKey).digest("hex")};
}
type Remote = { id?: string; status?: string; token?: string; pool_id?: string; tx_hash?: string; block?: number; logo?: string; version?: string; poll_after_ms?: number; error?: {code?: string; message?: string; retry_after?: number} };

// Pons accepts 1–64 ASCII letters/digits/-/_. A full hex digest is exactly 64;
// adding a provider prefix to it exceeds the limit. Keep the namespace inside
// the hash, and never include mutable payload fields or an attempt counter.
export function ponsApiIdempotencyKey(ownerReference: string, requestId: string) {
  return createHash("sha256").update(`ponsbot:launch-api:v1\0${ownerReference}\0${requestId}`).digest("hex");
}

async function binding(input: { ownerReference: string; walletRef: string }) {
  const record = await ponsApiOwnerBinding(input.ownerReference);
  if (!record || record.address.toLowerCase() !== input.walletRef.toLowerCase()) throw new Error("PONS_API_WALLET_BINDING_MISMATCH");
  return record;
}
export async function prepareApiLaunch(input: unknown) {
  const request = prepareSchema.parse(input); await binding(request);
  return buildApiPayload(request);
}

// Authenticated, read-only preparation. No owner binding, CDP wallet access,
// API key, launch submission or reserve assignment is needed to reject bad art.
export async function preflightApiLaunch(input: unknown) {
  await buildApiPayload(preflightSchema.parse(input));
  return { valid: true };
}

async function buildApiPayload(request: z.infer<typeof preflightSchema>) {
  if (!/^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u.test(request.name) || Array.from(request.name).length>32 || Buffer.byteLength(request.name)>64
    || !/^[\p{L}\p{N}]+$/u.test(request.symbol) || Array.from(request.symbol).length>10 || Buffer.byteLength(request.symbol)>16) throw new Error("PONS_API_INVALID_IDENTITY");
  if (request.pairToken !== "ETH" && !/^0x[\da-f]{40}$/i.test(request.pairToken)) throw new Error("PONS_API_INVALID_PAIR");
  const url = new URL(request.mediaUrl);
  if (url.protocol !== "https:" || url.hostname !== "pbs.twimg.com" || url.username || url.password || url.port) throw new Error("PONS_API_IMAGE_REQUIRED");
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok || !response.body) throw new Error("PONS_API_IMAGE_UNAVAILABLE");
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  for (;;) { const {done,value} = await reader.read(); if (done) break; length += value.length;
    if (length > 5 * 1024 * 1024) { await reader.cancel(); throw new Error("PONS_API_IMAGE_TOO_LARGE"); } chunks.push(value); }
  const bytes = Buffer.concat(chunks);
  const png = bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const webp = bytes.toString("ascii",0,4) === "RIFF" && bytes.toString("ascii",8,12) === "WEBP";
  if (!png && !jpeg && !webp) throw new Error("PONS_API_UNSUPPORTED_IMAGE");
  let artwork: Buffer;
  try {
    const image = sharp(bytes, { limitInputPixels: 4096 * 4096, failOn: "error" });
    const metadata = await image.metadata();
    if (!metadata.width || !metadata.height || metadata.width > 4096 || metadata.height > 4096)
      throw new Error("PONS_API_IMAGE_TOO_LARGE");
    if (!["png", "jpeg", "webp"].includes(metadata.format || "") || (metadata.pages || 1) !== 1)
      throw new Error("PONS_API_UNSUPPORTED_IMAGE");
    // Force a complete decode, not only header parsing. Keep output bounded,
    // strip metadata and use the same deterministic PNG in the saved payload.
    artwork = await image.rotate().resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).png().toBuffer();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "PONS_API_IMAGE_TOO_LARGE" || /pixel limit/i.test(message)) throw new Error("PONS_API_IMAGE_TOO_LARGE");
    throw new Error("PONS_API_UNSUPPORTED_IMAGE");
  }
  if (artwork.length > 5 * 1024 * 1024) throw new Error("PONS_API_IMAGE_TOO_LARGE");
  const payload = payloadSchema.parse({ name: request.name, symbol: request.symbol.toUpperCase(),
    pair_token: /^0x0{40}$/i.test(request.pairToken) ? "ETH" : request.pairToken,
    creator_tax_bps: request.creatorTaxBps, buyback_enabled: request.buybackEnabled, socials: request.socials, image_base64: artwork.toString("base64") });
  const payloadJson = JSON.stringify(payload);
  return { payloadJson, payloadHash: createHash("sha256").update(payloadJson).digest("hex") };
}

async function verifyConfirmed(remote: Remote, payload: z.infer<typeof payloadSchema>, owner: string): Promise<ApiAdvanceResult> {
  if (remote.version !== "v3" || !/^0x[\da-f]{40}$/i.test(remote.token || "") || !/^0x[\da-f]{64}$/i.test(remote.tx_hash || "")) throw new Error("PONS_API_CONFIRMATION_UNVERIFIED");
  const { client } = creatorBurnSignerContext();
  if (await client.getChainId() !== 4663) throw new Error("PONS_API_CONFIRMATION_UNVERIFIED");
  const receipt = await client.getTransactionReceipt({hash: remote.tx_hash as `0x${string}`});
  if (receipt.status !== "success" || receipt.to?.toLowerCase() !== PONS_V3_FACTORY.toLowerCase()) throw new Error("PONS_API_CONFIRMATION_UNVERIFIED");
  const pair = payload.pair_token === "ETH" ? zeroAddress : payload.pair_token as Address, token = remote.token as Address;
  const event = receipt.logs.flatMap(log => {
    if (log.address.toLowerCase() !== PONS_V3_FACTORY.toLowerCase()) return [];
    try { const decoded = decodeEventLog({abi:ponsV3FactoryAbi,eventName:"TokenLaunchedInstant",data:log.data,topics:log.topics}); return [decoded.args]; } catch { return []; }
  }).filter(item => item.token.toLowerCase() === token.toLowerCase() && item.pairToken.toLowerCase() === pair.toLowerCase()
    && item.deployer.toLowerCase() === receipt.from.toLowerCase());
  if (event.length !== 1 || event[0].positionId <= 0n) throw new Error("PONS_API_CONFIRMATION_UNVERIFIED");
  const [launch, hook, name, symbol] = await Promise.all([
    client.readContract({address:PONS_V3_FACTORY,abi:ponsV3FactoryAbi,functionName:"getLaunchedToken",args:[token],blockNumber:receipt.blockNumber}),
    client.readContract({address:PONS_V3_FACTORY,abi:ponsV3FactoryAbi,functionName:"hookOf",args:[token],blockNumber:receipt.blockNumber}),
    client.readContract({address:token,abi:parseAbi(["function name() view returns(string)"]),functionName:"name",blockNumber:receipt.blockNumber}),
    client.readContract({address:token,abi:parseAbi(["function symbol() view returns(string)"]),functionName:"symbol",blockNumber:receipt.blockNumber}),
  ]);
  if (!launch.exists || launch.phase !== 2 || launch.creatorFeeRecipient.toLowerCase() !== owner.toLowerCase()
    || launch.pairToken.toLowerCase() !== pair.toLowerCase() || launch.deployer.toLowerCase() !== receipt.from.toLowerCase()
    || launch.token.toLowerCase() !== token.toLowerCase() || launch.creatorTaxBps !== payload.creator_tax_bps
    || launch.buybackEnabled !== payload.buyback_enabled || name !== payload.name || symbol !== payload.symbol || hook === zeroAddress) throw new Error("PONS_API_CONFIRMATION_UNVERIFIED");
  const poolId = ponsPoolId(token, pair, launch.poolFee, launch.tickSpacing, hook);
  if (poolId.toLowerCase() !== remote.pool_id?.toLowerCase()) throw new Error("PONS_API_CONFIRMATION_UNVERIFIED");
  return {state:"confirmed",tokenAddress:token,transactionHash:remote.tx_hash,poolId,positionId:event[0].positionId.toString(),blockNumber:receipt.blockNumber.toString(),pairToken:pair};
}

export async function advanceApiLaunch(input: unknown): Promise<ApiAdvanceResult> {
  const request = advanceSchema.parse(input), record = await binding(request);
  const secret = process.env.WALLET_SIGNER_TOKEN!, url = process.env.NEXT_PUBLIC_CONVEX_URL!;
  const job = await new ConvexHttpClient(url).action(makeFunctionReference<"action", {secret:string;requestId:string;ownerReference:string}, {payloadJson:string;payloadHash:string;remoteId?:string}>("ponsApiLaunches:signerJob"), {secret,requestId:request.requestId,ownerReference:request.ownerReference});
  if (createHash("sha256").update(job.payloadJson).digest("hex") !== job.payloadHash) throw new Error("PONS_API_INVALID_JOB");
  const payload = payloadSchema.parse(JSON.parse(job.payloadJson));
  if (job.remoteId && !/^lch_[A-Za-z0-9_-]{1,120}$/.test(job.remoteId)) throw new Error("PONS_API_INVALID_JOB");
  const apiKey = decryptPonsApiKey(record.encryptedApiKey, record.address, process.env.WALLET_SIGNER_IDEMPOTENCY_SECRET || "");
  const idempotencyKey = ponsApiIdempotencyKey(request.ownerReference, request.requestId);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(idempotencyKey)) throw new Error("PONS_API_INVALID_IDEMPOTENCY_KEY");
  let response: Response;
  try {
    response = await fetch(`https://launchapi.ponsfamily.com/v1/launches${job.remoteId ? `/${job.remoteId}` : ""}`, {
      method: job.remoteId ? "GET" : "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
      headers: {authorization:`Bearer ${apiKey}`,accept:"application/json","user-agent":"PonsBot/LaunchAPI-1.0",
        ...(!job.remoteId ? {"content-type":"application/json","idempotency-key":idempotencyKey} : {})},
      ...(!job.remoteId ? {body:job.payloadJson} : {}),
    });
  } catch { return {state:"pending",code:"NETWORK",waitMs:15_000}; }
  const remote = await response.json().catch(() => null) as Remote | null;
  const upstreamCode = remote?.error?.code?.replace(/[^a-z_]/g, "").slice(0,60);
  // A transport/header defect is ours to investigate, not a reason to ask the
  // user to rename their token. Never copy raw upstream messages into replies.
  const code = upstreamCode === "invalid_params" && typeof remote?.error?.message === "string"
    && /\bidempotency[ -]key\b/i.test(remote.error.message) ? "internal_request_invalid" : upstreamCode;
  if (!response.ok) return {state:job.remoteId ? "pending" : "failed",code:code || "unavailable",
    ...(!job.remoteId && response.status===429 && code==="budget_exhausted" && !remote?.id && !remote?.tx_hash && !remote?.token
      ? {budgetRefusedBeforeSend:true} : {}),
    waitMs:Math.min(3600_000,Math.max(5000,(Number(remote?.error?.retry_after)||15)*1000))};
  if (!remote?.id || !/^lch_[A-Za-z0-9_-]{1,120}$/.test(remote.id) || (job.remoteId && remote.id !== job.remoteId)) return {state:"pending",code:"RESPONSE_UNVERIFIED",waitMs:30_000};
  if (remote.status === "confirmed") {
    try { return {...await verifyConfirmed(remote,payload,record.address),remoteId:remote.id, imageUri:remote.logo && /^https:\/\//.test(remote.logo) ? remote.logo : undefined}; }
    catch { return {state:"pending",remoteId:remote.id,code:"CONFIRMATION_UNVERIFIED",waitMs:30_000}; }
  }
  if (["failed","expired"].includes(remote.status || "")) return {state:"failed",remoteId:remote.id,remoteTerminal:true,code:code || (remote.status === "expired" ? "expired" : "reverted"),
    ...(job.remoteId && remote.status==="failed" && code==="budget_exhausted" && !remote.tx_hash && !remote.token
      ? {budgetRefusedBeforeSend:true} : {})};
  return {state:"pending",remoteId:remote.id,imageUri:remote.logo && /^https:\/\//.test(remote.logo) ? remote.logo : undefined,waitMs:Math.max(2000,Math.min(30_000,remote.poll_after_ms||5000))};
}
