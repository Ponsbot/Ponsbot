import {readFile,writeFile,rename,mkdir} from "node:fs/promises";
import {parseEnv} from "node:util";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {CdpClient} from "@coinbase/cdp-sdk";
import {createPublicClient,http,getAddress,getContractAddress,encodeDeployData,encodeFunctionData,keccak256,parseAbi,parseSignature,parseTransaction,recoverTransactionAddress,serializeTransaction} from "viem";
import {PONS_USDG_BRIDGE_ROUTES} from "../lib/pons-usdg-bridge-routes.ts";
const root=process.cwd(),e=parseEnv(await readFile(".env.local","utf8"));
if(root.toLowerCase()!=="c:\\users\\potato\\documents\\ponsbot\\ponsbot"||e.NEXT_PUBLIC_CONVEX_URL!=="https://brave-puffin-339.convex.cloud"||!e.CONVEX_DEPLOY_KEY?.startsWith("dev:brave-puffin-339|"))throw Error("Wrong Pons project");
const child={...process.env};for(const k of Object.keys(child))if(/^(CONVEX_|VERCEL_|GH_|GITHUB_)/.test(k))delete child[k];Object.assign(child,e);
const address=n=>{if(!/^0x[0-9a-f]{40}$/i.test(e[n]||""))throw Error(`${n} is missing`);return getAddress(e[n]);};
const admin=address("AUTOMATED_FEE_ADMIN_ADDRESS"),control=address("PONS_V3_AUTOMATED_FEE_CONTROL_ADDRESS"),adapter=address("PONS_V3_AUTOMATED_FEE_EXECUTION_ADAPTER_ADDRESS");
const wiring=[adapter,address("PONS_V2_FACTORY_ADDRESS"),address("PONS_V4_UNIVERSAL_ROUTER_ADDRESS"),address("PONS_PERMIT2_ADDRESS"),address("AUTOMATED_FEE_V3_ROUTER_ADDRESS"),address("AUTOMATED_FEE_WETH_ADDRESS"),control,address("PONSBOT_TOKEN_ADDRESS"),getAddress("0x5fc5360d0400a0fd4f2af552add042d716f1d168")];
const artifact=JSON.parse(await readFile("contracts/out/PonsBotBridgedBuybackExecutor.sol/PonsBotBridgedBuybackExecutor.json","utf8"));
const data=encodeDeployData({abi:artifact.abi,bytecode:artifact.bytecode.object,args:[wiring]});
const client=createPublicClient({transport:http(e.ROBINHOOD_RPC_URL,{timeout:20000,retryCount:2})});
const ctl=parseAbi(["function admin() view returns(address)","function processingEnabled() view returns(bool)","function pauseProcessing()","function enableProcessing()"]);
const ada=parseAbi(["function feeControl() view returns(address)","function setExecutor(address,bool)","function allowedExecutor(address) view returns(bool)","function allowedExecutorCodeHash(address) view returns(bytes32)"]);
const path=".deployment-private/pons-v3-usdg-bridge-deployment.json";
let journal;try{journal=JSON.parse(await readFile(path,"utf8"));}catch(err){if(err.code!=="ENOENT")throw err;}
function cli(args){return execFileSync(process.execPath,["--use-system-ca","node_modules/convex/bin/main.js",...args],{env:child,encoding:"utf8",timeout:45000,windowsHide:true,maxBuffer:1024*1024});}
const inline=code=>JSON.parse(cli(["run","--typecheck=disable","--codegen=disable","--inline-query",code]));
const clean=err=>String(err.shortMessage||err.message||"Deployment failed").replace(/https?:\/\/\S+/g,"[redacted URL]");
async function persist(){await mkdir(".deployment-private",{recursive:true});await writeFile(path+".tmp",JSON.stringify(journal,null,2),{mode:0o600});await rename(path+".tmp",path);}
try {
 if(await client.getChainId()!==4663)throw Error("Wrong chain");
 const [owner,adapterControl,balance,nonce]=await Promise.all([client.readContract({address:control,abi:ctl,functionName:"admin"}),client.readContract({address:adapter,abi:ada,functionName:"feeControl"}),client.getBalance({address:admin}),client.getTransactionCount({address:admin,blockTag:"pending"})]);
 if(owner.toLowerCase()!==admin.toLowerCase()||adapterControl.toLowerCase()!==control.toLowerCase())throw Error("Wrong V3 control/adapter");
 if(!journal){
   const initialNonce=nonce,executor=getContractAddress({from:admin,nonce:BigInt(nonce)});
   const identity=keccak256(new TextEncoder().encode(JSON.stringify({chain:4663,admin,wiring,initialNonce,initHash:keccak256(data),routes:PONS_USDG_BRIDGE_ROUTES})));
   const wasEnabled=await client.readContract({address:control,abi:ctl,functionName:"processingEnabled"});
   journal={identity,initialNonce,executor,admin,wiring,initHash:keccak256(data),wasEnabled,steps:[],createdAt:new Date().toISOString()};
 }
 if(journal.initHash!==keccak256(data)||journal.admin!==admin||JSON.stringify(journal.wiring)!==JSON.stringify(wiring))throw Error("Saved deployment does not match this build/configuration");
 const steps=[{name:"deploy",data},
   {name:"pause-v3",to:control,data:encodeFunctionData({abi:ctl,functionName:"pauseProcessing"})},
   ...PONS_USDG_BRIDGE_ROUTES.map(r=>({name:`route-${r.symbol}`,to:journal.executor,data:encodeFunctionData({abi:artifact.abi,functionName:"configureBridgeRoute",args:[r.asset,r.kind==="v3"?1:2,r.fee,r.tickSpacing]})})),
   {name:"allow-executor",to:adapter,data:encodeFunctionData({abi:ada,functionName:"setExecutor",args:[journal.executor,true]})},
   ...(journal.wasEnabled?[{name:"restore-v3",to:control,data:encodeFunctionData({abi:ctl,functionName:"enableProcessing"})}]:[])];
 console.log(JSON.stringify({plan:journal.identity,executor:journal.executor,admin,balanceWei:String(balance),steps:steps.length,execute:process.argv.includes("--execute")}));
 if(!process.argv.includes("--execute"))process.exit(0);
 if(balance<100_000_000_000_000n)throw Error("Admin has insufficient deployment funds");
 const program=inline("return (await ctx.db.query('automatedFeePrograms').withIndex('by_status_next_enrollment',q=>q.eq('status','enrolled')).first())?._id;");
 if(!program)throw Error("A Pons admin serialization program is required");
 const leaseId=`pons-v3-bridge:${randomUUID()}`;
 function lease(name){const payload={programId:program,leaseId,...(name!=="releaseDeploymentLease"?{externalDeploymentId:journal.identity}:{})};const out=cli(["run",`automatedFeeEngine:${name}`,JSON.stringify(payload)]);if(name==="acquireDeploymentLease"&&out.trim()!=="true")throw Error("Pons admin is busy");}
 lease("acquireDeploymentLease");
 try {
   await persist();
   const cdp=new CdpClient({apiKeyId:e.CDP_API_KEY_ID,apiKeySecret:e.CDP_API_SECRET||e.CDP_API_KEY_SECRET,walletSecret:e.CDP_WALLET_SECRET});
   const account=await cdp.evm.getAccount({name:e.AUTOMATED_FEE_ADMIN_CDP_ACCOUNT_NAME});
   if(account.address.toLowerCase()!==admin.toLowerCase())throw Error("CDP Pons admin mismatch");
   for(let i=0;i<steps.length;i++){
     lease("acquireDeploymentLease");
     const step=steps[i];let saved=journal.steps[i];
     if(saved?.confirmed)continue;
     if(!saved?.signed){
       const liveNonce=await client.getTransactionCount({address:admin,blockTag:"pending"});
       if(liveNonce!==journal.initialNonce+i)throw Error(`Unexpected admin nonce at ${step.name}`);
       await client.call({account:admin,...(step.to?{to:step.to}:{}),data:step.data,value:0n});
       const [gas,fees]=await Promise.all([client.estimateGas({account:admin,...(step.to?{to:step.to}:{}),data:step.data,value:0n}),client.estimateFeesPerGas()]);
       const maxFee=fees.maxFeePerGas;if(!maxFee||maxFee>100_000_000n)throw Error("Infrastructure gas price exceeds the deployment cap");
       const tx={chainId:4663,type:"eip1559",...(step.to?{to:step.to}:{}),data:step.data,value:0n,nonce:liveNonce,gas:(gas*110n+99n)/100n,maxFeePerGas:maxFee,maxPriorityFeePerGas:fees.maxPriorityFeePerGas};
       let signed;if(step.to){signed=(await cdp.evm.signTransaction({address:account.address,transaction:serializeTransaction(tx),idempotencyKey:`${journal.identity}:${i}`})).signature;}
       else{const sig=await cdp.evm.signHash({address:account.address,hash:keccak256(serializeTransaction(tx)),idempotencyKey:`${journal.identity}:${i}:create-hash`});signed=serializeTransaction(tx,parseSignature(sig.signature));}
       const parsed=parseTransaction(signed),sender=await recoverTransactionAddress({serializedTransaction:signed});
       if(sender.toLowerCase()!==admin.toLowerCase()||parsed.chainId!==4663||parsed.nonce!==liveNonce||parsed.data!==step.data||(parsed.to||"").toLowerCase()!==(step.to||"").toLowerCase()||(parsed.value??0n)!==0n)throw Error("Signed envelope mismatch");
       saved={name:step.name,hash:keccak256(signed),signed};journal.steps[i]=saved;await persist();
     }
     let receipt;try{receipt=await client.getTransactionReceipt({hash:saved.hash});}catch{}
     if(!receipt){let seen=false;try{seen=Boolean(await client.getTransaction({hash:saved.hash}));}catch{}if(!seen){const hash=await client.sendRawTransaction({serializedTransaction:saved.signed});if(hash!==saved.hash)throw Error("Broadcast hash mismatch");}receipt=await client.waitForTransactionReceipt({hash:saved.hash,confirmations:2,timeout:120000});}
     if(receipt.status!=="success")throw Error(`${step.name} reverted`);
     if(i===0&&receipt.contractAddress?.toLowerCase()!==journal.executor.toLowerCase())throw Error("Created address mismatch");
     saved.confirmed=true;saved.block=String(receipt.blockNumber);delete saved.signed;await persist();console.log(JSON.stringify({step:step.name,hash:saved.hash,status:"confirmed"}));
   }
   const code=await client.getCode({address:journal.executor});
   if(!code||code==="0x")throw Error("Executor code missing");
   const allowed=await client.readContract({address:adapter,abi:ada,functionName:"allowedExecutor",args:[journal.executor]});
   const hash=await client.readContract({address:adapter,abi:ada,functionName:"allowedExecutorCodeHash",args:[journal.executor]});
   if(!allowed||hash!==keccak256(code))throw Error("Adapter code pin mismatch");
   for(const r of PONS_USDG_BRIDGE_ROUTES){const p=await client.readContract({address:journal.executor,abi:artifact.abi,functionName:"bridgeRoutes",args:[r.asset]});if(p[0]!== (r.kind==="v3"?1:2)||p[1]!==r.fee||p[2]!==r.tickSpacing)throw Error(`Route mismatch ${r.symbol}`);}
   if((await client.readContract({address:control,abi:ctl,functionName:"processingEnabled"}))!==journal.wasEnabled)throw Error("Processing state not restored");
   journal.runtimeCodeHash=keccak256(code);journal.completedAt=new Date().toISOString();await persist();lease("completeExternalDeployment");
   console.log(JSON.stringify({complete:true,executor:journal.executor,codeHash:journal.runtimeCodeHash,routes:PONS_USDG_BRIDGE_ROUTES.length}));
 }finally{lease("releaseDeploymentLease");}
}catch(err){console.error(JSON.stringify({error:clean(err),executor:journal?.executor,resumable:Boolean(journal)}));process.exitCode=1;}
