import { AsyncLocalStorage } from "node:async_hooks";
import { isPonsV3Factory } from "../pons-v3";

// Request-local configuration. Never mutate process.env: old-token and new-token
// workers can run concurrently inside the same server process.
const stackContext=new AsyncLocalStorage<2|3>();
const isolated=new Set([
  "AUTOMATED_FEE_CONTROL_ADDRESS","AUTOMATED_FEE_VAULT_FACTORY_ADDRESS","AUTOMATED_FEE_VAULT_IMPLEMENTATION_ADDRESS",
  "AUTOMATED_FEE_EXECUTION_ADAPTER_ADDRESS","AUTOMATED_FEE_NATIVE_BUYBACK_EXECUTOR_ADDRESS","AUTOMATED_FEE_PAIRED_BUYBACK_EXECUTOR_ADDRESS",
  "AUTOMATED_FEE_BRIDGED_BUYBACK_EXECUTOR_ADDRESS",
  "CREATOR_SELF_BUYBACK_NEW_LAUNCH_FACTORY_ADDRESS","CREATOR_SELF_BUYBACK_NEW_LAUNCH_EXECUTOR_ADDRESS",
  "CREATOR_SELF_BUYBACK_NEW_LAUNCH_FACTORY_CODE_HASH","CREATOR_SELF_BUYBACK_NEW_LAUNCH_EXECUTOR_CODE_HASH",
]);
export const feeEnv:NodeJS.ProcessEnv=new Proxy(process.env,{
  get(target,key:string){return stackContext.getStore()===3 && isolated.has(key)?target[`PONS_V3_${key}`]:target[key];},
});
export function withPonsFeeVersion<T>(factory:string|undefined,work:()=>T):T {
  return stackContext.run(isPonsV3Factory(factory)?3:2,work);
}
export function currentFeeVersion(){return stackContext.getStore()??2;}
