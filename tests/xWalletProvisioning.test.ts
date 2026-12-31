import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { readFileSync } from "node:fs";
import type { WalletCommand } from "../convex/walletCommands";
import { executeCommand } from "../convex/wallets";
import { newXLaunchRejection, xWalletProvisioningKind, X_WALLET_REQUIRED_MESSAGE } from "../lib/x-wallet-provisioning";

const m = vi.hoisted(() => ({ fetch: vi.fn() }));
const address = `0x${"1".repeat(40)}`;
const image = "https://pbs.twimg.com/media/test.png";
const launch: Extract<WalletCommand, {kind:"launch"}> = {kind:"launch",launchMode:"pons",name:"Example",symbol:"EXAMPLE"};
const invoke = (ctx: unknown, args: unknown) => (executeCommand as unknown as {
  _handler(ctx: unknown, args: unknown): Promise<{ok:boolean;message:string}>
})._handler(ctx,args);

function fixture(wallet: unknown = null) {
  const calls: string[] = [];
  const runQuery = vi.fn(async (ref: Parameters<typeof getFunctionName>[0], _args?: unknown) => {
    const name=getFunctionName(ref);calls.push(name);
    if (name === "wallets:getXUserAndWallet") return {user:{username:"alice",verified:true},wallet};
    if (name === "registry:runtimeConfig") return {pairs:[]};
    if (name === "wallets:resolveKnownToken") return address;
    return null;
  });
  const runAction = vi.fn(async (ref: Parameters<typeof getFunctionName>[0], _args?: unknown) => { calls.push(getFunctionName(ref));return null; });
  const runMutation = vi.fn(async (ref: Parameters<typeof getFunctionName>[0], _args?: unknown) => {
    const name=getFunctionName(ref);calls.push(name);
    return name === "wallets:consumeWalletLimit" ? {allowed:true,count:1,remaining:9} : null;
  });
  return {calls,runQuery,runAction,runMutation};
}
beforeEach(() => {
  vi.stubEnv("WALLET_SIGNER_URL","https://signer.example.test");vi.stubEnv("WALLET_SIGNER_TOKEN","synthetic-test-credential");
  vi.stubEnv("X_CRYPTO_EXECUTION_ENABLED", "true");
  m.fetch.mockReset().mockImplementation(async () => new Response(JSON.stringify({valid:true})));vi.stubGlobal("fetch",m.fetch);
});
afterEach(() => {vi.unstubAllEnvs();vi.unstubAllGlobals();});

