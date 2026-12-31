import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { retryInteraction } from "../convex/xReplies";
import type { WalletCommand } from "../convex/walletCommands";

const senderAddress = `0x${"1".repeat(40)}`;
const recipientAddress = `0x${"2".repeat(40)}`;
const invoke = (ctx: unknown) => (retryInteraction as unknown as {
  _handler(ctx: unknown, args: {postId:string}): Promise<void>;
})._handler(ctx, {postId:"123"});
type Ref = Parameters<typeof getFunctionName>[0];
type Args = Record<string, unknown>;
type Wallet = {address:string;status:string;ponsApiReserveId?:string};

function fixture(command: WalletCommand, options: {recipientWallet?:Wallet;sender?:Wallet|null;bound?:boolean;retryCount?:number;provisionFails?:boolean} = {}) {
  const current = {
    user:{xUserId:"111",username:"alice",verified:true},
    interaction:{postId:"123",authorXUserId:"111",status:"processing",createdAt:Date.now(),
      text:command.kind === "launch" ? "@Ponsbotfamily launch Example $EXAMPLE assign fees to @bob" : command.kind === "reassign_fees"
        ? "@Ponsbotfamily reassign $BEE6 fees to @bob" : "@Ponsbotfamily send 66 $BEE6 to @bob",
      parsedIntentJson:JSON.stringify({kind:"command",command}),
      ...(options.bound?{recipientXUserId:"222",recipientAddress}:{}),
      ...(options.retryCount?{retryCount:options.retryCount}:{}),
    },
  };
  const calls:Array<{name:string;args:Args}> = [];
  const runQuery = vi.fn(async (ref:Ref,args:Args = {}) => {
    const name=getFunctionName(ref);calls.push({name,args});
    if(name === "xReplies:getRetryContext") return current;
    if(name === "wallets:getXUserAndWallet") return args.xUserId === "111"
      ? {user:current.user,wallet:options.sender === undefined ? {address:senderAddress,status:"active"} : options.sender}
      : {user:{xUserId:"222",username:"bob"},wallet:options.recipientWallet || null};
    return null;
  });
  const runMutation = vi.fn(async (ref:Ref,args:Args = {}) => {
    const name=getFunctionName(ref);calls.push({name,args});
    if(name === "xFloodProtection:guardQueued") return {suppressed:false};
    if(name === "xReplies:bindInteractionRecipient") return {recipientXUserId:args.recipientXUserId,recipientAddress:args.recipientAddress};
    if(name === "xReplyQueue:enqueue") return {status:"queued"};
    return null;
  });
  const runAction = vi.fn(async (ref:Ref,args:Args = {}) => {
    const name=getFunctionName(ref);calls.push({name,args});
    if(name === "wallets:ensureWallet") {
      if(options.provisionFails) return null;
      return {address:recipientAddress,status:"active"};
    }
    if(name === "wallets:executeCommand") return {ok:true,message:"✅ Success!"};
    throw Error(`Unexpected test action: ${name}`);
  });
  return {current,calls,runQuery,runMutation,runAction,scheduler:{runAfter:vi.fn()}};
}

beforeEach(() => {
  for(const key of ["X_REPLIES_ENABLED","X_CRYPTO_EXECUTION_ENABLED"]) vi.stubEnv(key,"true");
  vi.stubEnv("X_STANDALONE_MENTIONS_ENABLED","false");vi.stubEnv("TRADING_AGENTS_ENABLED","false");
  for(const key of ["X_API_KEY","X_API_SECRET","X_ACCESS_TOKEN","X_ACCESS_TOKEN_SECRET"]) vi.stubEnv(key,"synthetic-x-test-value");
  vi.stubGlobal("fetch",vi.fn(async () => new Response(JSON.stringify({data:{id:"222",username:"bob",verified:false}}))));
});
afterEach(() => {vi.unstubAllGlobals();vi.unstubAllEnvs();});

const commands:WalletCommand[] = [
  {kind:"send",amount:"66",unit:"token",token:"BEE6",recipient:"@bob"},
  {kind:"buy_and_send",amount:"5",unit:"usd",token:"BEE6",recipient:"@bob",slippageBps:250},
  {kind:"reassign_fees",token:"BEE6",recipient:"@bob"},
  {kind:"launch",launchMode:"pons",name:"Example",symbol:"EXAMPLE",feeRecipient:"@bob"},
];

