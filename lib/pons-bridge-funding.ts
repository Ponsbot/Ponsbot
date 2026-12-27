import {encodeAbiParameters,encodeFunctionData,encodePacked,parseAbi,parseAbiParameters,zeroAddress,type Address,type Hex} from "viem";
import {PONS_BRIDGE_USDG,PONS_BRIDGE_WETH,type PonsUsdgBridgeRoute} from "./pons-usdg-bridge-routes";

/** Atomic ETH -> WETH -> USDG (V3) -> asset (V4). The router pays the V4
 * settlement from its own intermediate balance, never an owner's allowance.
 * Return any unused USDG to the owner; no intermediate funding transaction. */
export function encodePonsBridgeFunding(input:{route:PonsUsdgBridgeRoute;owner:Address;ethIn:bigint;usdgIn:bigint;minimumOut:bigint;deadline:bigint}):Hex {
  const {route,owner,ethIn,usdgIn,minimumOut,deadline}=input;
  if(route.kind!=="v4"||route.hook!==zeroAddress||owner===zeroAddress||ethIn<=0n||usdgIn<=0n||minimumOut<=0n
    ||usdgIn>=2n**128n||minimumOut>=2n**128n)throw new Error("PONS_BRIDGE_FUNDING_INVALID");
  const routerSelf="0x0000000000000000000000000000000000000002" as Address;
  const wrap=encodeAbiParameters(parseAbiParameters("address recipient,uint256 amount"),[routerSelf,ethIn]);
  const path=encodePacked(["address","uint24","address"],[PONS_BRIDGE_WETH,100,PONS_BRIDGE_USDG]);
  // Robinhood's router uses the 2.1.1+ V3 command ABI, including per-hop bounds.
  const v3=encodeAbiParameters(parseAbiParameters("address recipient,uint256 amountIn,uint256 amountOutMinimum,bytes path,bool payerIsUser,uint256[] minHopPriceX36"),[routerSelf,ethIn,usdgIn,path,false,[]]);
  const zeroForOne=BigInt(PONS_BRIDGE_USDG)<BigInt(route.asset);
  const key={currency0:zeroForOne?PONS_BRIDGE_USDG:route.asset,currency1:zeroForOne?route.asset:PONS_BRIDGE_USDG,
    fee:route.fee,tickSpacing:route.tickSpacing,hooks:route.hook};
  const swap=encodeAbiParameters(parseAbiParameters("((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,uint256 minHopPriceX36,bytes hookData) swap"),
    [{poolKey:key,zeroForOne,amountIn:usdgIn,amountOutMinimum:minimumOut,minHopPriceX36:0n,hookData:"0x"}]);
  const take=encodeAbiParameters(parseAbiParameters("address currency,uint256 minimum"),[route.asset,minimumOut]);
  const settle=encodeAbiParameters(parseAbiParameters("address currency,uint256 amount,bool payerIsUser"),[PONS_BRIDGE_USDG,usdgIn,false]);
  const v4=encodeAbiParameters(parseAbiParameters("bytes actions,bytes[] params"),["0x060f0b",[swap,take,settle]]);
  const refund=encodeAbiParameters(parseAbiParameters("address currency,address recipient,uint256 minimum"),[PONS_BRIDGE_USDG,owner,0n]);
  return encodeFunctionData({abi:parseAbi(["function execute(bytes commands,bytes[] inputs,uint256 deadline) payable"]),
    functionName:"execute",args:["0x0b001004",[wrap,v3,v4,refund],deadline]});
}
