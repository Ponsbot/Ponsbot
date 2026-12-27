import { afterEach, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { tick, save } from "../convex/tradingAgentPnl";
import { initialPnlState } from "../lib/trading-agents/pnl";
import { geckoSharedFetch } from "../lib/gecko-shared";
vi.mock('../lib/gecko-shared',()=>({geckoSharedFetch:vi.fn()}));
const invoke=(fn:unknown,ctx:unknown,args:unknown)=>(fn as {_handler:(ctx:unknown,args:unknown)=>Promise<unknown>})._handler(ctx,args);
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.clearAllMocks();});
function enable(){vi.stubEnv("TRADING_AGENTS_ENABLED","true");vi.stubEnv("TRADING_AGENTS_WEBSITE_ENABLED","true");vi.stubEnv("WALLET_SIGNER_TOKEN","test-secret");vi.stubEnv("NEXT_PUBLIC_SITE_URL","https://example.com");}
it.each([false,true])("recovers an omitted detail price only with a fresh independently priced fallback (stale=%s)",async(stale)=>{
  enable();const now=Date.now(),token="0x1111111111111111111111111111111111111111",state=initialPnlState();
  state.lots[token]={amount:"1000000000000000000",costUsd:2};state.open=[{token,amount:"1000000000000000000",costUsd:2,at:now-1000}];
  const fetch=vi.fn(async(url:URL)=>({ok:true,json:async()=>url.pathname.endsWith("markets")?{tokens:[{address:token,decimals:18,priceUsd:3,priceObservedAt:now-(stale?3600000:0)}]}:{complete:true,observedAt:now,tokens:[{token,amount:"1000000000000000000"}]}}));
  vi.stubGlobal("fetch",fetch);
  vi.mocked(geckoSharedFetch).mockResolvedValue(new Response(JSON.stringify({data:[]})));
  const runMutation=vi.fn(async(ref:Parameters<typeof getFunctionName>[0])=>getFunctionName(ref).endsWith(":lease")?{id:"agent",walletAddress:token,stateJson:JSON.stringify(state),jobs:[]}:true);
  await invoke(tick,{runMutation},{});
  const args=(runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string}])[1];
  expect(JSON.parse(args.stateJson).total).toMatchObject({dayUsd:stale?null:1,lifetimeUsd:stale?null:1});
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0].pathname).toBe("/api/wallet-signer/v1/agents/markets");
});
it.each(["failed batch","temporary omission","expired valuation","changed balance"])("handles pricing gaps safely: %s",async(mode)=>{
  enable();const now=Date.now(),token="0x1111111111111111111111111111111111111111",state=initialPnlState();
  state.lots[token]={amount:"100",costUsd:2};state.open=[{token,amount:"100",costUsd:2,at:now-1000}];
  state.total={at:now-(mode==="expired valuation"?12_000_001:60000),dayUsd:1,lifetimeUsd:1};
  const previous={...state.total};
  vi.stubGlobal("fetch",vi.fn(async(url:URL)=>({ok:true,json:async()=>url.pathname.endsWith("markets")?{tokens:mode==="failed batch"?[{address:token,decimals:0,priceUsd:.04,priceObservedAt:now}]:[]}:{complete:true,observedAt:now,tokens:[{token,amount:mode==="changed balance"?"110":"100"}]}})));
  if(mode==="failed batch")vi.mocked(geckoSharedFetch).mockRejectedValue(new Error("provider unavailable"));
  else vi.mocked(geckoSharedFetch).mockResolvedValue(new Response(JSON.stringify({data:[]})));
  const runMutation=vi.fn(async(ref:Parameters<typeof getFunctionName>[0])=>getFunctionName(ref).endsWith(":lease")?{id:"agent",walletAddress:token,stateJson:JSON.stringify(state),jobs:[]}:true);
  await invoke(tick,{runMutation},{});
  const args=(runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string;pending:boolean}])[1];
  const result=JSON.parse(args.stateJson);
  expect(args.pending).toBe(mode!=="failed batch");
  if(mode==="temporary omission")expect(result.total).toEqual(previous);
  else expect(result.total).toMatchObject({dayUsd:mode==="failed batch"?2:null,lifetimeUsd:mode==="failed batch"?2:null});
});
it("does not count a large incoming ETH balance as realized or unrealized profit",async()=>{
  enable(); const now=Date.now();
  vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>({cashWei:"100000000000000000000",complete:true,observedAt:now,tokens:[]})})));
  const runMutation=vi.fn(async(ref:Parameters<typeof getFunctionName>[0])=>getFunctionName(ref).endsWith(":lease")?{id:"agent",walletAddress:"0x1111111111111111111111111111111111111111",stateJson:JSON.stringify(initialPnlState()),jobs:[]}:true);
  await invoke(tick,{runMutation},{});
  const args=(runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string}])[1];
  expect(JSON.parse(args.stateJson)).toMatchObject({lifetimeUsd:0,total:{dayUsd:0,lifetimeUsd:0},lots:{}});
});