describe("X recipient wallet-founding events", () => {
  it.each(commands)("prepares a standard recipient wallet for $kind and continues to a reply", async command => {
    const ctx=fixture(command);await invoke(ctx);
    expect(ctx.calls.filter(c=>c.name === "wallets:ensureWallet")).toEqual([{name:"wallets:ensureWallet",args:{xUserId:"222"}}]);
    expect(ctx.calls).toContainEqual({name:"xReplies:bindInteractionRecipient",args:{postId:"123",recipientXUserId:"222",recipientAddress}});
    expect(ctx.calls.find(c=>c.name === "wallets:executeCommand")?.args).toMatchObject({recipientAddress,parsedCommandJson:JSON.stringify(command)});
    expect(ctx.calls.some(c=>c.name === "xReplyQueue:enqueue")).toBe(true);
    expect(ctx.calls.some(c=>c.name === "xReplies:scheduleInteractionRetry")).toBe(false);
    expect(ctx.calls.findIndex(c=>c.name === "wallets:ensureWallet")).toBeLessThan(ctx.calls.findIndex(c=>c.name === "wallets:executeCommand"));
  });
  it.each([undefined,"already-assigned-api-reserve"])("preserves an existing canonical recipient wallet (%s)", async reserve => {
    const ctx=fixture(commands[0],{recipientWallet:{address:recipientAddress,status:"active",...(reserve?{ponsApiReserveId:reserve}:{})}});
    await invoke(ctx);
    expect(ctx.calls.some(c=>c.name === "wallets:ensureWallet")).toBe(false);
    expect(ctx.calls.find(c=>c.name === "wallets:executeCommand")?.args.recipientAddress).toBe(recipientAddress);
  });
  it("reuses the immutable recipient binding on a worker retry without resolving the handle again", async () => {
    const ctx=fixture(commands[0],{bound:true});await invoke(ctx);
    expect(fetch).not.toHaveBeenCalled();expect(ctx.calls.some(c=>c.name === "wallets:ensureWallet")).toBe(false);
    expect(ctx.calls.find(c=>c.name === "wallets:executeCommand")?.args.recipientAddress).toBe(recipientAddress);
  });
  it("does not allocate a recipient wallet when execution is paused", async () => {
    vi.stubEnv("X_CRYPTO_EXECUTION_ENABLED","false");const ctx=fixture(commands[0]);await invoke(ctx);
    expect(fetch).not.toHaveBeenCalled();expect(ctx.calls.some(c=>c.name === "wallets:ensureWallet")).toBe(false);
    expect(ctx.calls.find(c=>c.name === "wallets:executeCommand")?.args.recipientAddress).toBeUndefined();
  });
  it.each([null,{address:senderAddress,status:"frozen"}])("does not provision recipients for an unavailable sender (%j)", async sender => {
    const ctx=fixture(commands[0],{sender});await invoke(ctx);
    expect(fetch).not.toHaveBeenCalled();expect(ctx.calls.some(c=>c.name === "wallets:ensureWallet")).toBe(false);
  });
  it("passes explicit destination addresses without allocating or looking up an X account", async () => {
    const ctx=fixture({...commands[0],recipient:recipientAddress} as WalletCommand);await invoke(ctx);
    expect(fetch).not.toHaveBeenCalled();expect(ctx.calls.some(c=>c.name === "wallets:ensureWallet")).toBe(false);
    expect(ctx.calls.find(c=>c.name === "wallets:executeCommand")?.args.recipientAddress).toBe(recipientAddress);
  });
  it("does not execute against an absent wallet when provisioning is temporarily unfinished", async () => {
    const ctx=fixture(commands[0],{provisionFails:true});const log=vi.spyOn(console,"error").mockImplementation(()=>{});
    try {await invoke(ctx);} finally {log.mockRestore();}
    expect(ctx.calls.some(c=>c.name === "wallets:executeCommand")).toBe(false);
    expect(ctx.calls.some(c=>c.name === "xReplies:bindInteractionRecipient")).toBe(false);
    expect(ctx.calls.some(c=>c.name === "xReplies:scheduleInteractionRetry")).toBe(true);
  });
  it("does not revive an exhausted historical request", async () => {
    const ctx=fixture(commands[0],{retryCount:6});await invoke(ctx);
    expect(ctx.runAction).not.toHaveBeenCalled();expect(ctx.runMutation).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
  });
});
