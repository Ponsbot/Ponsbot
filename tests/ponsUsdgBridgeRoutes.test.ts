import {expect,it,vi} from "vitest";
import {PONS_USDG_BRIDGE_ROUTES,PONS_BRIDGE_USDG,PONS_BRIDGE_WETH,ponsUsdgBridgeRoute,quotePonsUsdgBridge,type BridgeQuotePorts} from "../lib/pons-usdg-bridge-routes";
import {hasLaunchFeeRoute} from "../lib/launch-pair-readiness";

it("keeps staged routes distinct from installed direct routes",()=>{
 expect(PONS_USDG_BRIDGE_ROUTES).toHaveLength(12);
 expect(new Set(PONS_USDG_BRIDGE_ROUTES.map(r=>r.asset.toLowerCase())).size).toBe(12);
 for(const route of PONS_USDG_BRIDGE_ROUTES) {
   expect(ponsUsdgBridgeRoute(route.asset.toUpperCase())).toBe(route);
   expect(hasLaunchFeeRoute(route.asset)).toBe(false);
 }
});
it.each(PONS_USDG_BRIDGE_ROUTES)("quotes both directions without confusing USDG with ETH: $symbol",async route=>{
 const ports={v3:vi.fn<BridgeQuotePorts["v3"]>(async()=>100n),v4:vi.fn<BridgeQuotePorts["v4"]>(async()=>200n)};
 const fee=route.kind==="v3"?ports.v3:ports.v4;
 const sell=await quotePonsUsdgBridge(route,10n,"to-native",ports);
 expect(sell).toEqual({intermediateAmount:route.kind==="v3"?100n:200n,amountOut:100n});
 expect(fee.mock.calls[0]?.[0]).toBe(route.asset);
 expect(ports.v3).toHaveBeenLastCalledWith(PONS_BRIDGE_USDG,PONS_BRIDGE_WETH,100,sell.intermediateAmount);
 ports.v3.mockClear();ports.v4.mockClear();
 await quotePonsUsdgBridge(route,10n,"from-weth",ports);
 expect(ports.v3).toHaveBeenNthCalledWith(1,PONS_BRIDGE_WETH,PONS_BRIDGE_USDG,100,10n);
 expect(fee).toHaveBeenLastCalledWith(PONS_BRIDGE_USDG,route.asset,route.kind==="v3"?route.fee:route,100n);
});
it("does not cache quoted amounts or continue after a missing first hop",async()=>{
 const route=PONS_USDG_BRIDGE_ROUTES.find(r=>r.kind==="v3")!;
 const ports={v3:vi.fn().mockResolvedValueOnce(0n),v4:vi.fn()};
 await expect(quotePonsUsdgBridge(route,1n,"to-native",ports)).rejects.toThrow("FIRST_HOP");
 expect(ports.v3).toHaveBeenCalledTimes(1);
 await expect(quotePonsUsdgBridge(route,0n,"to-native",ports)).rejects.toThrow("AMOUNT");
 ports.v3.mockResolvedValue(10n);
 await quotePonsUsdgBridge(route,1n,"to-native",ports);
 ports.v3.mockResolvedValue(20n);
 expect((await quotePonsUsdgBridge(route,1n,"to-native",ports)).amountOut).toBe(20n);
});
