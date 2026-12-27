import {describe,expect,it} from "vitest";
import {hasLaunchFeeRoute,isRecoverableLaunchPairMessage,LAUNCH_PAIR_FEE_ROUTE_MESSAGE,requiresLaunchFeeRoute} from "../lib/launch-pair-readiness";
import {PONS_PAIR_CATALOG,PUBLISHED_PAIR_SYMBOLS} from "../lib/pair-catalog";
import {safeFailure} from "../convex/wallets";
import {guidedLaunchPairRecoveryState} from "../lib/guided-launch-workflow";

describe("launch pair readiness before any asset funding",()=>{
 it("requires a conversion route only for enrolled automated wallet fees",()=>{
  expect(requiresLaunchFeeRoute({automatedFees:true,enrollment:true})).toBe(true);
  expect(requiresLaunchFeeRoute({automatedFees:true,enrollment:true,holderFeeSharing:true})).toBe(false);
  expect(requiresLaunchFeeRoute({automatedFees:false,enrollment:true})).toBe(false);
  expect(requiresLaunchFeeRoute({automatedFees:true,enrollment:false})).toBe(false);
 });
 it("accepts native ETH and the configured USDG route",()=>{
  expect(hasLaunchFeeRoute("0x0000000000000000000000000000000000000000")).toBe(true);
  expect(hasLaunchFeeRoute(PONS_PAIR_CATALOG.find(([,s])=>s==="USDG")![0])).toBe(true);
 });
 it.each(["wsNET","DKNG","MNST","DASH","KO","HAS","DPZ","CMG","SBUX","SONY","SPOT","PEP"])("indexes %s but does not advertise an unimplemented conversion",symbol=>{
  const asset=PONS_PAIR_CATALOG.find(([,s])=>s===symbol);
  expect(asset).toBeDefined();expect(hasLaunchFeeRoute(asset![0])).toBe(false);
  expect(PUBLISHED_PAIR_SYMBOLS).not.toContain(symbol);
 });
 it("keeps the accurate no-funding message and its continuation recognisable",()=>{
  expect(safeFailure(new Error(LAUNCH_PAIR_FEE_ROUTE_MESSAGE),"launch")).toBe(LAUNCH_PAIR_FEE_ROUTE_MESSAGE);
  expect(isRecoverableLaunchPairMessage(LAUNCH_PAIR_FEE_ROUTE_MESSAGE)).toBe(true);
 });
 it("preserves the draft so a user can choose another pair",()=>{
  const command={kind:"launch" as const,launchMode:"pons" as const,name:"Example",symbol:"EXAMPLE",pairToken:"KO",devBuy:{amount:"10",unit:"usd" as const}};
  const state=guidedLaunchPairRecoveryState(command,true);
  expect(state.phase).toBe("pair");expect(state.draft.devBuy).toEqual(command.devBuy);
 });
});
