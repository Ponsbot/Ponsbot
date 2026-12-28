import {afterEach,describe,expect,it,vi} from "vitest";
import {beginWalletProvisioning,ensureWallet,finishWalletProvisioning,reserveWalletRequest} from "../convex/wallets";
import {importReserve,signerBinding} from "../convex/ponsApiWallets";
import {abandon,advance,beginBudgetFallback,deferPausedSubmission,lease,leaseBudgetFallback,rejectUnverified,signerJob,storeResult,tick} from "../convex/ponsApiLaunches";
import {getFunctionName} from "convex/server";

type Row=Record<string,unknown>&{_id:string};
function database(){
 const tables=new Map<string,Row[]>();let seq=0;
 const table=(name:string)=>{if(!tables.has(name))tables.set(name,[]);return tables.get(name)!;};
 const get=(id:string)=>[...tables.values()].flat().find(r=>r._id===id)||null;
 return {get:async(id:string)=>get(id),insert:async(name:string,value:Record<string,unknown>)=>{const id=`${name}-${++seq}`;table(name).push({...value,_id:id});return id;},
  patch:async(id:string,value:Record<string,unknown>)=>{const row=get(id);if(!row)throw new Error("missing");Object.assign(row,value);},
  query:(name:string)=>{const filters:Array<(r:Row)=>boolean>=[];
   const index={eq:(key:string,value:unknown)=>{filters.push(r=>r[key]===value);return index;}};
   const rows=()=>table(name).filter(r=>filters.every(f=>f(r)));
   const query={withIndex:(_name:string,fn?:(q:typeof index)=>unknown)=>{fn?.(index);return query;},first:async()=>rows()[0]||null,collect:async()=>rows(),
    unique:async()=>{if(rows().length>1)throw new Error("nonunique");return rows()[0]||null;}};return query;},
 };
}
const invoke=<T=unknown>(fn:unknown,ctx:unknown,args:unknown):Promise<T>=>(fn as {_handler:(ctx:unknown,args:unknown)=>Promise<T>})._handler(ctx,args);
const address=`0x${"1".repeat(40)}`,second=`0x${"2".repeat(40)}`;
const reserve={address,accountName:"ponsbot-api-0123456789abcdef-1",encryptedApiKey:"v1.abcdefgh.abcdefghijklmnop.abcdefgh",keyFingerprint:"a".repeat(64),apiVerifiedAt:Date.now()};
const secret="synthetic-server-credential-".repeat(3);
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
async function setup(){const db=database();vi.stubEnv("WALLET_SIGNER_TOKEN",secret);
 await invoke(importReserve,{db},{...reserve,secret});
 await db.insert("xReplyUsers",{xUserId:"123",username:"alice",verified:true,walletStatus:"none",updatedAt:Date.now()});
 return db;
}
describe("new user reserve assignment",()=>{
 it("rejects an unverified first launch without assigning a reserve",async()=>{
  const db=await setup(),user=await db.query("xReplyUsers").first();
  await db.patch(user!._id,{verified:false});
  await expect(invoke(beginWalletProvisioning,{db},{xUserId:"123",forLaunch:true})).rejects.toThrow("Only verified X accounts");
  expect(await db.query("ponsApiWalletReserves").first()).toMatchObject({status:"ready"});
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"123"})).toMatchObject({needed:true});
 });
 it("never replaces an existing wallet, even if its user pointer was lost",async()=>{
  const db=await setup(),oldId=await db.insert("cryptoWallets",{ownerXUserId:"123",address:second,chainId:4663});
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"123",forLaunch:true})).toMatchObject({needed:false,walletId:oldId});
  expect(await db.query("ponsApiWalletReserves").first()).toMatchObject({status:"ready"});
 });
 it("claims exactly one reserve and reuses it after a worker/provisioning retry",async()=>{
  const db=await setup();
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"123",forLaunch:true})).toMatchObject({needed:true});
  const user=await db.query("xReplyUsers").first();await db.patch(user!._id,{walletStatus:"none"});
  await invoke(beginWalletProvisioning,{db},{xUserId:"123"});
  expect(await db.query("ponsApiWalletReserves").collect()).toHaveLength(1);
  expect(await db.query("ponsApiWalletReserves").first()).toMatchObject({status:"assigned",ownerXUserId:"123"});
  await expect(invoke(finishWalletProvisioning,{db},{xUserId:"123",address:second,signerWalletRef:second})).rejects.toThrow("binding mismatch");
  const id=await invoke<string>(finishWalletProvisioning,{db},{xUserId:"123",address,signerWalletRef:address});
  expect(await db.get(id)).toMatchObject({address,ownerXUserId:"123",ponsApiReserveId:expect.any(String)});
 });
 it("does not share a reserve or silently fall back when exhausted",async()=>{
  const db=await setup();await invoke(beginWalletProvisioning,{db},{xUserId:"123",forLaunch:true});
  await db.insert("xReplyUsers",{xUserId:"456",username:"bob",verified:true,walletStatus:"none"});
  await expect(invoke(beginWalletProvisioning,{db},{xUserId:"456",forLaunch:true})).rejects.toThrow("PONS_API_WALLET_POOL_EMPTY");
 });
 it("does not expose bindings without the server credential",async()=>{
  const db=await setup();await invoke(beginWalletProvisioning,{db},{xUserId:"123",forLaunch:true});
  await expect(invoke(signerBinding,{db},{secret:"wrong",ownerReference:"x:123"})).rejects.toThrow("Unauthorized");
  expect(await invoke(signerBinding,{db},{secret,ownerReference:"x:456"})).toBeNull();
  expect(await invoke(signerBinding,{db},{secret,ownerReference:"x:123"})).toMatchObject({address,accountName:reserve.accountName});
 });
 it("imports idempotently but rejects account/key replacement",async()=>{
  const db=await setup();expect(await invoke(importReserve,{db},{...reserve,secret})).toEqual({imported:false});
  await expect(invoke(importReserve,{db},{...reserve,secret,keyFingerprint:"b".repeat(64)})).rejects.toThrow("identity conflict");
 });
 it.each([undefined,false])("defaults non-launch provisioning to a regular wallet (flag %s)",async forLaunch=>{
  const db=await setup();
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"123",...(forLaunch===undefined?{}:{forLaunch})})).toMatchObject({needed:true});
  expect(await db.query("xReplyUsers").first()).toMatchObject({walletProvisioningMode:"regular"});
  expect(await db.query("ponsApiWalletReserves").first()).toMatchObject({status:"ready"});
  const id=await invoke<string>(finishWalletProvisioning,{db},{xUserId:"123",address:second,signerWalletRef:second});
  expect(await db.get(id)).toMatchObject({address:second,ownerXUserId:"123"});
  expect((await db.get(id))?.ponsApiReserveId).toBeUndefined();
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"123",forLaunch:true})).toMatchObject({needed:false,walletId:id});
  expect(await db.query("ponsApiWalletReserves").first()).toMatchObject({status:"ready"});
 });
 it("does not upgrade a failed regular provisioning attempt when retried by a launch",async()=>{
  const db=await setup();await invoke(beginWalletProvisioning,{db},{xUserId:"123"});
  const user=await db.query("xReplyUsers").first();await db.patch(user!._id,{walletStatus:"none"});
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"123",forLaunch:true})).toMatchObject({needed:true});
  expect(await db.query("xReplyUsers").first()).toMatchObject({walletProvisioningMode:"regular"});
  expect(await db.query("ponsApiWalletReserves").first()).toMatchObject({status:"ready"});
 });
 it("does not change regular identity when a launch arrives during its provisioning lease",async()=>{
  const db=await setup();await invoke(beginWalletProvisioning,{db},{xUserId:"123"});
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"123",forLaunch:true})).toEqual({needed:false});
  expect(await db.query("xReplyUsers").first()).toMatchObject({walletProvisioningMode:"regular"});
  expect(await db.query("ponsApiWalletReserves").first()).toMatchObject({status:"ready"});
 });
 it("keeps launch-first API identity when a non-launch request retries after lease expiry",async()=>{
  const db=await setup();await invoke(beginWalletProvisioning,{db},{xUserId:"123",forLaunch:true});
  const user=await db.query("xReplyUsers").first();await db.patch(user!._id,{updatedAt:0});
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"123"})).toMatchObject({needed:true});
  expect(await db.query("xReplyUsers").first()).toMatchObject({walletProvisioningMode:"pons_api"});
  expect(await db.query("ponsApiWalletReserves").first()).toMatchObject({status:"assigned",ownerXUserId:"123"});
 });
 it("allows regular provisioning even when the API pool is exhausted",async()=>{
  const db=await setup();await invoke(beginWalletProvisioning,{db},{xUserId:"123",forLaunch:true});
  await db.insert("xReplyUsers",{xUserId:"456",username:"bob",walletStatus:"none"});
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"456"})).toMatchObject({needed:true});
  expect((await db.query("xReplyUsers").collect()).find(r=>r.xUserId==="456")).toMatchObject({walletProvisioningMode:"regular"});
  expect(await invoke(signerBinding,{db},{secret,ownerReference:"x:456"})).toBeNull();
 });
 it("preserves pre-update assigned API reserves without requiring a launch flag",async()=>{
  const db=await setup();const row=await db.query("ponsApiWalletReserves").first();
  await db.patch(row!._id,{status:"assigned",ownerXUserId:"123"});
  await invoke(beginWalletProvisioning,{db},{xUserId:"123"});
  expect(await db.query("xReplyUsers").first()).toMatchObject({walletProvisioningMode:"pons_api"});
  await expect(invoke(finishWalletProvisioning,{db},{xUserId:"123",address:second,signerWalletRef:second})).rejects.toThrow("binding mismatch");
 });
 it.each([undefined,true])("forwards launch intent to the serializable provisioning mutation (flag %s)",async forLaunch=>{
  const runMutation=vi.fn().mockRejectedValue(new Error("stop before signing"));
  await expect(invoke(ensureWallet,{runQuery:vi.fn().mockResolvedValue({wallet:null}),runMutation},{xUserId:"123",...(forLaunch?{forLaunch}:{})})).rejects.toThrow("stop before signing");
  expect(runMutation.mock.calls[0][1]).toEqual({xUserId:"123",...(forLaunch?{forLaunch:true}:{})});
 });
 it("resumes an existing API job rather than inserting a second request",async()=>{
  const db=await setup();const request={requestId:"x:post:launch",sourcePostId:"post",ownerXUserId:"123",walletId:"wallet",kind:"launch",normalizedJson:"same",status:"simulating"};
  await db.insert("walletRequests",request);await db.insert("ponsApiLaunches",{requestId:request.requestId,status:"pending"});
  expect(await invoke(reserveWalletRequest,{db},request)).toMatchObject({inserted:true,retried:true});
  await expect(invoke(reserveWalletRequest,{db},{...request,ownerXUserId:"456"})).rejects.toThrow("identity mismatch");
 });
});
describe("API job recovery and concurrency",()=>{
 it("holds an unsent API job while execution is paused without spending retry attempts",async()=>{
  vi.stubEnv("X_CRYPTO_EXECUTION_ENABLED","false");const db=database();
  const id=await db.insert("ponsApiLaunches",{requestId:"r",status:"prepared",checks:0,nextCheckAt:0});
  const runAction=vi.fn();const ctx={db,runQuery:vi.fn().mockResolvedValue({request:{ownerXUserId:"123",status:"simulating"},wallet:{address},job:await db.get(id)}),
   runMutation:async(ref:Parameters<typeof getFunctionName>[0],args:unknown)=>{expect(getFunctionName(ref)).toBe("ponsApiLaunches:deferPausedSubmission");return invoke(deferPausedSubmission,{db},args);},runAction};
  await invoke(tick,ctx,{requestId:"r"});expect(runAction).not.toHaveBeenCalled();
  expect(await db.get(id)).toMatchObject({status:"prepared",checks:0});expect(Number((await db.get(id))?.nextCheckAt)).toBeGreaterThan(Date.now());
  vi.stubEnv("X_CRYPTO_EXECUTION_ENABLED","true");expect(await invoke(deferPausedSubmission,{db},{requestId:"r"})).toBe(false);
 });
 it("refuses a new API job before preparation while execution is paused",async()=>{
  vi.stubEnv("X_CRYPTO_EXECUTION_ENABLED","false");const ctx={runQuery:vi.fn().mockResolvedValue({request:{},job:null}),runMutation:vi.fn(),runAction:vi.fn(),storage:{store:vi.fn()}};
  await invoke(advance,ctx,{requestId:"r"});
  expect(ctx.runMutation).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({status:"failed",diagnosticCode:"PONS_API_EXECUTION_PAUSED"}));
  expect(ctx.runAction).not.toHaveBeenCalled();expect(ctx.storage.store).not.toHaveBeenCalled();
 });
 it("denies unsent payload release during pause but permits polling an existing remote job",async()=>{
  vi.stubEnv("X_CRYPTO_EXECUTION_ENABLED","false");vi.stubEnv("WALLET_SIGNER_TOKEN",secret);
  const job={status:"pending",payloadStorageId:"payload",payloadHash:"hash",remoteId:undefined as string|undefined};
  const ctx={runQuery:vi.fn().mockResolvedValue({request:{ownerXUserId:"123"},job}),storage:{get:vi.fn().mockResolvedValue(new Blob(['{"name":"Example"}']))}};
  await expect(invoke(signerJob,ctx,{secret,requestId:"r",ownerReference:"x:123"})).rejects.toThrow("PONS_API_EXECUTION_PAUSED");
  expect(ctx.storage.get).not.toHaveBeenCalled();job.remoteId="lch_existing";
  expect(await invoke(signerJob,ctx,{secret,requestId:"r",ownerReference:"x:123"})).toMatchObject({remoteId:"lch_existing",payloadHash:"hash"});
 });
 it("continues checking a submitted API job while execution is paused",async()=>{
  vi.stubEnv("X_CRYPTO_EXECUTION_ENABLED","false");vi.stubEnv("WALLET_SIGNER_URL","https://signer.example");vi.stubEnv("WALLET_SIGNER_TOKEN",secret);vi.stubEnv("AUTOMATED_FEE_ENROLLMENT_SECRET",secret);
  const db=database();const id=await db.insert("ponsApiLaunches",{requestId:"r",status:"pending",remoteId:"lch_existing",checks:1,nextCheckAt:0});
  const fetchMock=vi.fn(async()=>new Response(JSON.stringify({state:"failed",code:"expired",remoteId:"lch_existing",remoteTerminal:true})));vi.stubGlobal("fetch",fetchMock);
  const scheduler={runAfter:vi.fn()};const ctx={db,scheduler,runQuery:vi.fn().mockResolvedValue({request:{ownerXUserId:"123",status:"simulating"},wallet:{ownerXUserId:"123",address},job:await db.get(id)}),
   runMutation:async(ref:Parameters<typeof getFunctionName>[0],args:unknown)=>{const name=getFunctionName(ref);if(name==="ponsApiLaunches:lease")return invoke(lease,{db},args);if(name==="ponsApiLaunches:storeResult")return invoke(storeResult,{db,scheduler},args);throw Error("Unexpected mutation "+name);}};
  await invoke(tick,ctx,{requestId:"r"});expect(fetchMock).toHaveBeenCalledTimes(1);expect(await db.get(id)).toMatchObject({status:"failed",remoteId:"lch_existing"});
 });
 async function budgetSetup(){
  const db=await setup();const walletId=await db.insert("cryptoWallets",{ownerXUserId:"123",address,status:"active",ponsApiReserveId:"reserve"});
  const requestId="x:budget:launch",result={state:"failed",code:"budget_exhausted",budgetRefusedBeforeSend:true};
  const request=await db.insert("walletRequests",{requestId,ownerXUserId:"123",walletId,kind:"launch",status:"simulating"});
  const job=await db.insert("ponsApiLaunches",{requestId,ownerXUserId:"123",walletId,status:"failed",errorCode:"budget_exhausted",checks:1,
   sourceText:"launch Example $EXAMPLE",mediaUrl:"https://pbs.twimg.com/image.png",resultJson:JSON.stringify(result),nextCheckAt:0});
  return {db,requestId,request,job};
 }
 it("pins funded fallback once on the same request, then leases only one worker",async()=>{
  const {db,requestId,request,job}=await budgetSetup();
  expect(await invoke(beginBudgetFallback,{db},{requestId})).toBe(true);
  const first=await db.get(job);expect(first?.fundedFallbackAt).toEqual(expect.any(Number));
  expect(await db.get(request)).toMatchObject({status:"simulating",launchProtocolVersion:3,launchApiBudgetFallbackAt:first?.fundedFallbackAt});
  expect(await invoke(beginBudgetFallback,{db},{requestId})).toBe(true);
  expect((await db.get(job))?.fundedFallbackAt).toBe(first?.fundedFallbackAt);
  expect(await invoke(leaseBudgetFallback,{db},{requestId})).toMatchObject({leaseUntil:expect.any(Number)});
  expect(await invoke(leaseBudgetFallback,{db},{requestId})).toBeNull();
 });
 it.each(["uncertain","already_signed","finalized","cancelled","unverified"])("refuses unsafe fallback %s",async reason=>{
  const {db,requestId,request,job}=await budgetSetup();
  if(reason==="uncertain")await db.patch(job,{checks:2});
  if(reason==="already_signed")await db.insert("walletTransactions",{requestId,status:"prepared"});
  if(reason==="finalized")await db.patch(job,{finalizedAt:Date.now()});
  if(reason==="cancelled")await db.patch(request,{status:"rejected",diagnosticCode:"operator_cancelled"});
  if(reason==="unverified"){const user=await db.query("xReplyUsers").first();await db.patch(user!._id,{verified:false});}
  expect(await invoke(beginBudgetFallback,{db},{requestId})).toBe(false);
  expect((await db.get(request))?.launchApiBudgetFallbackAt).toBeUndefined();
 });
 it("retains an uncertainty barrier if a budget error follows a lost earlier submission",async()=>{
  const db=database(),scheduler={runAfter:vi.fn()};
  const id=await db.insert("ponsApiLaunches",{requestId:"lost",status:"pending",nextCheckAt:0,checks:1});
  const l=await invoke<{leaseUntil:number}>(lease,{db},{requestId:"lost"});
  await invoke(storeResult,{db,scheduler},{requestId:"lost",leaseUntil:l.leaseUntil,resultJson:JSON.stringify({state:"failed",code:"budget_exhausted",budgetRefusedBeforeSend:true})});
  expect(await db.get(id)).toMatchObject({status:"review"});
 });
 it.each([0,1])("blocks an unverified unsent job without risking a duplicate after %s attempts",async checks=>{
  const db=await setup(),user=await db.query("xReplyUsers").first();await db.patch(user!._id,{verified:false});
  const id=await db.insert("ponsApiLaunches",{requestId:"unverified",ownerXUserId:"123",status:"prepared",checks,nextCheckAt:0});
  expect(await invoke(rejectUnverified,{db},{requestId:"unverified"})).toBe(true);
  expect(await db.get(id)).toMatchObject({status:checks?"review":"failed",errorCode:"account_not_verified"});
  expect(await invoke(lease,{db},{requestId:"unverified"})).toBeNull();
 });
 it("still reconciles a submitted launch after account verification changes",async()=>{
  const db=await setup(),user=await db.query("xReplyUsers").first();await db.patch(user!._id,{verified:false});
  const id=await db.insert("ponsApiLaunches",{requestId:"sent",ownerXUserId:"123",status:"pending",checks:1,remoteId:"lch_sent"});
  expect(await invoke(rejectUnverified,{db},{requestId:"sent"})).toBe(false);
  expect(await db.get(id)).toMatchObject({status:"pending",remoteId:"lch_sent"});
 });
 it.each([0,1])("retires a cancelled job without reviving it after %s attempts",async checks=>{
  const db=database();const id=await db.insert("ponsApiLaunches",{requestId:"cancelled",status:"pending",checks});
  await invoke(abandon,{db},{requestId:"cancelled"});
  expect(await db.get(id)).toMatchObject({status:checks?"review":"failed",finalizedAt:expect.any(Number)});
  expect(await invoke(lease,{db},{requestId:"cancelled"})).toBeNull();
 });
 it("leases one worker and accepts only its result",async()=>{
  const db=database(),scheduler={runAfter:vi.fn()};
  const id=await db.insert("ponsApiLaunches",{requestId:"r",status:"prepared",nextCheckAt:0,checks:0});
  const first=await invoke<{leaseUntil:number}>(lease,{db},{requestId:"r"});
  expect(first.leaseUntil).toBeGreaterThan(Date.now());expect(await invoke(lease,{db},{requestId:"r"})).toBeNull();
  await invoke(storeResult,{db,scheduler},{requestId:"r",leaseUntil:1,resultJson:JSON.stringify({state:"confirmed"})});
  expect(await db.get(id)).toMatchObject({status:"prepared"});
  await invoke(storeResult,{db,scheduler},{requestId:"r",leaseUntil:first.leaseUntil,resultJson:JSON.stringify({state:"failed",code:"expired",remoteId:"lch_test"})});
  expect(await db.get(id)).toMatchObject({status:"failed",remoteId:"lch_test"});expect(await invoke(lease,{db},{requestId:"r"})).toBeNull();
 });
 it("preserves the original job on rate limiting and schedules backoff",async()=>{
  const db=database(),scheduler={runAfter:vi.fn()};await db.insert("ponsApiLaunches",{requestId:"r",status:"pending",nextCheckAt:0,checks:0,remoteId:"lch_original"});
  const acquired=await invoke<{leaseUntil:number}>(lease,{db},{requestId:"r"});
  await invoke(storeResult,{db,scheduler},{requestId:"r",leaseUntil:acquired.leaseUntil,resultJson:JSON.stringify({state:"failed",code:"rate_limited",waitMs:45000})});
  expect(await db.query("ponsApiLaunches").first()).toMatchObject({status:"pending",remoteId:"lch_original"});expect(scheduler.runAfter.mock.calls[0][0]).toBeGreaterThanOrEqual(44000);
 });
 it.each([true,undefined])("finishes a known remote terminal transient-code failure (wire marker %s)",async remoteTerminal=>{
  const db=database(),scheduler={runAfter:vi.fn()};const id=await db.insert("ponsApiLaunches",{requestId:"r",status:"pending",remoteId:"lch_original",leaseUntil:1,checks:2});
  await invoke(storeResult,{db,scheduler},{requestId:"r",leaseUntil:1,resultJson:JSON.stringify({state:"failed",code:"sponsor_paused",remoteId:"lch_original",remoteTerminal})});
  expect(await db.get(id)).toMatchObject({status:"failed",remoteId:"lch_original"});
  expect(scheduler.runAfter.mock.calls[0][0]).toBe(0);
 });
});
