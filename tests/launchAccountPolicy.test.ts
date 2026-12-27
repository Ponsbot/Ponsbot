import { describe, expect, it, vi } from "vitest";
import { executeCommand } from "../convex/wallets";
import { launchAccountRejection, VERIFIED_LAUNCH_REQUIRED_MESSAGE } from "../lib/launch-account-policy";
import { ponsApiFailureMessage } from "../lib/pons-launch-api-policy";

const invoke = (ctx: unknown, args: unknown) => (executeCommand as unknown as {
  _handler: (ctx: unknown, args: unknown) => Promise<{ok:boolean;message:string}>
})._handler(ctx, args);

describe("verified launch admission", () => {
  it.each([false, undefined])("rejects unverified/missing verification (%s)", verified => {
    expect(launchAccountRejection(verified)).toBe(VERIFIED_LAUNCH_REQUIRED_MESSAGE);
  });
  it("accepts verified accounts and maps API denial consistently", () => {
    expect(launchAccountRejection(true)).toBeUndefined();
    expect(ponsApiFailureMessage("account_not_verified")).toBe(VERIFIED_LAUNCH_REQUIRED_MESSAGE);
  });
  it.each(["x", "terminal", "telegram"])("rejects %s launch before wallet, gas, fee configuration or recipient work", async source => {
    const runQuery = vi.fn().mockResolvedValue({user:{verified:false,username:"alice"},wallet:null});
    const runMutation=vi.fn(),runAction=vi.fn();
    const result=await invoke({runQuery,runMutation,runAction},{sourcePostId:"post",xUserId:"123",source,
      text:"@Ponsbotfamily launch Example $EXAMPLE assign 50% of fees to buyback and burn",
      parsedCommandJson:JSON.stringify({kind:"launch",launchMode:"pons",name:"Example",symbol:"EXAMPLE",selfBurnBps:5000})});
    expect(result).toEqual({ok:false,message:VERIFIED_LAUNCH_REQUIRED_MESSAGE});
    expect(runQuery).toHaveBeenCalledTimes(1);
    expect(runMutation).not.toHaveBeenCalled();expect(runAction).not.toHaveBeenCalled();
  });
  it("allows a verified launch to reach launch-specific wallet provisioning", async () => {
    const runQuery=vi.fn().mockResolvedValue({user:{verified:true,username:"alice"},wallet:null});
    const runAction=vi.fn().mockResolvedValue(null),runMutation=vi.fn();
    const result=await invoke({runQuery,runAction,runMutation},{sourcePostId:"post",xUserId:"123",text:"@Ponsbotfamily launch Example $EXAMPLE"});
    expect(result.message).not.toBe(VERIFIED_LAUNCH_REQUIRED_MESSAGE);
    expect(runAction.mock.calls[0][1]).toEqual({xUserId:"123",forLaunch:true});
  });
});
