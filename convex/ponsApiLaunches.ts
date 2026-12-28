import { v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { authorizePonsApiServer } from "./ponsApiWallets";
import { signerRequest } from "./automatedFeeEngine";
import { apiRetryable, canFundBudgetFallback, ponsApiFailureMessage } from "../lib/pons-launch-api-policy";
import { transactionMessage } from "./wallets";
import type { WalletCommand } from "./walletCommands";
import type { ApiAdvanceResult } from "../lib/pons-launch-api-policy";
import { PONS_V3_FACTORY } from "../lib/pons-v3";
import { guidedHelpCommandKind, isGuidedHelpPendingCommandKind, withGuidedHelpCompletion } from "../lib/guided-help-workflow";
import { guidedLaunchPairRecoveryState } from "../lib/guided-launch-workflow";
import { launchAccountRejection } from "../lib/launch-account-policy";
import { requireWalletNativeGas } from "../lib/wallet-native-gas";
import { isGasResumePrompt } from "../lib/x-temporary-reply-policy";

export const context = internalQuery({
  args: {requestId:v.string()},
  handler: async (ctx,{requestId}) => {
    const request = await ctx.db.query("walletRequests").withIndex("by_request_id",q=>q.eq("requestId",requestId)).unique();
    if (!request || request.kind !== "launch") throw new Error("Invalid API launch request");
    const wallet = await ctx.db.get(request.walletId);
    if (!wallet?.ponsApiReserveId || wallet.ownerXUserId !== request.ownerXUserId || wallet.status !== "active") throw new Error("Invalid API wallet binding");
    const job = await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",requestId)).unique();
    return {request,wallet,job};
  },
});

export const signerJob = action({
  args:{secret:v.string(),requestId:v.string(),ownerReference:v.string()},
  handler: async(ctx,args):Promise<{payloadJson:string;payloadHash:string;remoteId?:string}>=>{
    authorizePonsApiServer(args.secret);
    const {request,job} = await ctx.runQuery(internal.ponsApiLaunches.context,{requestId:args.requestId});
    if (!job || args.ownerReference !== `x:${request.ownerXUserId}` || ["failed","confirmed","review"].includes(job.status)) throw new Error("Invalid API launch job");
    if (!job.remoteId && process.env.X_CRYPTO_EXECUTION_ENABLED !== "true") throw new Error("PONS_API_EXECUTION_PAUSED");
    const payload = await ctx.storage.get(job.payloadStorageId);
    if (!payload) throw new Error("API launch payload unavailable");
    return {payloadJson:await payload.text(),payloadHash:job.payloadHash,...(job.remoteId?{remoteId:job.remoteId}:{})};
  },
});

export const save = internalMutation({
  args:{requestId:v.string(),payloadStorageId:v.id("_storage"),payloadHash:v.string(),sourceText:v.optional(v.string()),mediaUrl:v.optional(v.string())},
  handler:async(ctx,args)=>{
    const request=await ctx.db.query("walletRequests").withIndex("by_request_id",q=>q.eq("requestId",args.requestId)).unique();
    const wallet=request && await ctx.db.get(request.walletId);
    if (!request || request.kind!=="launch" || !wallet?.ponsApiReserveId || wallet.ownerXUserId!==request.ownerXUserId || !["accepted","simulating"].includes(request.status) || !/^[a-f0-9]{64}$/.test(args.payloadHash)) throw new Error("Invalid API launch request");
    const old=await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",args.requestId)).unique();
    if(old)return old._id;
    const uncertain=await ctx.db.query("ponsApiLaunches").withIndex("by_wallet_status",q=>q.eq("walletId",wallet._id).eq("status","review")).first();
    if(uncertain)throw new Error("PONS_API_PREVIOUS_OUTCOME_UNCERTAIN");
    const now=Date.now();
    return ctx.db.insert("ponsApiLaunches",{...args,ownerXUserId:request.ownerXUserId,walletId:wallet._id,status:"prepared",nextCheckAt:now,checks:0,createdAt:now,updatedAt:now});
  },
});

export const lease = internalMutation({
  args:{requestId:v.string()},
  handler:async(ctx,{requestId})=>{
    const job=await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",requestId)).unique();
    const now=Date.now();
    if(!job || ["confirmed","failed","review"].includes(job.status) || (job.leaseUntil||0)>now || job.nextCheckAt>now)return null;
    const leaseUntil=now+120_000;
    await ctx.db.patch(job._id,{leaseUntil,checks:job.checks+1,updatedAt:now});
    return {job,leaseUntil};
  },
});

export const storeResult = internalMutation({
  args:{requestId:v.string(),leaseUntil:v.number(),resultJson:v.string()},
  handler:async(ctx,args)=>{
    const job=await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",args.requestId)).unique();
    if(!job || job.leaseUntil!==args.leaseUntil || ["confirmed","failed","review"].includes(job.status))return;
    const result=JSON.parse(args.resultJson) as ApiAdvanceResult;
    const prior=job.resultJson?JSON.parse(job.resultJson) as ApiAdvanceResult:null;
    // HTTP/transport refusals may retry; a known upstream job's terminal result
    // may not, even when its error code is normally considered transient.
    const terminal = result.remoteTerminal === true || (result.state === "failed" && Boolean(result.remoteId));
    const provisional=result.state==="failed" && !terminal && apiRetryable(result.code||"")?"pending":result.state;
    const ambiguousBudgetRefusal=result.code==="budget_exhausted" && !job.remoteId && !result.remoteId && job.checks>1;
    const status=ambiguousBudgetRefusal || (provisional==="pending" && job.checks>=240)?"review":provisional;
    const nextCheckAt=Date.now()+Math.max(job.checks>30?60_000:5000,Math.min(3600_000,result.waitMs||15_000));
    await ctx.db.patch(job._id,{status,remoteId:result.remoteId||job.remoteId,errorCode:result.code,
      resultJson:JSON.stringify({...result,imageUri:result.imageUri||prior?.imageUri}),leaseUntil:undefined,nextCheckAt,updatedAt:Date.now()});
    // Never retry a terminal API launch: Pons reuses its idempotency key for a
    // NEW launch after failure/expiry. A subsequent user request must be new.
    if(status==="pending")await ctx.scheduler.runAfter(Math.max(5000,nextCheckAt-Date.now()),internal.ponsApiLaunches.tick,{requestId:args.requestId});
    else await ctx.scheduler.runAfter(0,internal.ponsApiLaunches.finish,{requestId:args.requestId});
  },
});

export const advance = internalAction({
  args:{requestId:v.string(),mediaUrl:v.optional(v.string()),pairToken:v.optional(v.string()),sourceText:v.optional(v.string())},
  handler:async(ctx,args):Promise<void>=>{
    let current=await ctx.runQuery(internal.ponsApiLaunches.context,{requestId:args.requestId});
    if(!current.job){
      if (process.env.X_CRYPTO_EXECUTION_ENABLED !== "true") {
        const message = ponsApiFailureMessage("execution_paused");
        await ctx.runMutation(internal.wallets.updateWalletRequest, { requestId: args.requestId, status: "failed", finalMessage: message, safeError: message, diagnosticCode: "PONS_API_EXECUTION_PAUSED" });
        return;
      }
      const command=JSON.parse(current.request.normalizedJson) as Extract<WalletCommand,{kind:"launch"}>;
      if(!args.mediaUrl||!args.pairToken)throw new Error("PONS_API_IMAGE_REQUIRED");
      const prepared=await signerRequest<{payloadJson:string;payloadHash:string}>("/v1/launch-api/prepare",{
        ownerReference:`x:${current.wallet.ownerXUserId}`,walletRef:current.wallet.address,
        name:command.name,symbol:command.symbol,mediaUrl:args.mediaUrl,pairToken:args.pairToken,
        creatorTaxBps:command.creatorTaxBps||0,buybackEnabled:command.nativeBuybackEnabled||false,
        socials:{website:command.website||"",twitter:command.twitter||"",telegram:command.telegram||""},
      },60_000);
      const payloadStorageId=await ctx.storage.store(new Blob([prepared.payloadJson],{type:"application/json"}));
      let id;
      try { id=await ctx.runMutation(internal.ponsApiLaunches.save,{requestId:args.requestId,payloadStorageId,payloadHash:prepared.payloadHash,
        ...(args.sourceText?{sourceText:args.sourceText}:{}),mediaUrl:args.mediaUrl}); }
      catch(error){ await ctx.storage.delete(payloadStorageId); throw error; }
      current=await ctx.runQuery(internal.ponsApiLaunches.context,{requestId:args.requestId});
      if(current.job?._id===id && current.job.payloadStorageId!==payloadStorageId)await ctx.storage.delete(payloadStorageId);
    }
    await ctx.runAction(internal.ponsApiLaunches.tick,{requestId:args.requestId});
  },
});

export const tick = internalAction({
  args:{requestId:v.string()},
  handler:async(ctx,{requestId}):Promise<void>=>{
    const {request,wallet,job}=await ctx.runQuery(internal.ponsApiLaunches.context,{requestId});
    if(!job)return;
    if(["confirmed","failed","review"].includes(job.status)){await ctx.runAction(internal.ponsApiLaunches.finish,{requestId});return;}
    const cancelled=request.status==="rejected" || /operator.cancel|operator_cancel|cancelled_by_operator/i.test(request.diagnosticCode||"");
    // A linked Telegram account can revoke authorization while a request waits.
    // Never replay a submission after authorization is revoked. If an attempt
    // may already exist, retain a review barrier for its uncertain outcome.
    const revoked=!job.remoteId && request.telegramUpdateId && !await ctx.runQuery(internal.telegram.executionAuthorized,{updateId:request.telegramUpdateId,ownerXUserId:request.ownerXUserId});
    if(cancelled || revoked){
      await ctx.runMutation(internal.ponsApiLaunches.abandon,{requestId});return;
    }
    // Never issue a new POST while execution is paused. Known remote jobs
    // continue through GET polling and confirmation. No retry count is spent.
    if (!job.remoteId && await ctx.runMutation(internal.ponsApiLaunches.deferPausedSubmission, { requestId })) return;
    // Track already submitted launches to completion, but never send a new
    // POST from an unverified account, including jobs queued before rollout.
    if(!job.remoteId && await ctx.runMutation(internal.ponsApiLaunches.rejectUnverified,{requestId})) {
      await ctx.runAction(internal.ponsApiLaunches.finish,{requestId});return;
    }
    const acquired=await ctx.runMutation(internal.ponsApiLaunches.lease,{requestId});
    if(!acquired)return;
    let result:ApiAdvanceResult;
    try{result=await signerRequest<ApiAdvanceResult>("/v1/launch-api/advance",{requestId,ownerReference:`x:${wallet.ownerXUserId}`,walletRef:wallet.address},90_000);}
    catch{result={state:"pending",code:"NETWORK",waitMs:20_000};}
    await ctx.runMutation(internal.ponsApiLaunches.storeResult,{requestId,leaseUntil:acquired.leaseUntil,resultJson:JSON.stringify(result)});
  },
});

export const deferPausedSubmission = internalMutation({
  args: { requestId: v.string() },
  handler: async (ctx, { requestId }) => {
    if (process.env.X_CRYPTO_EXECUTION_ENABLED === "true") return false;
    const job = await ctx.db.query("ponsApiLaunches").withIndex("by_request", q => q.eq("requestId", requestId)).unique();
    if (!job || job.remoteId || ["confirmed", "failed", "review"].includes(job.status)) return false;
    if ((job.leaseUntil || 0) <= Date.now()) await ctx.db.patch(job._id, { nextCheckAt: Date.now() + 60_000, updatedAt: Date.now() });
    return true;
  },
});

export const rejectUnverified = internalMutation({
  args:{requestId:v.string()},
  handler:async(ctx,{requestId})=>{
    const job=await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",requestId)).unique();
    if(!job || job.remoteId || (job.leaseUntil||0)>Date.now() || ["confirmed","failed","review"].includes(job.status))return false;
    const user=await ctx.db.query("xReplyUsers").withIndex("by_x_user_id",q=>q.eq("xUserId",job.ownerXUserId)).unique();
    if(!launchAccountRejection(user?.verified))return false;
    const status=job.checks>0?"review":"failed";
    await ctx.db.patch(job._id,{status,errorCode:"account_not_verified",leaseUntil:undefined,nextCheckAt:Date.now(),
      resultJson:JSON.stringify({state:"failed",code:"account_not_verified"}),updatedAt:Date.now()});
    return true;
  },
});

// Stop abandoned jobs appearing in every recovery scan. If a submission may
// have occurred, preserve an uncertain-outcome barrier instead of relaunching.
export const abandon=internalMutation({args:{requestId:v.string()},handler:async(ctx,{requestId})=>{
  const job=await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",requestId)).unique();
  if(!job || ["confirmed","failed","review"].includes(job.status))return;
  await ctx.db.patch(job._id,{status:job.remoteId || job.checks>0?"review":"failed",errorCode:"AUTHORIZATION_CANCELLED",
    leaseUntil:undefined,finalizedAt:Date.now(),updatedAt:Date.now()});
}});

export const beginBudgetFallback = internalMutation({
  args:{requestId:v.string()},
  handler:async(ctx,{requestId})=>{
    const job=await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",requestId)).unique();
    const request=await ctx.db.query("walletRequests").withIndex("by_request_id",q=>q.eq("requestId",requestId)).unique();
    if(!job || !request || request.kind!=="launch" || job.finalizedAt || job.walletId!==request.walletId || job.ownerXUserId!==request.ownerXUserId)return false;
    if(job.fundedFallbackAt)return request.launchApiBudgetFallbackAt===job.fundedFallbackAt;
    if(!job.sourceText || !job.mediaUrl || !["accepted","simulating"].includes(request.status)
      || /operator.cancel|operator_cancel|cancelled_by_operator/i.test(request.diagnosticCode||""))return false;
    const result=JSON.parse(job.resultJson||"{}") as ApiAdvanceResult;
    if(!canFundBudgetFallback(job,result))return false;
    const user=await ctx.db.query("xReplyUsers").withIndex("by_x_user_id",q=>q.eq("xUserId",request.ownerXUserId)).unique();
    if(launchAccountRejection(user?.verified))return false;
    if(await ctx.db.query("walletTransactions").withIndex("by_request_id",q=>q.eq("requestId",requestId)).unique())return false;
    const now=Date.now();
    await ctx.db.patch(request._id,{launchApiBudgetFallbackAt:now,launchProtocolVersion:3,status:"simulating",
      workflowStage:"pons_api_budget_wallet_fallback",safeError:undefined,finalMessage:undefined,updatedAt:now});
    await ctx.db.patch(job._id,{fundedFallbackAt:now,nextCheckAt:now,leaseUntil:undefined,updatedAt:now});
    return true;
  },
});

export const leaseBudgetFallback = internalMutation({
  args:{requestId:v.string()},
  handler:async(ctx,{requestId})=>{
    const job=await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",requestId)).unique();
    const now=Date.now();
    if(!job?.fundedFallbackAt || job.finalizedAt || (job.leaseUntil||0)>now || job.nextCheckAt>now)return null;
    const request=await ctx.db.query("walletRequests").withIndex("by_request_id",q=>q.eq("requestId",requestId)).unique();
    if(!request || request.launchApiBudgetFallbackAt!==job.fundedFallbackAt)return null;
    if((job.fundedFallbackAttempts||0)>=240){
      const message="⚠️ I couldn't verify the final outcome of this launch. I won't send another launch while its outcome is uncertain. Check your wallet's launch history before trying again.";
      if(!["confirmed","failed","rejected","skipped"].includes(request.status))await ctx.db.patch(request._id,{
        status:"rejected",finalMessage:message,safeError:message,diagnosticCode:"FUNDED_LAUNCH_OUTCOME_UNCERTAIN",updatedAt:now});
      return {leaseUntil:0};
    }
    const leaseUntil=now+600_000;
    await ctx.db.patch(job._id,{leaseUntil,fundedFallbackAttempts:(job.fundedFallbackAttempts||0)+1,updatedAt:now});
    return {leaseUntil};
  },
});

export const releaseBudgetFallback = internalMutation({
  args:{requestId:v.string(),leaseUntil:v.number()},
  handler:async(ctx,{requestId,leaseUntil})=>{
    const job=await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",requestId)).unique();
    if(!job || job.leaseUntil!==leaseUntil)return;
    const nextCheckAt=Date.now()+20_000;
    await ctx.db.patch(job._id,{leaseUntil:undefined,nextCheckAt,updatedAt:Date.now()});
    if(!job.finalizedAt)await ctx.scheduler.runAfter(20_000,internal.ponsApiLaunches.finish,{requestId});
  },
});

export const resumeBudgetFallback = internalAction({
  args:{requestId:v.string()},
  handler:async(ctx,{requestId}):Promise<void>=>{
    const {request,job}=await ctx.runQuery(internal.ponsApiLaunches.context,{requestId});
    if(!job?.fundedFallbackAt || job.finalizedAt || !job.sourceText || !job.mediaUrl
      || request.launchApiBudgetFallbackAt!==job.fundedFallbackAt)return;
    const lease=await ctx.runMutation(internal.ponsApiLaunches.leaseBudgetFallback,{requestId});
    if(!lease)return;
    if(!lease.leaseUntil){await ctx.runAction(internal.ponsApiLaunches.finish,{requestId});return;}
    try{
      const pending=await ctx.runQuery(internal.wallets.getReconciliationContext,{requestId});
      if(pending?.transaction && ["prepared","broadcast"].includes(pending.transaction.status)){
        await ctx.runAction(internal.wallets.reconcileTransaction,{requestId});
      }else if(!["confirmed","failed","rejected","skipped"].includes(pending?.request.status||request.status)){
        const result=await ctx.runAction(internal.wallets.executeCommand,{requestId,sourcePostId:request.sourcePostId,
          xUserId:request.ownerXUserId,source:request.source||"x",channel:request.channel||"x_reply",
          text:job.sourceText,mediaUrl:job.mediaUrl,parsedCommandJson:request.normalizedJson,
          ...(request.telegramUpdateId?{telegramUpdateId:request.telegramUpdateId}:{})});
        const after=await ctx.runQuery(internal.wallets.getWalletRequest,{requestId});
        if(!result.pending && !result.deferred && !["confirmed","failed","rejected","skipped"].includes(after?.status||""))
          await ctx.runMutation(internal.wallets.updateWalletRequest,{requestId,status:result.ok?"confirmed":"failed",finalMessage:result.message});
      }
      await ctx.runAction(internal.ponsApiLaunches.finish,{requestId});
    }finally{await ctx.runMutation(internal.ponsApiLaunches.releaseBudgetFallback,{requestId,leaseUntil:lease.leaseUntil});}
  },
});

export const bindFallbackGasResume = internalMutation({
  args:{requestId:v.string()},
  handler:async(ctx,{requestId})=>{
    const job=await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",requestId)).unique();
    const request=await ctx.db.query("walletRequests").withIndex("by_request_id",q=>q.eq("requestId",requestId)).unique();
    if(!job?.fundedFallbackAt || !job.sourceText || !request || (request.source||"x")!=="x"
      || request.launchApiBudgetFallbackAt!==job.fundedFallbackAt || !request.finalMessage || !isGasResumePrompt(request.finalMessage))return;
    const interaction=await ctx.db.query("xReplyInteractions").withIndex("by_post_id",q=>q.eq("postId",request.sourcePostId)).unique();
    if(!interaction || interaction.authorXUserId!==request.ownerXUserId || interaction.responsePostId || interaction.publicationQueued
      || interaction.commandKind==="operator_cancelled")return;
    await ctx.db.patch(interaction._id,{status:"processing",safeError:request.finalMessage,
      parsedIntentJson:JSON.stringify({kind:"command",command:JSON.parse(request.normalizedJson)}),...(job.mediaUrl?{mediaUrl:job.mediaUrl}:{}),
      guidedHelpStateJson:JSON.stringify({type:"gas_resume",sourceText:job.sourceText.slice(0,800),explicitMentionAuthorized:true}),updatedAt:Date.now()});
  },
});

export const finish = internalAction({
  args:{requestId:v.string()},
  handler:async(ctx,{requestId}):Promise<void>=>{
    const {request,wallet,job}=await ctx.runQuery(internal.ponsApiLaunches.context,{requestId});
    if(!job || job.finalizedAt || !["confirmed","failed","review"].includes(job.status))return;
    if (/operator.cancel|operator_cancel|cancelled_by_operator/i.test(request.diagnosticCode||"")) {
      await ctx.runMutation(internal.ponsApiLaunches.markFinalized,{requestId}); return;
    }
    const command=JSON.parse(request.normalizedJson) as Extract<WalletCommand,{kind:"launch"}>;
    const result=JSON.parse(job.resultJson||"{}") as ApiAdvanceResult;
    if(job.fundedFallbackAt){
      if(!["confirmed","failed","rejected","skipped"].includes(request.status)){
        if((job.leaseUntil||0)<=Date.now())await ctx.scheduler.runAfter(Math.max(0,job.nextCheckAt-Date.now()),internal.ponsApiLaunches.resumeBudgetFallback,{requestId});
        return;
      }
    }else if(job.sourceText && job.mediaUrl && canFundBudgetFallback(job,result)){
      let funded=false;
      try{funded=(await requireWalletNativeGas(wallet.address))>0n;}catch{/* No balance proof means no automatic spending. */}
      if(funded && await ctx.runMutation(internal.ponsApiLaunches.beginBudgetFallback,{requestId})){
        await ctx.scheduler.runAfter(1000,internal.ponsApiLaunches.resumeBudgetFallback,{requestId});return;
      }
      const message=ponsApiFailureMessage("budget_exhausted");
      await ctx.runMutation(internal.wallets.updateWalletRequest,{requestId,status:"failed",finalMessage:message,safeError:message,diagnosticCode:"PONS_API_budget_exhausted"});
    }else if(job.status==="confirmed" && result.transactionHash && result.tokenAddress && result.poolId && result.positionId){
      const owner = await ctx.runQuery(internal.wallets.getXUserAndWallet, { xUserId: request.ownerXUserId });
      const launcherUsername = owner?.user.username || wallet.xUsername;
      await ctx.runMutation(internal.wallets.recordConfirmedExecution,{
        requestId,walletId:wallet._id,to:PONS_V3_FACTORY,valueWei:"0",callKind:"pons_api_launch",transactionHash:result.transactionHash,blockNumber:result.blockNumber,
        launch:{launchViaApi:true,protocolVersion:3,factoryAddress:PONS_V3_FACTORY,poolId:result.poolId,sourcePostId:request.sourcePostId,ownerXUserId:request.ownerXUserId,
          ...(launcherUsername ? { launcherUsername } : {}),
          launchMode:"pons",name:command.name,symbol:command.symbol,imageUri:result.imageUri||"",description:command.description||"",website:command.website||"",twitter:command.twitter||"",telegram:command.telegram||"",
          pairToken:result.pairToken,devBuyWei:"0",tokenAddress:result.tokenAddress,positionId:result.positionId,creatorFeeRecipient:wallet.address,normalizedCreatorFeeRecipient:wallet.address.toLowerCase()},
      });
      await ctx.runMutation(internal.wallets.updateWalletRequest,{requestId,status:"confirmed",transactionHash:result.transactionHash,finalMessage:await transactionMessage(command,result.transactionHash,result.tokenAddress)});
    }else if(job.status==="failed"){
      const message=ponsApiFailureMessage(job.errorCode||"");
      await ctx.runMutation(internal.wallets.updateWalletRequest,{requestId,status:"failed",finalMessage:message,safeError:message,diagnosticCode:`PONS_API_${job.errorCode||"unavailable"}`});
      if (job.errorCode === "pair_not_approved") await ctx.runMutation(internal.ponsApiLaunches.bindPairRecovery, { requestId });
    }else if(job.status==="review"){
      const message="⚠️ I couldn't verify the final outcome of this launch. I won't send another launch while its outcome is uncertain. Check your wallet's launch history before trying again.";
      await ctx.runMutation(internal.wallets.updateWalletRequest,{requestId,status:"rejected",finalMessage:message,safeError:message,diagnosticCode:"PONS_API_OUTCOME_UNCERTAIN"});
    }
    if((request.source||"x")==="x"){
      // The ordinary command retry budget can expire while Pons queues a launch.
      // Deliver the already-final result directly to the durable outbox; never
      // rerun parsing, wallet actions, or depend on that five-attempt budget.
      const current=await ctx.runQuery(internal.xReplies.getRetryContext,{postId:request.sourcePostId});
      const final=await ctx.runQuery(internal.wallets.getWalletRequest,{requestId});
      if(current?.user?.xUserId===request.ownerXUserId && current.interaction.authorXUserId===request.ownerXUserId
        && !current.interaction.responsePostId && !current.interaction.publicationQueued
        && !["completed","rejected","publishing"].includes(current.interaction.status) && final?.finalMessage){
        const ok=final.status==="confirmed";
        if(job.fundedFallbackAt && !ok && isGasResumePrompt(final.finalMessage) && job.sourceText){
          await ctx.runMutation(internal.ponsApiLaunches.bindFallbackGasResume,{requestId});
        }
        const text=ok && isGuidedHelpPendingCommandKind(current.interaction.commandKind)?withGuidedHelpCompletion(final.finalMessage):final.finalMessage;
        await ctx.runMutation(internal.xReplyQueue.enqueue,{key:request.sourcePostId,postId:request.sourcePostId,text,ok,kind:ok?"guided_execution":"reply",allowLong:true});
      }
    }
    await ctx.runMutation(internal.ponsApiLaunches.markFinalized,{requestId});
  },
});

export const bindPairRecovery = internalMutation({
  args: { requestId: v.string() },
  handler: async (ctx, { requestId }) => {
    const job = await ctx.db.query("ponsApiLaunches").withIndex("by_request", q => q.eq("requestId", requestId)).unique();
    const request = await ctx.db.query("walletRequests").withIndex("by_request_id", q => q.eq("requestId", requestId)).unique();
    if (!job || job.status !== "failed" || job.errorCode !== "pair_not_approved" || job.fundedFallbackAt || job.finalizedAt
      || !request || request.kind !== "launch" || (request.source || "x") !== "x" || request.ownerXUserId !== job.ownerXUserId
      || /operator.cancel|operator_cancel|cancelled_by_operator/i.test(request.diagnosticCode || "")) return false;
    const interaction = await ctx.db.query("xReplyInteractions").withIndex("by_post_id", q => q.eq("postId", request.sourcePostId)).unique();
    if (!interaction || interaction.authorXUserId !== request.ownerXUserId || interaction.responsePostId || interaction.publicationQueued
      || interaction.commandKind === "operator_cancelled") return false;
    const command = JSON.parse(request.normalizedJson) as Extract<WalletCommand, {kind:"launch"}>;
    const state = guidedLaunchPairRecoveryState(command, true, job.mediaUrl);
    await ctx.db.patch(interaction._id, { status: "processing", commandKind: guidedHelpCommandKind("launch"),
      guidedHelpStateJson: JSON.stringify(state), ...(job.mediaUrl ? {mediaUrl: job.mediaUrl} : {}), updatedAt: Date.now() });
    return true;
  },
});

export const markFinalized=internalMutation({args:{requestId:v.string()},handler:async(ctx,{requestId})=>{
  const job=await ctx.db.query("ponsApiLaunches").withIndex("by_request",q=>q.eq("requestId",requestId)).unique();
  if(job && ["confirmed","failed","review"].includes(job.status) && !job.finalizedAt)await ctx.db.patch(job._id,{finalizedAt:Date.now()});
}});

// Operator-only metadata repair. Never execute or replay a launch, change its
// owner/fee recipient, or invent an X identity for an operator-only smoke test.
export const backfillApiAttribution = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("tokenLaunches").paginate({ cursor: cursor ?? null, numItems: 100 });
    let updated = 0;
    for (const launch of page.page) {
      if (!launch.launchViaApi || launch.launcherUsername) continue;
      const user = await ctx.db.query("xReplyUsers").withIndex("by_x_user_id", q => q.eq("xUserId", launch.ownerXUserId)).unique();
      const wallet = await ctx.db.get(launch.walletId);
      const username = user?.username || (wallet?.ownerXUserId === launch.ownerXUserId ? wallet.xUsername : undefined);
      if (!username || !/^[a-zA-Z0-9_]{1,15}$/.test(username)) continue;
      await ctx.db.patch(launch._id, { launcherUsername: username, updatedAt: Date.now() });
      updated++;
    }
    return { updated, done: page.isDone, cursor: page.continueCursor };
  },
});

export const due = internalQuery({args:{},handler:async ctx=>{
  const rows=await Promise.all((["prepared","pending"] as const).map(status=>ctx.db.query("ponsApiLaunches")
    .withIndex("by_status_next",q=>q.eq("status",status).lte("nextCheckAt",Date.now())).take(10)));
  const finalizing=await Promise.all((["confirmed","failed","review"] as const).map(status=>ctx.db.query("ponsApiLaunches")
    .withIndex("by_status_finalized",q=>q.eq("status",status).eq("finalizedAt",undefined).lte("nextCheckAt",Date.now())).take(10)));
  return [...rows.flat(),...finalizing.flat()].filter(job=>(job.leaseUntil||0)<=Date.now()).map(job=>job.requestId);
}});
export const recover = internalAction({args:{},handler:async(ctx):Promise<void>=>{
  for(const requestId of await ctx.runQuery(internal.ponsApiLaunches.due,{}))await ctx.scheduler.runAfter(0,internal.ponsApiLaunches.tick,{requestId});
}});
