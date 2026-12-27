import {afterEach,describe,expect,it,vi} from "vitest";
const {readContract}=vi.hoisted(()=>({readContract:vi.fn()}));
vi.mock("viem",async original=>({...await original<typeof import("viem")>(),createPublicClient:()=>({readContract})}));
vi.mock("../lib/rpc-http",()=>({reliableHttp:()=>({})}));
import {discoverPonsV2PairAssets} from "../convex/ponsV2";
import {PONS_V3_FACTORY} from "../lib/pons-v3";
import {knownLaunchPairTicker,parseWalletCommand} from "../convex/walletCommands";
import catalog from "../lib/pons-pair-catalog.json";
const token="0x1111111111111111111111111111111111111111";
function reads(economics:readonly unknown[],approved=true,decimals=18){readContract.mockImplementation(async({functionName})=>({approvedPairTokens:approved,pairTokenEconomics:economics,symbol:"TEST",name:"Test",decimals})[functionName as string]);}
afterEach(()=>readContract.mockReset());
describe("protocol-aware Pons pair validation",()=>{
 it("accepts a V3 negative opening tick without decoding legacy economics",async()=>{
  reads([18,-202000,10n**27n]);
  expect(await discoverPonsV2PairAssets({factory:PONS_V3_FACTORY,candidates:[token]})).toHaveLength(2);
  const call=readContract.mock.calls.find(([x])=>x.functionName==="pairTokenEconomics")![0];
  expect(call.abi.find((a:{name?:string})=>a.name==="pairTokenEconomics").outputs.map((o:{type:string})=>o.type)).toEqual(["uint8","int24","uint256"]);
 });
 it("keeps the legacy economics decoder for older factories",async()=>{
  reads([100n,200n]);
  expect(await discoverPonsV2PairAssets({factory:token,candidates:[token]})).toHaveLength(2);
 });
 it("preserves six-decimal USDG instead of resetting it to the 18-decimal default",async()=>{
  expect(catalog.find(a=>a.symbol==="USDG")?.decimals).toBe(6);
  reads([6,-202000,10n**27n],true,6);
  expect((await discoverPonsV2PairAssets({factory:PONS_V3_FACTORY,candidates:[token]}))[1].decimals).toBe(6);
 });
 it.each([[18,-202000,0n],[6,-202000,10n**27n]])("rejects disabled/mismatched V3 economics %j",async(...economics)=>{
  reads(economics);expect(await discoverPonsV2PairAssets({factory:PONS_V3_FACTORY,candidates:[token]})).toHaveLength(1);
 });
 it("rejects an unapproved V3 asset even with valid economics",async()=>{
  reads([18,-202000,10n**27n],false);expect(await discoverPonsV2PairAssets({factory:PONS_V3_FACTORY,candidates:[token]})).toHaveLength(1);
 });
 it.each(catalog.map(a=>[a.symbol]))("accepts the catalog ticker %s in an explicit pairing clause",symbol=>{
  expect(knownLaunchPairTicker('$'+symbol.toLowerCase())).toBe(symbol);
  expect(parseWalletCommand(`launch Example ticker EXAMPLE pair with $${symbol.toLowerCase()}`)).toMatchObject({kind:"launch",pairToken:symbol});
 });
 it.each(catalog.map(a=>[a.symbol,a.name]))("accepts the catalog name for %s",(symbol,name)=>{
  expect(knownLaunchPairTicker(name)).toBe(symbol);
  expect(parseWalletCommand(`launch Example ticker EXAMPLE pair with ${name}`)).toMatchObject({kind:"launch",pairToken:symbol});
 });
 it("does not treat ordinary incomplete pairing language as a token",()=>{
  expect(parseWalletCommand("launch Example ticker EXAMPLE pair with the")).toMatchObject({kind:"unknown"});
 });
});
