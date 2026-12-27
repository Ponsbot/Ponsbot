import {expect,it,vi,afterEach} from "vitest";
import {decodeAbiParameters,decodeFunctionData,parseAbi,parseAbiParameters,zeroAddress} from "viem";
import {encodePonsBridgeFunding} from "../lib/pons-bridge-funding";
import {PONS_USDG_BRIDGE_ROUTES,PONS_BRIDGE_USDG,PONS_BRIDGE_WETH} from "../lib/pons-usdg-bridge-routes";
import {hasLaunchFeeRoute,LAUNCH_PAIR_FEE_ROUTE_MESSAGE} from "../lib/launch-pair-readiness";
import {safeFailure} from "../convex/wallets";
const owner="0x1111111111111111111111111111111111111111";
afterEach(()=>vi.unstubAllEnvs());
it.each(PONS_USDG_BRIDGE_ROUTES.filter(r=>r.kind==="v4"))("encodes atomic, allowance-free mixed funding for $symbol",route=>{
 const data=encodePonsBridgeFunding({route,owner,ethIn:100n,usdgIn:200n,minimumOut:300n,deadline:1000n});
 const call=decodeFunctionData({abi:parseAbi(["function execute(bytes commands,bytes[] inputs,uint256 deadline) payable"]),data});
 expect(call.args[0]).toBe("0x0b001004");expect(call.args[2]).toBe(1000n);
 const v3=decodeAbiParameters(parseAbiParameters("address,uint256,uint256,bytes,bool,uint256[]"),call.args[1][1]);
 expect(v3[0]).toBe("0x0000000000000000000000000000000000000002");
 expect(v3[1]).toBe(100n);expect(v3[2]).toBe(200n);expect(v3[4]).toBe(false);expect(v3[5]).toEqual([]);
 expect(v3[3].toLowerCase()).toContain(PONS_BRIDGE_WETH.slice(2));
 const v4=decodeAbiParameters(parseAbiParameters("bytes,bytes[]"),call.args[1][2]);
 expect(v4[0]).toBe("0x060f0b");
 const settle=decodeAbiParameters(parseAbiParameters("address,uint256,bool"),v4[1][2]);
 expect(settle[0].toLowerCase()).toBe(PONS_BRIDGE_USDG);expect(settle[1]).toBe(200n);expect(settle[2]).toBe(false);
 const refund=decodeAbiParameters(parseAbiParameters("address,address,uint256"),call.args[1][3]);
 expect(refund[0].toLowerCase()).toBe(PONS_BRIDGE_USDG);expect(refund[1]).toBe(owner);expect(refund[2]).toBe(0n);
});
it.each([0n,-1n,2n**128n])("rejects invalid bridge amount %s",usdgIn=>{
 expect(()=>encodePonsBridgeFunding({route:PONS_USDG_BRIDGE_ROUTES[0],owner,ethIn:1n,usdgIn,minimumOut:1n,deadline:1000n})).toThrow();
});
it("requires an explicit V3 installation hint, with real verification still delegated to preflight",()=>{
 const asset=PONS_USDG_BRIDGE_ROUTES[0].asset;
 expect(hasLaunchFeeRoute(asset)).toBe(false);
 expect(hasLaunchFeeRoute(asset,{protocolVersion:2,bridgeExecutor:owner})).toBe(false);
 expect(hasLaunchFeeRoute(asset,{protocolVersion:3,bridgeExecutor:zeroAddress})).toBe(false);
 expect(hasLaunchFeeRoute(asset,{protocolVersion:3,bridgeExecutor:owner})).toBe(true);
 expect(safeFailure(new Error(`wallet signer failed: ${LAUNCH_PAIR_FEE_ROUTE_MESSAGE}`),"launch")).toBe(LAUNCH_PAIR_FEE_ROUTE_MESSAGE);
});
