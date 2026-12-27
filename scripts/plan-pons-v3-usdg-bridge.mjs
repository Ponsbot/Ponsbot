// Read-only deployment/configuration plan. Never signs, broadcasts or pauses.
import {readFile} from "node:fs/promises";
import {createPublicClient,http,encodeDeployData,encodeFunctionData,getAddress,isAddress,keccak256,parseAbi,zeroAddress} from "viem";
import {createRequire} from "node:module";
import {PONS_USDG_BRIDGE_ROUTES} from "../lib/pons-usdg-bridge-routes.ts";
const require=createRequire(import.meta.url);
const catalog=require("../lib/pons-pair-catalog.json");
if(process.env.NEXT_PUBLIC_CONVEX_URL!=="https://brave-puffin-339.convex.cloud")throw Error("Wrong Pons project");
const address=name=>{const value=process.env[name];if(!value||!isAddress(value,{strict:false}))throw Error(`${name} is missing or invalid`);return getAddress(value);};
const artifact=JSON.parse(await readFile(new URL("../contracts/out/PonsBotBridgedBuybackExecutor.sol/PonsBotBridgedBuybackExecutor.json",import.meta.url),"utf8"));
const client=createPublicClient({transport:http(process.env.ROBINHOOD_RPC_URL||"https://rpc.mainnet.chain.robinhood.com",{timeout:20000,retryCount:1})});
const names=["PONS_V3_AUTOMATED_FEE_EXECUTION_ADAPTER_ADDRESS","PONS_V2_FACTORY_ADDRESS","PONS_V4_UNIVERSAL_ROUTER_ADDRESS","PONS_PERMIT2_ADDRESS","AUTOMATED_FEE_V3_ROUTER_ADDRESS","AUTOMATED_FEE_WETH_ADDRESS","PONS_V3_AUTOMATED_FEE_CONTROL_ADDRESS","PONSBOT_TOKEN_ADDRESS"];
const wiring=names.map(address);
wiring.push(getAddress("0x5fc5360d0400a0fd4f2af552add042d716f1d168"));
const abi=parseAbi(["function admin() view returns(address)","function processingEnabled() view returns(bool)","function feeControl() view returns(address)","function canonicalPonsbot() view returns(address)","function decimals() view returns(uint8)"]);
try {
 if(await client.getChainId()!==4663)throw Error("Wrong chain");
 const [block,code,admin,control,pons,decimals,enabled]=await Promise.all([
   client.getBlockNumber({cacheTime:0}),Promise.all(wiring.map(a=>client.getCode({address:a}))),
   client.readContract({address:wiring[6],abi,functionName:"admin"}),
   client.readContract({address:wiring[0],abi,functionName:"feeControl"}),
   client.readContract({address:wiring[0],abi,functionName:"canonicalPonsbot"}),
   client.readContract({address:wiring[8],abi,functionName:"decimals"}),
   client.readContract({address:wiring[6],abi,functionName:"processingEnabled"}),
 ]);
 if(code.some(c=>!c||c==="0x")||control.toLowerCase()!==wiring[6].toLowerCase()||pons.toLowerCase()!==wiring[7].toLowerCase()||decimals!==6)throw Error("Bridge dependencies do not match");
 if(admin.toLowerCase()!==address("AUTOMATED_FEE_ADMIN_ADDRESS").toLowerCase())throw Error("Admin mismatch");
 const deploymentData=encodeDeployData({abi:artifact.abi,bytecode:artifact.bytecode.object,args:[wiring]});
 const routes=PONS_USDG_BRIDGE_ROUTES.map(entry=>{
   const known=catalog.find(a=>a.address.toLowerCase()===entry.asset.toLowerCase());
   if(!known||known.symbol!==entry.symbol||entry.hook!==zeroAddress)throw Error("Unreviewed bridge route");
   return {symbol:entry.symbol,asset:entry.asset,data:encodeFunctionData({abi:artifact.abi,functionName:"configureBridgeRoute",args:[getAddress(entry.asset),entry.kind==="v3"?1:2,entry.fee,entry.tickSpacing]})};
 });
 if(routes.length!==12||new Set(routes.map(r=>r.asset.toLowerCase())).size!==12)throw Error("Incomplete reviewed routes");
 console.log(JSON.stringify({readOnly:true,block:String(block),chainId:4663,admin,wiring,
   runtimeTemplateHash:keccak256(artifact.deployedBytecode.object),creationDataHash:keccak256(deploymentData),
   initCodeBytes:(deploymentData.length-2)/2,routes,processingCurrentlyEnabled:enabled,
   requiredBeforeActivation:["Fork execution tests against current routers and each reviewed pool","Deploy this additional executor; leave existing executors and vaults unchanged","Pause only the V3 control while configuring routes and adapter allowlisting","Verify constructor wiring and runtime bytecode including patched immutables; template hash is not deployed hash","Verify every route and live quotes","Complete V3/V4 funding execution and resume tests before publishing these pairs"],
   transactionsSent:0},null,2));
}catch(error){console.error(JSON.stringify({readOnly:true,error:error.shortMessage||error.message?.replace(/https?:\/\/\S+/g,"[redacted URL]")||"Plan failed",transactionsSent:0}));process.exitCode=1;}
