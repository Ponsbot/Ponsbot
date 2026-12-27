import {afterEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({rpc:{} as unknown}));
vi.mock("viem",async original=>({...await original<typeof import("viem")>(),createPublicClient:()=>mocks.rpc}));
import {keccak256,zeroAddress} from "viem";
import {assertInstalledPonsBridge} from "../lib/wallet-signer/service";
import {withPonsFeeVersion} from "../lib/wallet-signer/pons-fee-stack";
import {PONS_V3_FACTORY} from "../lib/pons-v3";
import {PONS_USDG_BRIDGE_ROUTES,PONS_BRIDGE_USDG,PONS_BRIDGE_WETH} from "../lib/pons-usdg-bridge-routes";
const addr=(n:number)=>`0x${n.toString(16).padStart(40,"0")}`;
afterEach(()=>vi.unstubAllEnvs());
function fixture(change:Record<string,unknown>={}) {
 const route=PONS_USDG_BRIDGE_ROUTES[0];
 const values={adapter:addr(1),feeControl:addr(2),usdg:PONS_BRIDGE_USDG,weth:PONS_BRIDGE_WETH,
   canonicalPonsbot:addr(3),ponsFactory:addr(4),universalRouter:addr(5),v3Router:addr(6),permit2:addr(7),
   USDG_WETH_FEE:100,allowedExecutor:true,allowedExecutorCodeHash:keccak256("0x6000"),bridgeRoutes:[2,route.fee,route.tickSpacing,zeroAddress,`0x${"0".repeat(64)}`],...change};
 const env={PONS_V3_AUTOMATED_FEE_BRIDGED_BUYBACK_EXECUTOR_ADDRESS:addr(8),PONS_V3_AUTOMATED_FEE_EXECUTION_ADAPTER_ADDRESS:addr(1),PONS_V3_AUTOMATED_FEE_CONTROL_ADDRESS:addr(2),
   PONSBOT_TOKEN_ADDRESS:addr(3),PONS_V2_FACTORY_ADDRESS:addr(4),PONS_V4_UNIVERSAL_ROUTER_ADDRESS:addr(5),AUTOMATED_FEE_V3_ROUTER_ADDRESS:addr(6),PONS_PERMIT2_ADDRESS:addr(7)};
 for(const [key,value] of Object.entries(env))vi.stubEnv(key,value);
 mocks.rpc={getCode:async()=>"0x6000",readContract:vi.fn(async({functionName}:{functionName:string})=>values[functionName as keyof typeof values])};
 return route;
}
describe("bridge activation is isolated and independently verified",()=>{
 it("accepts only an allowlisted code-pinned executor with every constructor dependency matching",async()=>{
   const route=fixture();expect(await withPonsFeeVersion(PONS_V3_FACTORY,()=>assertInstalledPonsBridge(route))).toBe(addr(8));
 });
 it.each([
   {allowedExecutor:false},{allowedExecutorCodeHash:`0x${"0".repeat(64)}`},{adapter:addr(9)},
   {feeControl:addr(9)},{usdg:addr(9)},{weth:addr(9)},{ponsFactory:addr(9)},
   {canonicalPonsbot:addr(9)},{universalRouter:addr(9)},{v3Router:addr(9)},{permit2:addr(9)},
   {USDG_WETH_FEE:3000},{bridgeRoutes:[1,500,5,zeroAddress,"0x"]},
 ])("rejects incomplete/miswired installation %#",async change=>{
   const route=fixture(change);await expect(withPonsFeeVersion(PONS_V3_FACTORY,()=>assertInstalledPonsBridge(route))).rejects.toThrow("NOT_READY");
 });
 it("never routes an older token through the new executor",async()=>{
   const route=fixture();await expect(withPonsFeeVersion(undefined,()=>assertInstalledPonsBridge(route))).rejects.toThrow("WRONG_FEE_STACK");
 });
 it("never falls back to legacy credentials if the new executor is not configured",async()=>{
   const route=fixture();vi.stubEnv("PONS_V3_AUTOMATED_FEE_BRIDGED_BUYBACK_EXECUTOR_ADDRESS","");
   vi.stubEnv("AUTOMATED_FEE_BRIDGED_BUYBACK_EXECUTOR_ADDRESS",addr(9));
   await expect(withPonsFeeVersion(PONS_V3_FACTORY,()=>assertInstalledPonsBridge(route))).rejects.toThrow();
 });
});
