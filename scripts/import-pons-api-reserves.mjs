import { readFile, realpath } from "node:fs/promises";
import { parseEnv } from "node:util";
import {fileURLToPath} from "node:url";
import { createHash } from "node:crypto";
import { CdpClient } from "@coinbase/cdp-sdk";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { EnrollmentStore } from "./pons-api-enrollment/store.mjs";
import { requirePonsEnvironment } from "./pons-api-enrollment/core.mjs";
import { encryptPonsApiKey } from "../lib/wallet-signer/pons-api-secrets.ts";

// Dry-run by default. No plaintext file/export and no process.env mutation.
try {
  const root=await realpath(new URL("../",import.meta.url));
  if(root.toLowerCase()!=="c:\\users\\potato\\documents\\ponsbot\\ponsbot")throw new Error();
  const env=parseEnv(await readFile(new URL("../.env.local",import.meta.url),"utf8"));
  requirePonsEnvironment(env);
  if(!env.WALLET_SIGNER_TOKEN || !env.WALLET_SIGNER_IDEMPOTENCY_SECRET || env.WALLET_SIGNER_IDEMPOTENCY_SECRET.length<32)throw new Error();
  const state=await new EnrollmentStore(fileURLToPath(new URL("../.deployment-private/pons-api-enrollment",import.meta.url))).read();
  const ready=state.wallets.filter(w=>w.status==="key_captured"&&w.apiVerifiedAt&&w.apiKey&&!w.assignedTo&&!w.xUserId&&!w.ownerId);
  console.log(JSON.stringify({verifiedCandidates:ready.length,total:state.wallets.length,mode:process.argv.includes("--import")?"import":"dry-run"}));
  if(process.argv.includes("--import")){
    const cdp=new CdpClient({apiKeyId:env.CDP_API_KEY_ID,apiKeySecret:env.CDP_API_KEY_SECRET,walletSecret:env.CDP_WALLET_SECRET});
    const witness=await cdp.evm.getAccount({name:env.AUTOMATED_FEE_ADMIN_CDP_ACCOUNT_NAME});
    if(witness.address.toLowerCase()!==env.AUTOMATED_FEE_ADMIN_ADDRESS.toLowerCase())throw new Error();
    const convex=new ConvexHttpClient(env.NEXT_PUBLIC_CONVEX_URL);let imported=0;
    for(const wallet of ready){
      const account=await cdp.evm.getAccount({name:wallet.name});
      if(account.address.toLowerCase()!==wallet.address.toLowerCase())throw new Error();
      const response=await fetch("https://launchapi.ponsfamily.com/v1/account/limits",{headers:{authorization:`Bearer ${wallet.apiKey}`,"user-agent":"PonsBot-ReserveImport/1.0"},redirect:"error",signal:AbortSignal.timeout(20_000)});
      const limits=await response.json();
      if(!response.ok||limits.wallet?.toLowerCase()!==wallet.address.toLowerCase())throw new Error();
      const encryptedApiKey=encryptPonsApiKey(wallet.apiKey,wallet.address,env.WALLET_SIGNER_IDEMPOTENCY_SECRET);
      const signerUrl=env.WALLET_SIGNER_URL || `${env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/,"")}/api/wallet-signer`;
      if(new URL(signerUrl).protocol!=="https:")throw new Error();
      const proofResponse=await fetch(`${signerUrl}/v1/launch-api/validate-reserve`,{method:"POST",headers:{authorization:`Bearer ${env.WALLET_SIGNER_TOKEN}`,"content-type":"application/json"},redirect:"error",signal:AbortSignal.timeout(45_000),
        body:JSON.stringify({address:wallet.address,accountName:wallet.name,encryptedApiKey})});
      const proof=await proofResponse.json();
      const keyFingerprint=createHash("sha256").update(wallet.apiKey).digest("hex");
      if(!proofResponse.ok||proof.verified!==true||proof.keyFingerprint!==keyFingerprint)throw new Error();
      const result=await convex.mutation(makeFunctionReference("ponsApiWallets:importReserve"),{secret:env.WALLET_SIGNER_TOKEN,address:wallet.address,accountName:wallet.name,
        encryptedApiKey,keyFingerprint,apiVerifiedAt:Date.now()});
      if(result.imported)imported++;
    }
    console.log(JSON.stringify({imported,existing:ready.length-imported,activatedForNewWalletsOnly:true}));
  }
}catch{console.error("Reserve import stopped. Check Pons configuration, verified inventory and project identity privately. No credentials are printed.");process.exitCode=1;}
