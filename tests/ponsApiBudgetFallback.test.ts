import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {getFunctionName} from "convex/server";
const m=vi.hoisted(()=>({balance:vi.fn()}));
vi.mock("../lib/wallet-native-gas",async original=>({...await original<typeof import("../lib/wallet-native-gas")>(),requireWalletNativeGas:m.balance}));
import * as jobs from "../convex/ponsApiLaunches";
import {executeCommand,updateWalletRequest} from "../convex/wallets";
import {ponsApiFailureMessage} from "../lib/pons-launch-api-policy";
import {advanceGuidedLaunch,decodeGuidedLaunchState} from "../lib/guided-launch-workflow";
import {guidedHelpContext,claimGuidedLaunchStep} from "../convex/xReplies";
import {normalizeLaunchFeeOptions} from "../convex/walletCommands";

type Row=Record<string,unknown>&{_id:string};
function database(){
 const tables=new Map<string,Row[]>();let n=0;
 const table=(s:string)=>{if(!tables.has(s))tables.set(s,[]);return tables.get(s)!;};
 const get=(id:string)=>[...tables.values()].flat().find(r=>r._id===id)||null;
 return {get:async(id:string)=>get(id),insert:async(t:string,value:Record<string,unknown>)=>{const id=t+"-"+(++n);table(t).push({...value,_id:id});return id;},
  patch:async(id:string,value:Record<string,unknown>)=>{const r=get(id);if(!r)throw Error("missing row");Object.assign(r,value);},
  query:(t:string)=>{const fs:Array<(r:Row)=>boolean>=[];const index={eq:(k:string,v:unknown)=>{fs.push(r=>r[k]===v);return index;}};
   const rows=()=>table(t).filter(r=>fs.every(f=>f(r)));const q={withIndex:(_n:string,fn?:(x:typeof index)=>unknown)=>{fn?.(index);return q;},
    unique:async()=>{if(rows().length>1)throw Error("duplicate");return rows()[0]||null;},first:async()=>rows()[0]||null};return q;},
 };
}
const invoke=<T=unknown>(fn:unknown,ctx:unknown,args:unknown):Promise<T>=>(fn as {_handler:(c:unknown,a:unknown)=>Promise<T>})._handler(ctx,args);
const requestId="x:post:launch",owner="123",address=`0x${"1".repeat(40)}`,hash=`0x${"a".repeat(64)}`;
const command={kind:"launch",launchMode:"pons",name:"Example",symbol:"EXAMPLE",creatorTaxBps:250,nativeBuybackEnabled:true};
const sourceText="launch Example $EXAMPLE, creator tax 2.5%, enable native buyback";
async function setup(){
 const db=database();await db.insert("xReplyUsers",{xUserId:owner,username:"alice",verified:true});
 const walletId=await db.insert("cryptoWallets",{address,ownerXUserId:owner,status:"active",ponsApiReserveId:"reserve"});
 const rid=await db.insert("walletRequests",{requestId,sourcePostId:"post",ownerXUserId:owner,walletId,kind:"launch",status:"simulating",source:"x",normalizedJson:JSON.stringify(command)});
 const jid=await db.insert("ponsApiLaunches",{requestId,ownerXUserId:owner,walletId,status:"failed",checks:1,errorCode:"budget_exhausted",nextCheckAt:0,
  sourceText,mediaUrl:"https://pbs.twimg.com/example.png",resultJson:JSON.stringify({state:"failed",code:"budget_exhausted",budgetRefusedBeforeSend:true})});
 const iid=await db.insert("xReplyInteractions",{postId:"post",authorXUserId:owner,status:"processing"});
 const enqueue=vi.fn(),execute=vi.fn(),reconcile=vi.fn();
 const scheduler={runAfter:vi.fn()};
 const ctx={db,scheduler,
  runQuery:async(ref:never,args:{requestId?:string})=>{
   const name=getFunctionName(ref);
   if(name==="ponsApiLaunches:context")return invoke(jobs.context,ctx,args);
   if(name==="wallets:getWalletRequest")return db.get(rid);
   if(name==="wallets:getReconciliationContext")return {request:await db.get(rid),wallet:await db.get(walletId),transaction:await db.query("walletTransactions").first()};
   if(name==="xReplies:getRetryContext")return {user:{xUserId:owner},interaction:await db.get(iid)};
   throw Error("Unexpected query "+name);
  },
  runMutation:async(ref:never,args:unknown)=>{
   const name=getFunctionName(ref);
   if(name==="xReplyQueue:enqueue")return enqueue(args);
   if(name==="wallets:updateWalletRequest")return invoke(updateWalletRequest,ctx,args);
   const method=name.split(":")[1] as keyof typeof jobs;
   if(name.startsWith("ponsApiLaunches:")&&jobs[method])return invoke(jobs[method],ctx,args);
   throw Error("Unexpected mutation "+name);
  },
  runAction:async(ref:never,args:unknown)=>{
   const name=getFunctionName(ref);
   if(name==="wallets:executeCommand")return execute(args);
   if(name==="wallets:reconcileTransaction")return reconcile(args);
   if(name==="ponsApiLaunches:finish")return invoke(jobs.finish,ctx,args);
   throw Error("Unexpected action "+name);
  },
 };
 return {db,ctx,rid,jid,iid,enqueue,execute,reconcile,scheduler};
}
beforeEach(()=>{m.balance.mockReset().mockResolvedValue(10n**17n);});
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.unstubAllGlobals();});

