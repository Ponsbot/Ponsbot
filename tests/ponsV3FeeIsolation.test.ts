import {afterEach,describe,expect,it} from "vitest";
import {feeEnv,withPonsFeeVersion} from "../lib/wallet-signer/pons-fee-stack";
import {PONS_V3_FACTORY} from "../lib/pons-v3";
const old=process.env.AUTOMATED_FEE_CONTROL_ADDRESS,next=process.env.PONS_V3_AUTOMATED_FEE_CONTROL_ADDRESS;
afterEach(()=>{if(old===undefined)delete process.env.AUTOMATED_FEE_CONTROL_ADDRESS;else process.env.AUTOMATED_FEE_CONTROL_ADDRESS=old;if(next===undefined)delete process.env.PONS_V3_AUTOMATED_FEE_CONTROL_ADDRESS;else process.env.PONS_V3_AUTOMATED_FEE_CONTROL_ADDRESS=next;});
describe("fee worker isolation",()=>{
 it("does not change shared environment or leak context between concurrent workers",async()=>{
  process.env.AUTOMATED_FEE_CONTROL_ADDRESS="legacy";process.env.PONS_V3_AUTOMATED_FEE_CONTROL_ADDRESS="new";
  const values=await Promise.all([
   withPonsFeeVersion(PONS_V3_FACTORY,async()=>{await Promise.resolve();return feeEnv.AUTOMATED_FEE_CONTROL_ADDRESS;}),
   withPonsFeeVersion(undefined,async()=>{await Promise.resolve();return feeEnv.AUTOMATED_FEE_CONTROL_ADDRESS;}),
  ]);
  expect(values).toEqual(["new","legacy"]);expect(process.env.AUTOMATED_FEE_CONTROL_ADDRESS).toBe("legacy");
  expect(feeEnv.AUTOMATED_FEE_CONTROL_ADDRESS).toBe("legacy");
 });
 it("never silently falls back to the legacy fee stack when V3 is missing",()=>{
  process.env.AUTOMATED_FEE_CONTROL_ADDRESS="legacy";delete process.env.PONS_V3_AUTOMATED_FEE_CONTROL_ADDRESS;
  expect(withPonsFeeVersion(PONS_V3_FACTORY,()=>feeEnv.AUTOMATED_FEE_CONTROL_ADDRESS)).toBeUndefined();
 });
});
