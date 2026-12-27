import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {newLaunchFeeRejection,NEW_LAUNCH_SELF_BURN_UNAVAILABLE} from "../lib/new-launch-fee-policy";

const launch={kind:"launch" as const,launchMode:"pons" as const,name:"Example",symbol:"EXAMPLE"};
describe("direct creator fees for every new launch",()=>{
 it.each([{}, {creatorTaxBps:250,nativeBuybackEnabled:true}, {holderFeeSharing:true}, {feeRecipient:"@alice"}, {feeRecipient:`0x${"1".repeat(40)}`}])("retains native Pons options %j",options=>{
  expect(newLaunchFeeRejection({...launch,...options})).toBeUndefined();
 });
 it.each([0,5000,10000])("explicitly rejects a new custom self-burn layer at %i bps",selfBurnBps=>{
  expect(newLaunchFeeRejection({...launch,selfBurnBps})).toBe(NEW_LAUNCH_SELF_BURN_UNAVAILABLE);
 });
 it("does not change existing-token percentage reassignment",()=>{
  expect(newLaunchFeeRejection({kind:"reassign_fees",token:"EXAMPLE",recipient:"self_burn",selfBurnBps:5000})).toBeUndefined();
 });
 it("never reserves, predicts, or schedules a new vault from wallet execution/publication",()=>{
  const source=readFileSync(new URL("../convex/wallets.ts",import.meta.url),"utf8");
  expect(source).not.toContain("internal.automatedFeeEngine.reservePrelaunchEnrollment");
  expect(source).not.toContain("internal.automatedFeeEngine.predictNewLaunchVault");
  expect(source).not.toContain("internal.automatedFeeEngine.bindAndDeployNewLaunch");
  expect(source).toContain("requireFeeRoute:false");
 });
});
