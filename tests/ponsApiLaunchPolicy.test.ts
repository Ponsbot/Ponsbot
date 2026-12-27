import {afterEach,describe,expect,it,vi} from "vitest";
import {apiLaunchCompatible,apiRetryable,canFundBudgetFallback,LEGACY_FREE_LAUNCH_MESSAGE,ponsApiFailureMessage} from "../lib/pons-launch-api-policy";
import {encryptPonsApiKey,decryptPonsApiKey} from "../lib/wallet-signer/pons-api-secrets";
import {normalizeLaunchFeeOptions,parseWalletCommand,validateStructuredWalletCommand} from "../convex/walletCommands";
import {isGasResumePrompt} from "../lib/x-temporary-reply-policy";
import {fundingMessage,safeFailure} from "../convex/wallets";

afterEach(()=>vi.unstubAllEnvs());
const launch={kind:"launch",launchMode:"pons",name:"Example",symbol:"EXAMPLE"} as const;
describe("free API launch policy",()=>{
 it("allows only a first clean budget refusal or an identified terminal unsent job to fall back",()=>{
  const j={status:"failed",errorCode:"budget_exhausted",checks:1};
  const r={state:"failed" as const,code:"budget_exhausted",budgetRefusedBeforeSend:true};
  expect(canFundBudgetFallback(j,r)).toBe(true);
  expect(canFundBudgetFallback({...j,checks:2},r)).toBe(false);
  expect(canFundBudgetFallback({...j,checks:5,remoteId:"lch_known"},{...r,remoteId:"lch_known"})).toBe(true);
  expect(canFundBudgetFallback({...j,remoteId:"lch_known"},{...r,remoteId:"lch_wrong"})).toBe(false);
  for(const state of ["pending","confirmed","review"])expect(canFundBudgetFallback({...j,status:state},r)).toBe(false);
  for(const code of ["daily_limit_reached","NETWORK","expired","gas_too_high","unauthorized","unavailable"])
   expect(canFundBudgetFallback({...j,errorCode:code},{...r,code})).toBe(false);
  expect(canFundBudgetFallback(j,{...r,budgetRefusedBeforeSend:undefined})).toBe(false);
  expect(canFundBudgetFallback(j,{...r,transactionHash:"0xhash"})).toBe(false);
  expect(canFundBudgetFallback(j,{...r,tokenAddress:"0xtoken"})).toBe(false);
 });
 it("routes an ordinary new-wallet launch to the API",()=>expect(apiLaunchCompatible(launch)).toBe(true));
 it.each([{devBuy:{amount:"1",unit:"usd" as const}},{holderFeeSharing:true},{feeRecipient:"@someone"},{selfBurnBps:5000}])("never silently discards a funded-only option %j",option=>expect(apiLaunchCompatible({...launch,...option})).toBe(false));
 it.each(["expired","reverted","daily_limit_reached","budget_exhausted","unauthorized","idempotency_conflict","duplicate_launch"])("does not automatically resubmit %s",code=>expect(apiRetryable(code)).toBe(false));
 it.each(["NETWORK","rate_limited","sponsor_paused","upload_unavailable"])("backs off safely for %s",code=>expect(apiRetryable(code)).toBe(true));
 it("keeps the gas resume workflow and wallet link with the legacy notice",()=>{
   const original=safeFailure(new Error("insufficient ETH for gas [launch_cost_estimate_wei=750000000000000]"),"launch");
   const message=fundingMessage(`${original}\n\n${LEGACY_FREE_LAUNCH_MESSAGE}`,`0x${"1".repeat(40)}`);
   expect(isGasResumePrompt(message)).toBe(true);expect(message).toContain("0.00075 ETH");expect(message).toContain("Your wallet:");expect(message).toContain(LEGACY_FREE_LAUNCH_MESSAGE);
 });
 it("does not expose API internals in error messages",()=>{
   for(const code of ["unauthorized","daily_limit_reached","budget_exhausted","pair_not_approved","duplicate_launch","unavailable"])expect(ponsApiFailureMessage(code)).not.toMatch(/pons_live_|Bearer|api key|secret/i);
 });
 it("grounds native settings in the source text",()=>{
   expect(normalizeLaunchFeeOptions({...launch,creatorTaxBps:900,nativeBuybackEnabled:true},"launch Example $EXAMPLE")).toMatchObject({creatorTaxBps:undefined,nativeBuybackEnabled:undefined});
   expect(normalizeLaunchFeeOptions(launch,"launch Example $EXAMPLE creator tax 2.5% enable native buyback")).toMatchObject({creatorTaxBps:250,nativeBuybackEnabled:true});
   expect(()=>normalizeLaunchFeeOptions(launch,"creator tax 11%")).toThrow();
 });
 it("validates structured tax limits",()=>{
   expect(validateStructuredWalletCommand({...launch,creatorTaxBps:1001})).toBeNull();
   expect(validateStructuredWalletCommand({...launch,creatorTaxBps:200,nativeBuybackEnabled:true})).toMatchObject({creatorTaxBps:200,nativeBuybackEnabled:true});
 });
 it("keeps launch parsing with pair and no dev buy",()=>expect(parseWalletCommand("@ponsbotfamily launch Example $EXAMPLE pair with USDG")).toMatchObject({...launch,pairToken:"USDG"}));
});
describe("encrypted API credentials",()=>{
 const secret="synthetic-test-secret-".repeat(3),apiKey="pons_live_synthetic_test_key_not_a_real_credential",address=`0x${"1".repeat(40)}`;
 it("round trips without plaintext and uses fresh nonces",()=>{
   const first=encryptPonsApiKey(apiKey,address,secret);expect(first).not.toContain(apiKey);
   expect(decryptPonsApiKey(first,address.toUpperCase(),secret)).toBe(apiKey);
   expect(first).not.toBe(encryptPonsApiKey(apiKey,address,secret));
 });
 it("binds ciphertext to the wallet and encryption secret",()=>{
   const saved=encryptPonsApiKey(apiKey,address,secret);
   expect(()=>decryptPonsApiKey(saved,`0x${"2".repeat(40)}`,secret)).toThrow();
   expect(()=>decryptPonsApiKey(saved,address,"different-secret".repeat(4))).toThrow();
   expect(()=>encryptPonsApiKey(apiKey,address,"short")).toThrow();
 });
});