describe("budget fallback lifecycle",()=>{
 it("binds an asynchronous pair rejection to a usable owner-only launch continuation",async()=>{
  const t=await setup();await t.db.patch(t.jid,{errorCode:"pair_not_approved",resultJson:JSON.stringify({state:"failed",code:"pair_not_approved",remoteId:"lch_original",remoteTerminal:true})});
  await invoke(jobs.finish,t.ctx,{requestId});
  expect(t.enqueue).toHaveBeenCalledWith(expect.objectContaining({text:expect.stringContaining("Reply with a different pairing asset")}));
  const interaction=await t.db.get(t.iid);const state=decodeGuidedLaunchState(String(interaction?.guidedHelpStateJson));
  expect(state).toMatchObject({phase:"pair",explicitMentionAuthorized:true,draft:{name:"Example",symbol:"EXAMPLE",creatorTaxBps:250,nativeBuybackEnabled:true,imageUrl:"https://pbs.twimg.com/example.png"}});
  await t.db.patch(t.iid,{responsePostId:"bot-pair-prompt",updatedAt:Date.now(),text:"@Ponsbotfamily launch Example $EXAMPLE"});
  expect(await invoke(guidedHelpContext,{db:t.db},{ownerXUserId:owner,parentPostId:"bot-pair-prompt"})).toMatchObject({operation:"launch",allowed:true});
  expect(await invoke(guidedHelpContext,{db:t.db},{ownerXUserId:"other",parentPostId:"bot-pair-prompt"})).toMatchObject({allowed:false});
  expect(await invoke(claimGuidedLaunchStep,{db:t.db},{ownerXUserId:"other",parentPostId:"bot-pair-prompt",consumerPostId:"other-reply"})).toBe(false);
  expect(await invoke(claimGuidedLaunchStep,{db:t.db},{ownerXUserId:owner,parentPostId:"bot-pair-prompt",consumerPostId:"reply"})).toBe(true);
  expect(await invoke(claimGuidedLaunchStep,{db:t.db},{ownerXUserId:owner,parentPostId:"bot-pair-prompt",consumerPostId:"sibling"})).toBe(false);
  let current=state!;
  for(const value of ["USDG","no","no"]){const next=advanceGuidedLaunch(current,value);expect(next.kind).toBe("prompt");if(next.kind!=="prompt")throw Error("Expected launch continuation");current=next.state;}
  const result=advanceGuidedLaunch(current,"confirm");expect(result.kind).toBe("execute");if(result.kind!=="execute")throw Error("Expected complete command");
  expect(normalizeLaunchFeeOptions(result.command,result.commandText)).toMatchObject({kind:"launch",name:"Example",symbol:"EXAMPLE",pairToken:"USDG",creatorTaxBps:250,nativeBuybackEnabled:true});
  expect(result.imageUrl).toBe("https://pbs.twimg.com/example.png");expect(t.execute).not.toHaveBeenCalled();
 });
 it.each(["wrong_owner","cancelled","published","finalized"])("does not reopen a %s API pairing chain",async reason=>{
  const t=await setup();await t.db.patch(t.jid,{errorCode:"pair_not_approved"});
  if(reason==="wrong_owner")await t.db.patch(t.iid,{authorXUserId:"other"});
  if(reason==="cancelled")await t.db.patch(t.iid,{commandKind:"operator_cancelled"});
  if(reason==="published")await t.db.patch(t.iid,{responsePostId:"already-posted"});
  if(reason==="finalized")await t.db.patch(t.jid,{finalizedAt:Date.now()});
  expect(await invoke(jobs.bindPairRecovery,t.ctx,{requestId})).toBe(false);
  expect((await t.db.get(t.iid))?.guidedHelpStateJson).toBeUndefined();
 });
 it.each(["budget_fallback","ordinary"])("executes the %s funded path without adding a vault or changing creator fees",async(mode)=>{
  vi.stubEnv("X_CRYPTO_EXECUTION_ENABLED","true");vi.stubEnv("WALLET_SIGNER_URL","https://signer.example");vi.stubEnv("WALLET_SIGNER_TOKEN","synthetic-token");
  vi.stubEnv("AUTOMATED_BUYBACK_BURN_ENABLED","true");vi.stubEnv("AUTOMATED_FEE_NEW_LAUNCH_ENROLLMENT_ENABLED","true");
  const token=`0x${"2".repeat(40)}`,zero=`0x${"0".repeat(40)}`,calls:Array<{path:string;body:Record<string,unknown>}>=[];
  vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
    const path=new URL(url).pathname,body=JSON.parse(String(init.body));calls.push({path,body});
    if(path==="/v1/transactions/launch-v3-preflight")return new Response(JSON.stringify({ready:true,launchFeeWei:"500000000000000"}));
    if(path==="/v1/transactions/prepare-launch")return new Response(JSON.stringify({preparedSalt:`0x${"a".repeat(64)}`,predictedTokenAddress:token,predictedCurveAddress:zero}));
    if(path==="/v1/transactions/execute")return new Response(JSON.stringify({status:"confirmed",transactionHash:hash,tokenAddress:token,poolAddress:zero,positionId:"123",poolId:`0x${"b".repeat(64)}`,blockNumber:"123",valueWei:"500000000000000"}));
    throw Error("Unexpected signer call "+path);
  }));
  const request:Row={_id:"request",requestId,sourcePostId:"post",ownerXUserId:owner,walletId:"wallet",kind:"launch",status:"simulating",source:"x",normalizedJson:JSON.stringify(command),...(mode==="budget_fallback"?{launchApiBudgetFallbackAt:1}:{}),launchProtocolVersion:3};
  const wallet={_id:"wallet",ownerXUserId:owner,address,signerWalletRef:address,...(mode==="budget_fallback"?{ponsApiReserveId:"reserve"}:{}),status:"active",chainId:4663};
  const mutations:string[]=[],actions:string[]=[],records:Array<Record<string,unknown>>=[];
  const ctx={
    runQuery:async(ref:never)=>{
      const name=getFunctionName(ref);
      if(name==="wallets:getXUserAndWallet")return {user:{username:"alice",verified:true},wallet};
      if(name==="wallets:getWalletRequest")return request;
      if(name==="registry:runtimeConfig")return {contracts:{pons_v2_factory:token,pons_v2_launch_router:token,swap_quoter:token,weth:token},pairs:[{address:zero,symbol:"ETH",pairApproved:true,active:true}]};
      throw Error("Unexpected query "+name);
    },
    runMutation:async(ref:never,args:Record<string,unknown>)=>{
      const name=getFunctionName(ref);mutations.push(name);
      if(name==="wallets:reserveWalletRequest")return {inserted:true,retried:mode==="budget_fallback",request};
      if(name==="wallets:acquireWalletExecutionLock")return true;
      if(name==="wallets:pinLaunchProtocol")return 3;
      if(name==="wallets:consumeWalletLimit")return {allowed:true};
      if(name==="freeLaunches:eligibility")return {eligible:false};
      if(name==="wallets:updateWalletRequest"){Object.assign(request,args);return;}
      if(name==="wallets:persistLaunchPrediction"){Object.assign(request,args);return;}
      if(name==="wallets:recordConfirmedExecution"){records.push(args);return;}
      if(["registry:ensureInitialized","wallets:releaseWalletExecutionLock"].includes(name))return;
      throw Error("Unexpected mutation "+name);
    },
    runAction:async(ref:never)=>{const name=getFunctionName(ref);actions.push(name);if(name==="ponsV2:refreshRegistry")return;throw Error("Unexpected action "+name);},
  };
  const result=await invoke<{ok:boolean;message:string}>(executeCommand,ctx,{requestId,sourcePostId:"post",xUserId:owner,source:"x",text:sourceText,mediaUrl:"https://pbs.twimg.com/example.png",parsedCommandJson:JSON.stringify(command)});
  expect(result.ok,result.message).toBe(true);
  const submitted=calls.find(c=>c.path==="/v1/transactions/execute")!.body;
  expect(submitted).toMatchObject({ownerReference:"x:123",walletRef:address,expectedFrom:address,requireSimulation:true,
    operation:{protocolVersion:3,creatorFeeRecipient:address,creatorTaxBps:250,nativeBuybackEnabled:true,name:"Example",symbol:"EXAMPLE",pairToken:zero}});
  expect(calls.find(c=>c.path==="/v1/transactions/launch-v3-preflight")!.body.requireFeeRoute).toBe(false);
  expect(actions).not.toContain("ponsApiLaunches:advance");
  expect(actions.some(n=>n.startsWith("automatedFeeEngine:"))).toBe(false);
  expect(mutations.some(n=>n.includes("reservePrelaunchEnrollment"))).toBe(false);
  expect(mutations.includes("wallets:consumeWalletLimit")).toBe(mode!=="budget_fallback");
  expect(records[0]).toMatchObject({requestId,launch:{creatorFeeRecipient:address,protocolVersion:3}});
 });
 it("retains the normal budget message for an empty/unavailable wallet, without executing",async()=>{
  const t=await setup();m.balance.mockRejectedValue(new Error("empty or unavailable"));
  await invoke(jobs.finish,t.ctx,{requestId});
  expect(t.execute).not.toHaveBeenCalled();
  expect((await t.db.get(t.jid))?.fundedFallbackAt).toBeUndefined();
  expect(t.enqueue).toHaveBeenCalledWith(expect.objectContaining({text:ponsApiFailureMessage("budget_exhausted"),ok:false}));
 });
 it("switches a funded request silently and publishes only its actual final confirmation",async()=>{
  const t=await setup();await invoke(jobs.finish,t.ctx,{requestId});
  expect(t.enqueue).not.toHaveBeenCalled();expect(t.execute).not.toHaveBeenCalled();
  expect((await t.db.get(t.rid))?.launchApiBudgetFallbackAt).toEqual(expect.any(Number));
  t.execute.mockImplementation(async()=>{await t.db.patch(t.rid,{status:"confirmed",transactionHash:hash,finalMessage:"✅ Success! Launched $EXAMPLE on Pons."});return {ok:true,message:"✅ Success! Launched $EXAMPLE on Pons.",transactionHash:hash};});
  await invoke(jobs.resumeBudgetFallback,t.ctx,{requestId});
  expect(t.execute).toHaveBeenCalledTimes(1);
  expect(t.execute).toHaveBeenCalledWith(expect.objectContaining({requestId,xUserId:owner,text:sourceText,parsedCommandJson:JSON.stringify(command),mediaUrl:"https://pbs.twimg.com/example.png"}));
  expect(t.enqueue).toHaveBeenCalledTimes(1);
  expect(t.enqueue).toHaveBeenCalledWith(expect.objectContaining({key:"post",text:"✅ Success! Launched $EXAMPLE on Pons.",ok:true,kind:"guided_execution"}));
  await invoke(jobs.resumeBudgetFallback,t.ctx,{requestId});
  expect(t.execute).toHaveBeenCalledTimes(1);expect(t.enqueue).toHaveBeenCalledTimes(1);
 });
 it("reconciles a prepared funded transaction rather than executing the launch again",async()=>{
  const t=await setup();await invoke(jobs.finish,t.ctx,{requestId});
  await t.db.patch(t.rid,{status:"broadcast",transactionHash:hash});
  await t.db.insert("walletTransactions",{requestId,status:"broadcast",transactionHash:hash});
  t.reconcile.mockImplementation(async()=>{await t.db.patch(t.rid,{status:"confirmed",finalMessage:"✅ Confirmed launch"});});
  await invoke(jobs.resumeBudgetFallback,t.ctx,{requestId});
  expect(t.reconcile).toHaveBeenCalledWith({requestId});expect(t.execute).not.toHaveBeenCalled();
  expect(t.enqueue).toHaveBeenCalledWith(expect.objectContaining({text:"✅ Confirmed launch",ok:true}));
 });
 it("retains a usable owner-bound funding/resume workflow if ETH does not cover actual gas and fee",async()=>{
  const t=await setup();await invoke(jobs.finish,t.ctx,{requestId});
  const text="⛽ Simulated gas and Pons launch fee for this transaction is 0.0006 ETH. Fund your wallet, then reply “resume”.\n\nPons's free-launch budget is unavailable, so this launch needs wallet-funded gas and the Pons launch fee.";
  t.execute.mockImplementation(async()=>{await t.db.patch(t.rid,{status:"failed",finalMessage:text});return {ok:false,message:text};});
  await invoke(jobs.resumeBudgetFallback,t.ctx,{requestId});
  const interaction=await t.db.get(t.iid);
  expect(JSON.parse(String(interaction?.guidedHelpStateJson))).toMatchObject({type:"gas_resume",sourceText,explicitMentionAuthorized:true});
  expect(JSON.parse(String(interaction?.parsedIntentJson))).toMatchObject({kind:"command",command});
  expect(interaction?.mediaUrl).toBe("https://pbs.twimg.com/example.png");
  expect(t.enqueue).toHaveBeenCalledWith(expect.objectContaining({text,ok:false}));
 });
 it("does not revive a finalized or operator-cancelled request",async()=>{
  const t=await setup();await t.db.patch(t.jid,{finalizedAt:Date.now()});await invoke(jobs.finish,t.ctx,{requestId});
  expect(m.balance).not.toHaveBeenCalled();expect(t.execute).not.toHaveBeenCalled();
  await t.db.patch(t.jid,{finalizedAt:undefined});await t.db.patch(t.rid,{status:"rejected",diagnosticCode:"operator_cancelled"});
  await invoke(jobs.finish,t.ctx,{requestId});expect(t.execute).not.toHaveBeenCalled();expect(t.enqueue).not.toHaveBeenCalled();
 });
});