it('does not scan or price a flat portfolio even if unrelated wallet tokens exist',async()=>{
  enable(); const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  const runMutation=vi.fn(async(ref:Parameters<typeof getFunctionName>[0])=>getFunctionName(ref).endsWith(':lease')?{id:'agent',walletAddress:'0x1111111111111111111111111111111111111111',holdingTokens:['0x2222222222222222222222222222222222222222'],stateJson:JSON.stringify(initialPnlState()),jobs:[]}:true);
  await invoke(tick,{runMutation},{});
  const args=(runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string;pending:boolean}])[1];
  expect(JSON.parse(args.stateJson).total).toMatchObject({dayUsd:0,lifetimeUsd:0});
  expect(args.pending).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  expect(geckoSharedFetch).not.toHaveBeenCalled();
});
function context(jobs:unknown[],stateJson?:string){
  const runMutation=vi.fn(async (ref:Parameters<typeof getFunctionName>[0])=>getFunctionName(ref).endsWith(":lease")?{id:"agent",jobs,stateJson}:true);
  return {runMutation,runQuery:vi.fn(async()=>2000)};
}
it("does not call the accounting endpoint for withdrawals or unbroadcast failures",async()=>{
  enable(); const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
  const ctx=context([{id:"one",cursor:1,state:"confirmed",withdraw:true,hasHashes:true},{id:"two",cursor:2,state:"failed",withdraw:false,hasHashes:false}]);
  await invoke(tick,ctx,{});
  expect(fetch).not.toHaveBeenCalled();
  const saved=ctx.runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string}];
  expect(JSON.parse(saved[1].stateJson)).toMatchObject({cursor:2,lifetimeUsd:0});
});
it("stops at a pending execution instead of skipping its purchase basis",async()=>{
  enable();const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
  const ctx=context([{id:"one",cursor:1,state:"active",withdraw:false,hasHashes:true},{id:"two",cursor:2,state:"confirmed",withdraw:false,hasHashes:true}]);
  await invoke(tick,ctx,{});
  expect(fetch).not.toHaveBeenCalled();
  const args=(ctx.runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string;pending:boolean}])[1];
  expect(JSON.parse(args.stateJson).cursor).toBe(0);expect(args.pending).toBe(true);
});
it("keeps its cursor on RPC failure and never invokes an execution or signer action",async()=>{
  enable();vi.stubGlobal("fetch",vi.fn(async()=>({ok:false})));
  const ctx=context([{id:"one",cursor:1,state:"confirmed",withdraw:false,hasHashes:true}]);
  await invoke(tick,ctx,{});
  const args=(ctx.runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string;pending:boolean}])[1];
  expect(JSON.parse(args.stateJson).cursor).toBe(0);expect(args.pending).toBe(true);
  expect(ctx.runMutation.mock.calls.map(call=>getFunctionName(call[0]))).toEqual(["tradingAgentPnl:lease","tradingAgentPnl:save"]);
});
it("records historical USD basis from an audited buy",async()=>{
  enable();vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>({fill:{token:"0x1111111111111111111111111111111111111111",side:"buy",amount:"100",cashWei:"10000000000000000",at:1000}})})));
  const ctx=context([{id:"one",cursor:1,state:"confirmed",withdraw:false,hasHashes:true}]);
  await invoke(tick,ctx,{});
  const args=(ctx.runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string}])[1];
  const state=JSON.parse(args.stateJson);expect(state.lifetimeUsd).toBe(0);expect(Object.values(state.lots)).toEqual([{amount:"100",costUsd:20}]);
});
it("rejects stale accounting commits so overlapping retries cannot double-count",async()=>{
  const patch=vi.fn();
  expect(await invoke(save,{db:{get:async()=>({pnlStateJson:"newer"}),patch}},{agentId:"agent",expected:"older",stateJson:JSON.stringify(initialPnlState()),pending:false})).toBe(false);
  expect(patch).not.toHaveBeenCalled();
});
it('does not price untracked wallet holdings while an execution is pending accounting',async()=>{
  enable(); const token='0x39dbed3a2bd333467115de45665cc57f813c4571',now=Date.now();
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({complete:true,observedAt:now,tokens:[{token,amount:'100'}]})})));
  vi.mocked(geckoSharedFetch).mockResolvedValue(new Response(JSON.stringify({data:[{attributes:{address:token,decimals:0,price_usd:'0.6'}}]})));
  const runMutation=vi.fn(async(ref:Parameters<typeof getFunctionName>[0])=>getFunctionName(ref).endsWith(':lease')?{id:'agent',walletAddress:token,stateJson:JSON.stringify(initialPnlState()),jobs:[{id:'job',state:'active'}]}:true);
  await invoke(tick,{runMutation},{});
  const args=(runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string;pending:boolean}])[1];
  expect(args.pending).toBe(true);
  expect(JSON.parse(args.stateJson).marks.at(-1).prices[token]).toBeUndefined();
  expect(JSON.parse(args.stateJson).lots).toEqual({});
  expect(geckoSharedFetch).not.toHaveBeenCalled();
});
it('refreshes unrealized values without a new trade or signing request',async()=>{
  enable(); const token='0x1111111111111111111111111111111111111111',now=Date.now();
  const state=initialPnlState(); state.lots[token]={amount:'100',costUsd:20};
  state.open=[{token,amount:'100',costUsd:20,at:now-1000}];
  const fetch=vi.fn(async()=>({ok:true,json:async()=>({complete:true,observedAt:now,tokens:[{token,amount:'100'}]})}));
  vi.stubGlobal('fetch',fetch);
  vi.mocked(geckoSharedFetch).mockResolvedValue(new Response(JSON.stringify({data:[{attributes:{address:token,decimals:0,price_usd:'0.3'}}]}),{headers:{'x-market-observed-at':String(now)}}));
  const runMutation=vi.fn(async(ref:Parameters<typeof getFunctionName>[0])=>getFunctionName(ref).endsWith(':lease')?{id:'agent',walletAddress:token,stateJson:JSON.stringify(state),jobs:[]}:true);
  await invoke(tick,{runMutation},{});
  const args=(runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string}])[1];
  expect(JSON.parse(args.stateJson).unrealized).toMatchObject({dayUsd:10,lifetimeUsd:10});
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(expect.objectContaining({pathname:'/api/wallet-signer/v1/agents/live-balances'}),expect.anything());
});

