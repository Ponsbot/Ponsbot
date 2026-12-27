// Real RPC reads + disposable local EVM writes only; never wallet signing.
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {spawn} from "node:child_process";
import {parseEnv} from "node:util";
const local=parseEnv(await readFile(new URL("../.env.local",import.meta.url),"utf8"));
if(local.NEXT_PUBLIC_CONVEX_URL!=="https://brave-puffin-339.convex.cloud")throw Error("Wrong Pons project");
const forge=new URL("../.tools/foundry-v1.7.1/forge.exe",import.meta.url);
if(createHash("sha256").update(await readFile(forge)).digest("hex")!=="6df26c16a6e53519abdd09fcdacf9af1ecdb50e216ee1816fa8012b5a553ef48")throw Error("Forge checksum mismatch");
if(!local.ROBINHOOD_RPC_URL)throw Error("Pons RPC unavailable");
const {fileURLToPath}=await import("node:url");
// Only the RPC is inherited, never CDP or signing credentials.
const env={...process.env,PONS_PORTAL_FORK_RPC:local.ROBINHOOD_RPC_URL};
for(const key of Object.keys(env))if(/(?:CDP|PRIVATE_KEY|SIGNING_SECRET|WALLET_SECRET)/i.test(key))delete env[key];
const args=["test","--match-contract","PortalBridgeForkTest","-vv",...(process.argv.includes("--trace")?["-vvvv"]:[])];
const testIndex=process.argv.indexOf("--test");
if(testIndex>=0){const test=process.argv[testIndex+1];if(!/^testFork[A-Za-z0-9]+$/.test(test||""))throw Error("Invalid fork test name");args.push("--match-test",test);}
const result=await new Promise((resolve,reject)=>{
 const child=spawn(fileURLToPath(forge),args,{env,windowsHide:true,stdio:["ignore","pipe","pipe"]});
 let output=""; const collect=chunk=>{output+=chunk.toString();};
 child.stdout.on("data",collect);child.stderr.on("data",collect);
 const timer=setTimeout(()=>child.kill(),180000);
 child.on("error",reject);child.on("close",code=>{clearTimeout(timer);resolve({code,output});});
});
process.stdout.write(result.output.replaceAll(local.ROBINHOOD_RPC_URL,"[rpc redacted]").replace(/https?:\/\/[^\s"')]+/gi,"[URL redacted]"));
process.exitCode=result.code??1;
