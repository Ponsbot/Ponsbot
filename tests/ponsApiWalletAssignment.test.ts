import {afterEach,describe,expect,it,vi} from "vitest";
import {beginWalletProvisioning,finishWalletProvisioning,reserveWalletRequest} from "../convex/wallets";
import {importReserve,signerBinding} from "../convex/ponsApiWallets";
import {abandon,lease,storeResult} from "../convex/ponsApiLaunches";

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
afterEach(()=>vi.unstubAllEnvs());
async function setup(){const db=database();vi.stubEnv("WALLET_SIGNER_TOKEN",secret);
 await invoke(importReserve,{db},{...reserve,secret});
 await db.insert("xReplyUsers",{xUserId:"123",username:"alice",walletStatus:"none",updatedAt:Date.now()});
 return db;
}
describe("new user reserve assignment",()=>{
 it("never replaces an existing wallet, even if its user pointer was lost",async()=>{
  const db=await setup(),oldId=await db.insert("cryptoWallets",{ownerXUserId:"123",address:second,chainId:4663});
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"123"})).toMatchObject({needed:false,walletId:oldId});
  expect(await db.query("ponsApiWalletReserves").first()).toMatchObject({status:"ready"});
 });
 it("claims exactly one reserve and reuses it after a worker/provisioning retry",async()=>{
  const db=await setup();
  expect(await invoke(beginWalletProvisioning,{db},{xUserId:"123"})).toMatchObject({needed:true});
  const user=await db.query("xReplyUsers").first();await db.patch(user!._id,{walletStatus:"none"});
  await invoke(beginWalletProvisioning,{db},{xUserId:"123"});
  expect(await db.query("ponsApiWalletReserves").collect()).toHaveLength(1);
  expect(await db.query("ponsApiWalletReserves").first()).toMatchObject({status:"assigned",ownerXUserId:"123"});
  await expect(invoke(finishWalletProvisioning,{db},{xUserId:"123",address:second,signerWalletRef:second})).rejects.toThrow("binding mismatch");
  const id=await invoke<string>(finishWalletProvisioning,{db},{xUserId:"123",address,signerWalletRef:address});
  expect(await db.get(id)).toMatchObject({address,ownerXUserId:"123",ponsApiReserveId:expect.any(String)});
 });
 it("does not share a reserve or silently fall back when exhausted",async()=>{
  const db=await setup();await invoke(beginWalletProvisioning,{db},{xUserId:"123"});
  await db.insert("xReplyUsers",{xUserId:"456",username:"bob",walletStatus:"none"});
  await expect(invoke(beginWalletProvisioning,{db},{xUserId:"456"})).rejects.toThrow("PONS_API_WALLET_POOL_EMPTY");
 });
 it("does not expose bindings without the server credential",async()=>{
  const db=await setup();await invoke(beginWalletProvisioning,{db},{xUserId:"123"});
  await expect(invoke(signerBinding,{db},{secret:"wrong",ownerReference:"x:123"})).rejects.toThrow("Unauthorized");
  expect(await invoke(signerBinding,{db},{secret,ownerReference:"x:456"})).toBeNull();
  expect(await invoke(signerBinding,{db},{secret,ownerReference:"x:123"})).toMatchObject({address,accountName:reserve.accountName});
 });
 it("imports idempotently but rejects account/key replacement",async()=>{
  const db=await setup();expect(await invoke(importReserve,{db},{...reserve,secret})).toEqual({imported:false});
  await expect(invoke(importReserve,{db},{...reserve,secret,keyFingerprint:"b".repeat(64)})).rejects.toThrow("identity conflict");
 });
 it("resumes an existing API job rather than inserting a second request",async()=>{
  const db=await setup();const request={requestId:"x:post:launch",sourcePostId:"post",ownerXUserId:"123",walletId:"wallet",kind:"launch",normalizedJson:"same",status:"simulating"};
  await db.insert("walletRequests",request);await db.insert("ponsApiLaunches",{requestId:request.requestId,status:"pending"});
  expect(await invoke(reserveWalletRequest,{db},request)).toMatchObject({inserted:true,retried:true});
  await expect(invoke(reserveWalletRequest,{db},{...request,ownerXUserId:"456"})).rejects.toThrow("identity mismatch");
 });
});
describe("API job recovery and concurrency",()=>{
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
});