it('does not request junk balances or prices and never replaces full wallet inventory with a PNL-only snapshot',async()=>{
  enable(); const now=Date.now(),token='0x1111111111111111111111111111111111111111',junk='0x2222222222222222222222222222222222222222';
  const state=initialPnlState();
  state.lots[token]={amount:'100',costUsd:20};
  state.open=[{token,amount:'100',costUsd:20,at:now-1000}];
  const fetch=vi.fn(async()=>({ok:true,json:async()=>({cashWei:'1000',complete:true,observedAt:now,tokens:[{token,amount:'100'},{token:junk,amount:'1000000000000000000000000000'}]})}));
  vi.stubGlobal('fetch',fetch);
  vi.mocked(geckoSharedFetch).mockResolvedValue(new Response(JSON.stringify({data:[{attributes:{address:token,decimals:0,price_usd:'0.3'}}]}),{headers:{'x-market-observed-at':String(now)}}));
  const runMutation=vi.fn(async(ref:Parameters<typeof getFunctionName>[0])=>getFunctionName(ref).endsWith(':lease')?{id:'agent',walletAddress:token,holdingTokens:[token,junk],stateJson:JSON.stringify(state),jobs:[]}:true);
  await invoke(tick,{runMutation},{});
  const args=(runMutation.mock.calls.at(-1) as unknown as [unknown,{stateJson:string;pending:boolean}])[1];
  expect(JSON.parse(args.stateJson).total).toMatchObject({dayUsd:10,lifetimeUsd:10});
  expect(args.pending).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
  const request=vi.mocked(fetch).mock.calls[0] as unknown as [URL,{body:string}];
  expect(JSON.parse(request[1].body).tokens).toEqual([token]);
  expect(vi.mocked(geckoSharedFetch).mock.calls[0][0]).not.toContain(junk);
  expect(runMutation.mock.calls.map(c=>getFunctionName(c[0]))).toEqual(['tradingAgentPnl:lease','tradingAgentPnl:save']);
});