describe("X wallet allocation boundary", () => {
  it("does not assign a wallet or run preflight for a transaction while paused", async () => {
    vi.stubEnv("X_CRYPTO_EXECUTION_ENABLED", "false");const ctx=fixture();
    const result=await invoke(ctx,{sourcePostId:"post",xUserId:"123",text:"launch Example $EXAMPLE",mediaUrl:image});
    expect(result.message).toContain("temporarily paused");expect(ctx.runAction).not.toHaveBeenCalled();expect(ctx.runMutation).not.toHaveBeenCalled();expect(m.fetch).not.toHaveBeenCalled();
  });
  it.each(["create_wallet","show_wallet","show_balance"] as const)("explicit %s may create a regular wallet", kind => {
    expect(xWalletProvisioningKind({kind})).toBe("regular");
  });
  it("keeps first launches distinct from informational requests", () => {
    expect(xWalletProvisioningKind(launch)).toBe("launch");
    expect(xWalletProvisioningKind({kind:"show_burned",token:"EXAMPLE"})).toBe("none");
    expect(xWalletProvisioningKind({kind:"unknown",reason:"invalid"})).toBe("none");
  });
  it.each([
    ["buy $5 of EXAMPLE",{kind:"buy",token:"EXAMPLE",amount:"5",unit:"usd",slippageBps:250}],
    ["burn 66 BEE6",{kind:"burn",token:"BEE6",amount:"66",unit:"token"}],
    ["send 66 BEE6 to @bob",{kind:"send",token:"BEE6",amount:"66",unit:"token",recipient:"@bob"}],
    ["claim creator fees",{kind:"claim_fees"}],
  ] as const)("does not allocate an empty wallet just to reject %s", async (text,command) => {
    const ctx=fixture();const result=await invoke(ctx,{sourcePostId:"post",xUserId:"123",text,parsedCommandJson:JSON.stringify(command)});
    expect(result).toEqual({ok:false,message:X_WALLET_REQUIRED_MESSAGE});
    expect(ctx.runAction).not.toHaveBeenCalled();expect(ctx.runMutation).not.toHaveBeenCalled();
  });
  it.each(["show my wallet","create my wallet","check my balance"])("preserves explicit wallet/balance provisioning: %s", async text => {
    const ctx=fixture();await invoke(ctx,{sourcePostId:"post",xUserId:"123",text});
    expect(ctx.runAction).toHaveBeenCalledWith(expect.anything(),{xUserId:"123"});
  });
  it("answers a burn-stat question without creating any wallet", async () => {
    const ctx=fixture();m.fetch.mockImplementation(async () => new Response(JSON.stringify({raw:"100",decimals:0,totalSupplyRaw:"1000",symbol:"EXAMPLE",usdValue:5})));
    const result=await invoke(ctx,{sourcePostId:"post",xUserId:"123",text:`how much ${address} has been burned?`});
    expect(result.ok).toBe(true);expect(result.message).toContain("Burned:");
    expect(ctx.runAction).not.toHaveBeenCalled();expect(ctx.runMutation).not.toHaveBeenCalled();
  });
  it("does not provision for malformed commands or reserved ticker errors", async () => {
    for(const text of ["launch Pons Bot $PONSBOT","launch Example ticker TOOLONGTICKER","buy"]) {
      const ctx=fixture();await invoke(ctx,{sourcePostId:"post",xUserId:"123",text,mediaUrl:image});
      expect(ctx.runAction).not.toHaveBeenCalled();expect(ctx.runMutation).not.toHaveBeenCalled();
    }
  });
  it("does not assign a reserve for launch options requiring a funded wallet", async () => {
    const ctx=fixture();await invoke(ctx,{sourcePostId:"post",xUserId:"123",text:"launch Example $EXAMPLE buy $5",mediaUrl:image});
    expect(ctx.runAction).not.toHaveBeenCalled();expect(ctx.runMutation).not.toHaveBeenCalled();
  });
  it.each([undefined,"https://example.com/test.png","https://pbs.twimg.com.evil.test/test.png"])("rejects absent/untrusted art before assignment (%s)", mediaUrl => {
    expect(newXLaunchRejection(launch,mediaUrl)).toContain("Attach a PNG");
  });
  it("checks artwork and pairing before assigning the first launch reserve", async () => {
    const ctx=fixture();await invoke(ctx,{sourcePostId:"post",xUserId:"123",text:"launch Example $EXAMPLE",mediaUrl:image});
    expect(ctx.runAction.mock.calls.map(([ref])=>getFunctionName(ref))).toEqual(["ponsV2:refreshRegistry","wallets:ensureWallet"]);
    expect(ctx.runAction.mock.calls.at(-1)?.[1]).toEqual({xUserId:"123",forLaunch:true});
    expect(m.fetch).toHaveBeenCalledWith("https://signer.example.test/v1/launch-api/preflight",expect.objectContaining({method:"POST"}));
    expect(JSON.parse(m.fetch.mock.calls[0][1].body)).toMatchObject({name:"Example",mediaUrl:image});
    expect(ctx.calls.indexOf("wallets:consumeWalletLimit")).toBeLessThan(ctx.calls.indexOf("wallets:ensureWallet"));
  });
  it("does not assign after an artwork preflight failure", async () => {
    const ctx=fixture();m.fetch.mockImplementation(async () => new Response(JSON.stringify({diagnosticCode:"PONS_API_UNSUPPORTED_IMAGE"}),{status:400}));
    const result=await invoke(ctx,{sourcePostId:"post",xUserId:"123",text:"launch Example $EXAMPLE",mediaUrl:image});
    expect(result.ok).toBe(false);expect(ctx.calls).not.toContain("wallets:ensureWallet");
  });
  it("does not assign after a pairing preflight failure", async () => {
    const ctx=fixture();ctx.runAction.mockRejectedValue(new Error("requested Pons V2 pair is not currently approved"));
    await invoke(ctx,{sourcePostId:"post",xUserId:"123",text:"launch Example $EXAMPLE",mediaUrl:image});
    expect(ctx.calls).not.toContain("wallets:ensureWallet");expect(m.fetch).not.toHaveBeenCalled();
  });
  it("does not assign after the daily action limit is reached", async () => {
    const ctx=fixture();ctx.runMutation.mockImplementation(async ref => {const name=getFunctionName(ref);ctx.calls.push(name);return name==="wallets:consumeWalletLimit"?{allowed:false,count:10,remaining:0}:null;});
    const result=await invoke(ctx,{sourcePostId:"post",xUserId:"123",text:"launch Example $EXAMPLE",mediaUrl:image});
    expect(result.message).toContain("wallet action limit");expect(ctx.calls).not.toContain("wallets:ensureWallet");
  });
  it.each(["terminal","telegram"])("leaves %s provisioning behavior intact", async source => {
    const ctx=fixture();await invoke(ctx,{sourcePostId:"post",xUserId:"123",source,text:"buy $5 of EXAMPLE"});
    expect(ctx.runAction).toHaveBeenCalledWith(expect.anything(),{xUserId:"123"});
  });
  it("keeps X lookup/draft handlers and pre-parse paths allocation-free", () => {
    const source=readFileSync(new URL("../convex/xReplies.ts",import.meta.url),"utf8");
    // Recipient transfers/fee assignments and the authenticated terminal
    // recipient resolver may provision; drafts and the retry handler may not.
    expect(source.match(/internal\.wallets\.ensureWallet/g)).toHaveLength(2);
    const retry=source.slice(source.indexOf("export const retryInteraction"),source.indexOf("export const publishLiquidityRecoveryOutcome"));
    expect(retry).not.toContain("internal.wallets.ensureWallet");
  });
});
