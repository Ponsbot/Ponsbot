import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const mocks=vi.hoisted(()=>({rpc:{} as unknown,gecko:vi.fn()}));
vi.mock('viem',async original=>({...await original<typeof import('viem')>(),createPublicClient:()=>mocks.rpc}));
vi.mock('../lib/gecko-shared',()=>({geckoSharedFetch:mocks.gecko}));
vi.mock('../lib/gecko-token-market',()=>({geckoTokenMarkets:vi.fn(async()=>new Map())}));
vi.mock('../lib/token-market-cap',()=>({quoteDetails:vi.fn(async()=>({decimals:18,usd:2000}))}));
import type {ConvexHttpClient} from 'convex/browser';
import {refreshWebsiteMarkets} from '../lib/website-market';
import {ponsV4PoolId} from '../lib/lifetime-volume';
import {PONS_V3_FACTORY} from '../lib/pons-v3';
const addr=(n:number)=>`0x${n.toString(16).padStart(40,'0')}` as `0x${string}`;
const token=addr(1),legacyToken=addr(2),pair=addr(0),legacy=addr(9),oldHook=addr(3),newHook=addr(4);
const config={factory:legacy,stateView:addr(8)};
const target={tokenAddress:token,curveAddress:addr(0),pairToken:pair,graduated:true};
const correct=ponsV4PoolId(token,pair,0,200,newHook);
const legacyPool=ponsV4PoolId(legacyToken,pair,0,200,oldHook);
function fixture() {
  const cache=new Map<string,{json:string}>();
  const read=vi.fn(async({address,functionName,args}: {address:string;functionName:string;args?:unknown[]})=>{
    if(functionName==='getLaunchedToken')return address.toLowerCase()===PONS_V3_FACTORY.toLowerCase()
      ?{exists:true,phase:2,curve:addr(0),pairToken:pair,poolFee:0,tickSpacing:200}:{exists:false};
    if(functionName==='hookOf')return newHook;
    if(functionName==='memeHook')return oldHook;
    if(functionName==='decimals')return 18;
    if(functionName==='totalSupply')return 1000n*10n**18n;
    if(functionName==='getSlot0')return [args?.[0]===correct||args?.[0]===legacyPool?2n**96n:0n,0,0,0];
    throw Error(functionName);
  });
  mocks.rpc={getChainId:vi.fn(async()=>4663),getBlock:vi.fn(async()=>({timestamp:BigInt(Math.floor(Date.now()/1000))})),readContract:read};
  const client={query:vi.fn(async(_ref:unknown,args:{key:string})=>cache.get(args.key)??null),
    mutation:vi.fn(async(_ref:unknown,args:{key?:string;json?:string})=>{
      if(args.key&&args.json)cache.set(args.key,{json:args.json});return undefined;
    })} as unknown as ConvexHttpClient;
  return {client,read,cache};
}
beforeEach(()=>{mocks.gecko.mockReset().mockImplementation(async()=>new Response(JSON.stringify({data:[]})));});
afterEach(()=>vi.restoreAllMocks());
describe('V3 market identity across refreshes',()=>{
  it('keeps the correct price after fee and spacing have been cached',async()=>{
    const {client,read}=fixture();
    const first=await refreshWebsiteMarkets(client,'test',[target],config);
    expect(first[0].marketCapUsd).toBe(2000000);
    read.mockClear();
    const next=await refreshWebsiteMarkets(client,'test',[{...target,poolFee:0,tickSpacing:200}],config);
    expect(next[0].marketCapUsd).toBe(2000000);
    expect(read.mock.calls.filter(([a])=>a.functionName==='getSlot0').every(([a])=>a.args?.[0]===correct)).toBe(true);
    expect(read.mock.calls.some(([a])=>a.functionName==='memeHook')).toBe(false);
  });
  it('starts directly with the V3 factory when launch identity is provided',async()=>{
    const {client,read}=fixture();
    await refreshWebsiteMarkets(client,'test',[{...target,factoryAddress:PONS_V3_FACTORY,protocolVersion:3,poolFee:0,tickSpacing:200}],config);
    expect(read.mock.calls.filter(([a])=>a.functionName==='getLaunchedToken').every(([a])=>a.address===PONS_V3_FACTORY)).toBe(true);
    expect(read.mock.calls.some(([a])=>a.functionName==='hookOf')).toBe(true);
  });
  it('does not reuse a pre-upgrade phase cache without hook identity',async()=>{
    const {client,cache,read}=fixture();
    cache.set(`metadata:${legacy}:${config.stateView}:phase:${token}`,{json:JSON.stringify({graduated:true,poolFee:0,tickSpacing:200,curveAddress:addr(0),pairToken:pair})});
    const result=await refreshWebsiteMarkets(client,'test',[{...target,poolFee:0,tickSpacing:200}],config);
    expect(result[0].marketCapUsd).toBe(2000000);
    expect(read.mock.calls.some(([a])=>a.functionName==='hookOf')).toBe(true);
  });
  it('keeps legacy and instant pool identities separate in a mixed batch',async()=>{
    const {client,read}=fixture();
    const result=await refreshWebsiteMarkets(client,'test',[{...target,poolFee:0,tickSpacing:200},
      {tokenAddress:legacyToken,curveAddress:addr(20),pairToken:pair,graduated:true,poolFee:0,tickSpacing:200}],config);
    expect(result.every(r=>r.marketCapUsd===2000000)).toBe(true);
    expect(read.mock.calls.filter(([a])=>a.functionName==='getSlot0').map(([a])=>a.args?.[0]).sort()).toEqual([correct,legacyPool].sort());
  });
});
