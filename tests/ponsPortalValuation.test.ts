import {afterEach,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({rpc:{} as unknown}));
vi.mock("viem",async original=>({...await original<typeof import("viem")>(),createPublicClient:()=>mocks.rpc}));
vi.mock("../lib/shared-wallet-execution-cache",()=>({sharedWalletExecutionCache:async()=>null,rememberWalletExecutionCache:async()=>{},walletExecutionCacheKey:(...parts:string[])=>parts.join(":")}));
import {zeroAddress,type Address} from "viem";
import {tokensForEthValue} from "../lib/wallet-signer/service";
import {PONS_V3_FACTORY} from "../lib/pons-v3";
import {PONS_USDG_BRIDGE_ROUTES,PONS_BRIDGE_USDG,PONS_BRIDGE_WETH} from "../lib/pons-usdg-bridge-routes";
const addr=(n:number)=>`0x${n.toString(16).padStart(40,"0")}` as Address;
afterEach(()=>vi.unstubAllEnvs());
it("values a new-portal token through its recorded hook, not the old global hook",async()=>{
 const token=addr(900),hook=addr(901),old=addr(902),quoter=addr(903);
 const read=vi.fn(async({address,functionName}:{address:string;functionName:string})=>{
   if(functionName==="hookOf")return hook;
   if(functionName==="memeHook")throw Error("legacy hook must not be read");
   if(functionName==="getLaunchedToken")return address===PONS_V3_FACTORY?{exists:true,token,curve:zeroAddress,deployer:addr(906),creatorFeeRecipient:addr(906),pairToken:zeroAddress,phase:2,poolFee:0,tickSpacing:200,
     creatorTaxBps:0,buybackEnabled:false,graduationThreshold:0n,sweptQuote:0n,sweptTokens:0n,sweptAt:0n}: {exists:false};
   throw Error(functionName);
 });
 const simulate=vi.fn(async(args:{address:string;args:Array<{poolKey:{hooks:string}}>})=>{
   expect(args.address).toBe(quoter);expect(args.args[0].poolKey.hooks).toBe(hook);return {result:[123n,1n]};
 });
 mocks.rpc={readContract:read,simulateContract:simulate};
 expect(await tokensForEthValue(token,10n,{factory:old,weth:PONS_BRIDGE_WETH,quoter:addr(904),v4Quoter:quoter,fee:10000})).toBe(123n);
 expect(read.mock.calls.some(([call])=>call.functionName==="memeHook")).toBe(false);
});
it.each(PONS_USDG_BRIDGE_ROUTES.filter(r=>r.kind==="v4"))("values $symbol through the same USDG hops used for funding",async route=>{
 const simulate=vi.fn(async({args}:{args:Array<{tokenIn?:string;tokenOut?:string;poolKey?:{currency0:string;currency1:string};exactAmount?:bigint}>})=>{
   if(args[0].tokenIn){expect(args[0].tokenIn).toBe(PONS_BRIDGE_WETH);expect(args[0].tokenOut).toBe(PONS_BRIDGE_USDG);return {result:[100n,1n]};}
   expect(args[0].exactAmount).toBe(100n);expect([args[0].poolKey!.currency0,args[0].poolKey!.currency1]).toContain(route.asset);
   return {result:[200n,1n]};
 });
 mocks.rpc={simulateContract:simulate};
 expect(await tokensForEthValue(route.asset,10n,{weth:PONS_BRIDGE_WETH,quoter:addr(904),v4Quoter:addr(905),fee:10000})).toBe(200n);
 expect(simulate).toHaveBeenCalledTimes(2);
});
