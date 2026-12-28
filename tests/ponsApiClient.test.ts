import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import sharp from "sharp";
import {encodeAbiParameters,encodeEventTopics,zeroAddress,type Address} from "viem";
import {encryptPonsApiKey} from "../lib/wallet-signer/pons-api-secrets";
import {PONS_V3_FACTORY,ponsV3FactoryAbi,ponsPoolId} from "../lib/pons-v3";

const m=vi.hoisted(()=>({binding:vi.fn(),job:vi.fn(),rpc:{} as Record<string,unknown>}));
vi.mock("../lib/wallet-signer/owner-binding",()=>({ponsApiOwnerBinding:m.binding}));
vi.mock("convex/browser",()=>({ConvexHttpClient:class{action=m.job;}}));
vi.mock("../lib/wallet-signer/service",()=>({creatorBurnSignerContext:()=>({client:m.rpc})}));
import {advanceApiLaunch,prepareApiLaunch,preflightApiLaunch,ponsApiIdempotencyKey} from "../lib/wallet-signer/pons-launch-api";
const address=(n:number)=>`0x${String(n).padStart(40,"0")}` as Address;
const owner=address(1),token=address(2),sender=address(3),hook=address(4),tx=`0x${"a".repeat(64)}`;
const secret="synthetic-encryption-key-for-test".repeat(2);
const request={ownerReference:"x:123",walletRef:owner,requestId:"x:post:launch"};
const payload={name:"Example",symbol:"EXAMPLE",pair_token:"ETH",creator_tax_bps:0,buyback_enabled:false,socials:{website:"",twitter:"",telegram:""},image_base64:"aW1hZ2U="};
function job(remoteId?:string){const payloadJson=JSON.stringify(payload);return {payloadJson,payloadHash:createHash("sha256").update(payloadJson).digest("hex"),...(remoteId?{remoteId}:{})};}
beforeEach(()=>{
 vi.stubEnv("WALLET_SIGNER_IDEMPOTENCY_SECRET",secret);vi.stubEnv("WALLET_SIGNER_TOKEN","synthetic-token");vi.stubEnv("NEXT_PUBLIC_CONVEX_URL","https://example.convex.cloud");
 m.binding.mockReset().mockResolvedValue({address:owner,accountName:"pons-api-0123456789abcdef-1",encryptedApiKey:encryptPonsApiKey("pons_live_synthetic_key_for_tests",owner,secret)});
 m.job.mockReset().mockResolvedValue(job());vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({id:"lch_original",status:"queued",poll_after_ms:2000,logo:"https://example.com/ipfs/image"}),{status:202})));
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
describe("Pons API durable client",()=>{
 it("preflights artwork without reading a wallet binding, CDP account or launch job",async()=>{
  const bytes=await sharp({create:{width:2,height:2,channels:4,background:"#559966"}}).png().toBuffer();
  vi.mocked(fetch).mockResolvedValue(new Response(new Uint8Array(bytes)));
  expect(await preflightApiLaunch({name:"Example",symbol:"EXAMPLE",pairToken:zeroAddress,mediaUrl:"https://pbs.twimg.com/media/test.png",socials:payload.socials})).toEqual({valid:true});
  expect(m.binding).not.toHaveBeenCalled();expect(m.job).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1);expect(String(vi.mocked(fetch).mock.calls[0][0])).toBe("https://pbs.twimg.com/media/test.png");
 });
 it.each(["https://127.0.0.1/test.png","https://pbs.twimg.com.evil.test/test.png"])("rejects an untrusted preflight image %s without wallet access",async mediaUrl=>{
  await expect(preflightApiLaunch({name:"Example",symbol:"EXAMPLE",pairToken:zeroAddress,mediaUrl,socials:payload.socials})).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();expect(m.binding).not.toHaveBeenCalled();
 });
 it("rejects unsupported bytes without allocating a wallet",async()=>{
  vi.mocked(fetch).mockResolvedValue(new Response("not an image"));
  await expect(preflightApiLaunch({name:"Example",symbol:"EXAMPLE",pairToken:zeroAddress,mediaUrl:"https://pbs.twimg.com/media/test.png",socials:payload.socials})).rejects.toThrow("PONS_API_UNSUPPORTED_IMAGE");
  expect(m.binding).not.toHaveBeenCalled();expect(m.job).not.toHaveBeenCalled();
 });
 it.each(["png","jpeg","webp"] as const)("fully decodes and accepts valid %s artwork",async format=>{
  const bytes=await sharp({create:{width:4,height:4,channels:3,background:"#559966"}}).toFormat(format).toBuffer();
  vi.mocked(fetch).mockResolvedValue(new Response(new Uint8Array(bytes)));
  expect(await preflightApiLaunch({name:"Example",symbol:"EXAMPLE",pairToken:zeroAddress,mediaUrl:"https://pbs.twimg.com/media/test.png",socials:payload.socials})).toEqual({valid:true});
  expect(m.binding).not.toHaveBeenCalled();
 });
 it("rejects a truncated PNG signature that used to pass preflight",async()=>{
  vi.mocked(fetch).mockResolvedValue(new Response(Uint8Array.from([137,80,78,71,13,10,26,10,0])));
  await expect(preflightApiLaunch({name:"Example",symbol:"EXAMPLE",pairToken:zeroAddress,mediaUrl:"https://pbs.twimg.com/media/test.png",socials:payload.socials})).rejects.toThrow("PONS_API_UNSUPPORTED_IMAGE");
  expect(m.binding).not.toHaveBeenCalled();
 });
 it("rejects an image wider than 4096 pixels before assigning a wallet",async()=>{
  const bytes=await sharp({create:{width:4097,height:1,channels:3,background:"#559966"}}).png().toBuffer();
  vi.mocked(fetch).mockResolvedValue(new Response(new Uint8Array(bytes)));
  await expect(preflightApiLaunch({name:"Example",symbol:"EXAMPLE",pairToken:zeroAddress,mediaUrl:"https://pbs.twimg.com/media/test.png",socials:payload.socials})).rejects.toThrow("PONS_API_IMAGE_TOO_LARGE");
  expect(m.binding).not.toHaveBeenCalled();
 });
 it("marks a remote sponsor-paused failure as terminal instead of retryable transport",async()=>{
  m.job.mockResolvedValue(job("lch_original"));vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({id:"lch_original",status:"failed",error:{code:"sponsor_paused"}})));
  expect(await advanceApiLaunch(request)).toMatchObject({state:"failed",remoteId:"lch_original",code:"sponsor_paused",remoteTerminal:true});
  expect(vi.mocked(fetch).mock.calls[0][1]?.method).toBe("GET");
 });
 it("marks an explicit initial HTTP 429 budget refusal as unsent",async()=>{
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({error:{code:"budget_exhausted"}}),{status:429}));
  expect(await advanceApiLaunch(request)).toMatchObject({state:"failed",code:"budget_exhausted",budgetRefusedBeforeSend:true});
 });
 it.each([
  {status:503,body:{error:{code:"budget_exhausted"}}},
  {status:429,body:{error:{code:"daily_limit_reached"}}},
  {status:429,body:{error:{code:"budget_exhausted"},token}},
  {status:429,body:{error:{code:"budget_exhausted"},tx_hash:tx}},
  {status:429,body:{error:{code:"budget_exhausted"},id:"lch_possible"}},
 ])("does not authorize a funded fallback from ambiguous refusal %j",async({status,body})=>{
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(body),{status}));
  expect((await advanceApiLaunch(request)).budgetRefusedBeforeSend).not.toBe(true);
 });
 it("permits a known job's definitive budget failure, but not poll errors or transactions",async()=>{
  m.job.mockResolvedValue(job("lch_original"));
  const failed={id:"lch_original",status:"failed",error:{code:"budget_exhausted"}};
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(failed)));
  expect(await advanceApiLaunch(request)).toMatchObject({state:"failed",remoteId:"lch_original",budgetRefusedBeforeSend:true});
  for(const body of [{...failed,tx_hash:tx},{...failed,token},{...failed,status:"expired"}]){
   vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(body)));
   expect((await advanceApiLaunch(request)).budgetRefusedBeforeSend).not.toBe(true);
  }
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({error:{code:"budget_exhausted"}}),{status:429}));
  expect(await advanceApiLaunch(request)).toMatchObject({state:"pending",code:"budget_exhausted"});
 });
 it("uses a stable provider-valid 64-character key with owner/request separation",()=>{
  for(const id of ["x:123:launch","operator:pons-api-smoke:20261227","a".repeat(180),"日本語:"]){
   const value=ponsApiIdempotencyKey("x:123",id);
   expect(value).toMatch(/^[a-f0-9]{64}$/);
   expect(value).toBe(ponsApiIdempotencyKey("x:123",id));
   expect(value).not.toBe(ponsApiIdempotencyKey("x:456",id));
   expect(value).not.toBe(ponsApiIdempotencyKey("x:123",id+"next"));
  }
 });
 it("replays the identical payload/idempotency key after a lost response",async()=>{
  vi.mocked(fetch).mockRejectedValueOnce(new Error("timeout"));
  expect(await advanceApiLaunch(request)).toMatchObject({state:"pending",code:"NETWORK"});
  expect(await advanceApiLaunch(request)).toMatchObject({state:"pending",remoteId:"lch_original"});
  const calls=vi.mocked(fetch).mock.calls;
  expect(calls[0][1]?.body).toBe(calls[1][1]?.body);
  expect(new Headers(calls[0][1]?.headers).get("idempotency-key")).toBe(new Headers(calls[1][1]?.headers).get("idempotency-key"));
  expect(new Headers(calls[0][1]?.headers).get("idempotency-key")).toMatch(/^[a-f0-9]{64}$/);
 });
 it("treats a rejected internal header as an internal error, not bad token details",async()=>{
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({error:{code:"invalid_params",message:"Idempotency-Key must be 1 to 64 letters, digits, - or _"}}),{status:400}));
  const result=await advanceApiLaunch(request);
  expect(result).toMatchObject({state:"failed",code:"internal_request_invalid"});
  expect(JSON.stringify(result)).not.toContain("Idempotency-Key must");
  expect(fetch).toHaveBeenCalledTimes(1);
 });
 it("never adds a launch idempotency header to a saved-job poll",async()=>{
  m.job.mockResolvedValue(job("lch_original"));await advanceApiLaunch(request);
  expect(new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers).has("idempotency-key")).toBe(false);
 });
 it("polls the saved remote job and never sends another POST",async()=>{
  m.job.mockResolvedValue(job("lch_original"));await advanceApiLaunch(request);
  expect(fetch).toHaveBeenCalledWith("https://launchapi.ponsfamily.com/v1/launches/lch_original",expect.objectContaining({method:"GET"}));
  expect(vi.mocked(fetch).mock.calls[0][1]?.body).toBeUndefined();
 });
 it("does not trust a changed payload or a different wallet binding",async()=>{
  m.job.mockResolvedValue({...job(),payloadHash:"0".repeat(64)});await expect(advanceApiLaunch(request)).rejects.toThrow("INVALID_JOB");expect(fetch).not.toHaveBeenCalled();
  m.binding.mockResolvedValue({address:address(8)});await expect(advanceApiLaunch(request)).rejects.toThrow("BINDING_MISMATCH");expect(fetch).not.toHaveBeenCalled();
 });
 it("keeps the remote job on an HTTP poll failure",async()=>{
  m.job.mockResolvedValue(job("lch_original"));vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({error:{code:"unavailable"}}),{status:503}));
  expect(await advanceApiLaunch(request)).toMatchObject({state:"pending",code:"unavailable"});
 });
 it("returns a terminal expiry without resubmitting",async()=>{
  m.job.mockResolvedValue(job("lch_original"));vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({id:"lch_original",status:"expired"})));
  expect(await advanceApiLaunch(request)).toMatchObject({state:"failed",code:"expired",remoteId:"lch_original"});expect(fetch).toHaveBeenCalledTimes(1);
 });
 function confirmed(wrongOwner=false){
  m.job.mockResolvedValue(job("lch_original"));
  const event={token,deployer:sender,pairToken:zeroAddress};
  const log={address:PONS_V3_FACTORY,topics:encodeEventTopics({abi:ponsV3FactoryAbi,eventName:"TokenLaunchedInstant",args:event}),data:encodeAbiParameters([{type:"uint256"},{type:"uint256"},{type:"int24"}],[0n,123n,0])};
  m.rpc={getChainId:async()=>4663,getTransactionReceipt:async()=>({status:"success",to:PONS_V3_FACTORY,from:sender,blockNumber:123n,logs:[log]}),
   readContract:async({functionName}:{functionName:string})=>functionName==="name"?"Example":functionName==="symbol"?"EXAMPLE":functionName==="hookOf"?hook:
    {exists:true,phase:2,token,deployer:sender,creatorFeeRecipient:wrongOwner?sender:owner,pairToken:zeroAddress,creatorTaxBps:0,buybackEnabled:false,poolFee:0,tickSpacing:200}};
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({id:"lch_original",status:"confirmed",version:"v3",token,tx_hash:tx,pool_id:ponsPoolId(token,zeroAddress,0,200,hook)})));
 }
 it("confirms only a receipt/event matching the intended wallet and pool",async()=>{
  confirmed();expect(await advanceApiLaunch(request)).toMatchObject({state:"confirmed",tokenAddress:token,transactionHash:tx,positionId:"123"});
 });
 it("does not publish success when the creator fees belong to another wallet",async()=>{
  confirmed(true);expect(await advanceApiLaunch(request)).toMatchObject({state:"pending",code:"CONFIRMATION_UNVERIFIED"});
 });
 it("accepts only attached X image URLs, never arbitrary URLs or redirects",async()=>{
  const base={ownerReference:"x:123",walletRef:owner,name:"Example",symbol:"EXAMPLE",pairToken:zeroAddress,socials:payload.socials};
  for(const mediaUrl of ["http://pbs.twimg.com/image.png","https://127.0.0.1/image.png","https://pbs.twimg.com.evil.test/image.png","https://user:secret@pbs.twimg.com/image.png"])
   await expect(prepareApiLaunch({...base,mediaUrl})).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
 });
});
