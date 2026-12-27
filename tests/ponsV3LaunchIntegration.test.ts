import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({rpc:{} as unknown}));
vi.mock("viem",async original=>({...await original<typeof import("viem")>(),createPublicClient:()=>mocks.rpc}));
import {encodeAbiParameters,encodeEventTopics,encodeFunctionData,zeroAddress,type Address} from "viem";
import {ponsV3FactoryAbi,PONS_V3_FACTORY,ponsPoolId} from "../lib/pons-v3";
import {readPonsV3LaunchState,transactionStatus} from "../lib/wallet-signer/service";
import type {TransactionStatusRequest} from "../lib/wallet-signer/policy";

const addr=(n:number)=>`0x${n.toString(16).padStart(40,"0")}` as Address;
const owner=addr(1),token=addr(2),recipient=addr(3),hook=addr(4),pair=addr(5);
const terms=`0x${"ab".repeat(32)}` as const;
afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();});
beforeEach(()=>vi.stubEnv("ROBINHOOD_RPC_URL","https://rpc.test"));

describe("V3 live preflight snapshot",()=>{
 function fixture(change:Record<string,unknown>={}) {
   const values={canLaunch:true,approvedPairTokens:true,getLaunchConfig:[10n**27n,0,200,-202000,true],
     previewLaunchEconomics:terms,launchFee:100n,pairTokenEconomics:[6,-70000,10n**27n],decimals:6,...change};
   const readContract=vi.fn(async({functionName}:{functionName:string})=>values[functionName as keyof typeof values]);
   mocks.rpc={getChainId:async()=>4663,getBlockNumber:async()=>123n,readContract};
   return readContract;
 }
 it("pins every native read to the same confirmed block and accepts zero pool fee",async()=>{
   const read=fixture();
   expect(await readPonsV3LaunchState(owner,zeroAddress,0n)).toMatchObject({blockNumber:123n,terms,fee:100n,supply:10n**27n,tick:-202000});
   expect(read.mock.calls.every(([call])=>(call as {blockNumber?:bigint}).blockNumber===123n)).toBe(true);
   expect(read.mock.calls.some(([call])=>call.functionName==="pairTokenEconomics")).toBe(false);
 });
 it("uses paired supply and token-oriented opening tick, and verifies six decimals",async()=>{
   const read=fixture();
   expect(await readPonsV3LaunchState(owner,pair,0n)).toMatchObject({supply:10n**27n,tick:-70000});
   expect(read.mock.calls.every(([call])=>(call as {blockNumber?:bigint}).blockNumber===123n)).toBe(true);
 });
 it.each([
   {canLaunch:false},{approvedPairTokens:false},{getLaunchConfig:[1n,0,200,-202000,false]},
   {getLaunchConfig:[0n,0,200,-202000,true]},{getLaunchConfig:[1n,0,0,0,true]},
   {previewLaunchEconomics:`0x${"0".repeat(64)}`},{pairTokenEconomics:[18,-70000,10n**27n]},
   {pairTokenEconomics:[6,887273,10n**27n]},{pairTokenEconomics:[6,0,0n]},
 ])("rejects unusable state before funding: %#",async change=>{
   fixture(change);await expect(readPonsV3LaunchState(owner,pair,0n)).rejects.toThrow();
 });
 it("rejects an RPC connected to another chain",async()=>{
   fixture();(mocks.rpc as {getChainId:()=>Promise<number>}).getChainId=async()=>1;
   await expect(readPonsV3LaunchState(owner,pair,0n)).rejects.toThrow("chain mismatch");
 });
});

describe("V3 confirmation attribution",()=>{
 function fixture(change:{event?:Record<string,unknown>;launch?:Record<string,unknown>;expected?:Record<string,unknown>;hook?:Address}={}) {
   const params={name:"Example",symbol:"EXAMPLE",logo:"",description:"",socials:{twitter:"",telegram:"",discord:"",website:"",farcaster:""},
     creatorFeeRecipient:recipient,creatorTaxBps:0,buybackEnabled:false,expectedEconomics:terms,salt:terms};
   const input=encodeFunctionData({abi:ponsV3FactoryAbi,functionName:"launchTokenInstant",args:[params,0n,pair,0n,0n]});
   const event={token,deployer:owner,pairToken:pair,launchConfigId:0n,positionId:1n,startTick:202000,...change.event};
   const log={address:PONS_V3_FACTORY,topics:encodeEventTopics({abi:ponsV3FactoryAbi,eventName:"TokenLaunchedInstant",args:{token:event.token as Address,deployer:event.deployer as Address,pairToken:event.pairToken as Address}}),
     data:encodeAbiParameters([{type:"uint256"},{type:"uint256"},{type:"int24"}],[event.launchConfigId as bigint,event.positionId as bigint,event.startTick as number])};
   const record={token,curve:zeroAddress,deployer:owner,pairToken:pair,creatorFeeRecipient:recipient,phase:2,poolFee:0,tickSpacing:200,creatorTaxBps:0,buybackEnabled:false,exists:true,...change.launch};
   const readContract=vi.fn(async({functionName}:{functionName:string})=>functionName==="hookOf"?change.hook??hook:record);
   mocks.rpc={getTransaction:async()=>({from:owner,to:PONS_V3_FACTORY,value:100n,input}),getTransactionReceipt:async()=>({status:"success",blockNumber:123n,logs:[log]}),readContract};
   const request={chainId:4663,ownerReference:"x:123",walletRef:owner,expectedFrom:owner,expectedTo:PONS_V3_FACTORY,
     expectedFactory:PONS_V3_FACTORY,expectedCreatorFeeRecipient:recipient,expectedTokenAddress:token,
     transactionHash:`0x${"1".repeat(64)}`,operationType:"pons_v2_launch",expectedValueWei:"100",...change.expected} as TransactionStatusRequest;
   return {request,readContract};
 }
 it("confirms an instant pool with its NFT and per-token hook",async()=>{
   const {request,readContract}=fixture();const result=await transactionStatus(request);
   expect(result).toMatchObject({status:"confirmed",tokenAddress:token,positionId:"1",poolId:ponsPoolId(token,pair,0,200,hook),protocolVersion:3,devBuySucceeded:false});
   expect(readContract.mock.calls.every(([call])=>(call as {blockNumber?:bigint}).blockNumber===123n)).toBe(true);
 });
 it.each([
   {event:{launchConfigId:2n}},{event:{positionId:0n}},{event:{token:addr(9)}},{event:{deployer:addr(9)}},
   {launch:{pairToken:addr(9)}},{launch:{deployer:addr(9)}},{launch:{token:addr(9)}},
   {launch:{creatorFeeRecipient:addr(9)}},{launch:{creatorTaxBps:100}},{launch:{buybackEnabled:true}},
   {launch:{phase:0}},{hook:zeroAddress},{event:{startTick:202001}},
 ])("does not report success for the wrong launch state: %#",async change=>{
   const {request}=fixture(change);await expect(transactionStatus(request)).rejects.toThrow();
 });
});
