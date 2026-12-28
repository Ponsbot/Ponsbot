import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { applyPnlFill, initialPnlState, loadPnlState, markUnrealized, pnlDisplay, pnlValuationTokens, tracedNativeDelta } from "../lib/trading-agents/pnl";
import { BotPnl } from "../components/BotPnl";
import { BOT_PNL_REFERENCE_MAX_AGE_MS } from "../lib/trading-agents/cadence";
vi.stubGlobal("React",React);
const token="0x1111111111111111111111111111111111111111", now=200000000;
it("keeps a recent verified PNL visible during refresh but not indefinitely",()=>{
  const pnl={dayUsd:1,lifetimeUsd:2,at:Date.now()-60000,pending:true};
  expect(renderToStaticMarkup(<BotPnl pnl={pnl}/>)).toContain("+$2.00");
  expect(renderToStaticMarkup(<BotPnl pnl={pnl}/>)).toContain("last verified valuation");
  expect(renderToStaticMarkup(<BotPnl pnl={{...pnl,at:Date.now()-BOT_PNL_REFERENCE_MAX_AGE_MS-1}}/>)).not.toContain("+$2.00");
});
describe("realized bot trading P&L",()=>{
  it("never values incoming tokens as profit, including gifts of an already purchased token",()=>{
    for(const sameToken of [true,false]) {
      const state=initialPnlState();
      applyPnlFill(state,{token,side:"buy",amount:"100",cashUsd:100,at:now-1000});
      const gift=sameToken?token:"0x2222222222222222222222222222222222222222";
      markUnrealized(state,{[token]:1,[gift]:1},now,{[token]:"100",[gift]:sameToken?"150":"50"});
      expect(state.lifetimeUsd).toBe(0);
      expect(state.total).toMatchObject({dayUsd:sameToken?null:0,lifetimeUsd:sameToken?null:0});
      expect(state.lots[token]).toEqual({amount:"100",costUsd:100});
    }
  });
  it("replays older accounting once to recover display values without adding old totals twice",()=>{
    expect(loadPnlState(JSON.stringify({cursor:100,lifetimeUsd:999}))).toEqual(initialPnlState());
    const state={...initialPnlState(),cursor:100,lifetimeUsd:12};
    expect(loadPnlState(JSON.stringify(state))).toEqual(state);
  });
  it("does not count buys or unsold appreciation as realized profit",()=>{
    const state=initialPnlState(); applyPnlFill(state,{token,side:"buy",amount:"100",cashUsd:50,at:now-1000});
    markUnrealized(state,{[token]:.75},now);
    expect(pnlDisplay(JSON.stringify(state),now,now)).toMatchObject({dayUsd:25,lifetimeUsd:25});
  });
  it("allocates average purchase cost across partial sales without counting proceeds as profit",()=>{
    const state=initialPnlState();
    applyPnlFill(state,{token,side:"buy",amount:"100",cashUsd:100,at:now-10000});
    applyPnlFill(state,{token:token.toUpperCase(),side:"buy",amount:"100",cashUsd:200,at:now-9000});
    applyPnlFill(state,{token,side:"sell",amount:"50",cashUsd:100,at:now-5000});
    expect(state.lifetimeUsd).toBe(25); expect(state.lots[token]).toEqual({amount:"150",costUsd:225});
    applyPnlFill(state,{token,side:"sell",amount:"150",cashUsd:150,at:now-1000});
    expect(state.lifetimeUsd).toBe(-50); expect(state.lots[token]).toEqual({amount:"0",costUsd:0});
  });
  it("uses a rolling 24 hours, including purchase basis from older trades",()=>{
    const state=initialPnlState();
    applyPnlFill(state,{token,side:"buy",amount:"200",cashUsd:100,at:now-90000000});
    applyPnlFill(state,{token,side:"sell",amount:"100",cashUsd:75,at:now-86400001});
    applyPnlFill(state,{token,side:"sell",amount:"100",cashUsd:80,at:now-1000});
    markUnrealized(state,{},now);
    expect(pnlDisplay(JSON.stringify(state),now,now)).toMatchObject({dayUsd:null,lifetimeUsd:55});
  });
  it("does not treat gifts or unknown purchase costs as free tokens",()=>{
    const state=initialPnlState();
    applyPnlFill(state,{token,side:"sell",amount:"100",cashUsd:500,at:now-86400001});
    markUnrealized(state,{[token]:1},now,{[token]:'10'});
    expect(pnlDisplay(JSON.stringify(state),now,now)).toMatchObject({dayUsd:0,lifetimeUsd:null});
    applyPnlFill(state,{token,side:"buy",amount:"100",cashUsd:null,at:now-2000});
    applyPnlFill(state,{token,side:"sell",amount:"100",cashUsd:500,at:now-1000});
    markUnrealized(state,{},now);
    expect(pnlDisplay(JSON.stringify(state),now,now)).toMatchObject({dayUsd:null,lifetimeUsd:null});
  });
  it("does not poison later fully known lots after an unknown lot is exhausted",()=>{
    const state=initialPnlState();
    applyPnlFill(state,{token,side:"sell",amount:"10",cashUsd:5,at:now-90000000});
    applyPnlFill(state,{token,side:"buy",amount:"10",cashUsd:5,at:now-2000});
    applyPnlFill(state,{token,side:"sell",amount:"10",cashUsd:8,at:now-1000});
    markUnrealized(state,{},now);
    expect(pnlDisplay(JSON.stringify(state),now,now)).toMatchObject({dayUsd:3,lifetimeUsd:null});
  });
  it('marks old and new purchases separately for rolling 24h and removes sold exposure',()=>{
    const state=initialPnlState();
    applyPnlFill(state,{token,side:'buy',amount:'100',cashUsd:100,at:now-90000000});
    markUnrealized(state,{[token]:2},now-86400000);
    applyPnlFill(state,{token,side:'buy',amount:'100',cashUsd:300,at:now-10000});
    markUnrealized(state,{[token]:4},now);
    expect(state.unrealized).toMatchObject({dayUsd:300,lifetimeUsd:400});
    applyPnlFill(state,{token,side:'sell',amount:'100',cashUsd:450,at:now});
    markUnrealized(state,{[token]:4},now);
    expect(state.unrealized).toMatchObject({dayUsd:150,lifetimeUsd:200});
    expect(pnlDisplay(JSON.stringify(state),now,now)).toMatchObject({dayUsd:350,lifetimeUsd:450});
  });
  it('does not invent missing daily references or prices',()=>{
    const state=initialPnlState();
    applyPnlFill(state,{token,side:'buy',amount:'100',cashUsd:100,at:now-90000000});
    markUnrealized(state,{[token]:2},now);
    expect(state.unrealized).toMatchObject({dayUsd:null,lifetimeUsd:100});
    markUnrealized(state,{},now);
    expect(state.unrealized).toMatchObject({dayUsd:null,lifetimeUsd:null});
  });
  it("counts actual ETH transfers and refunds, not delegatecall value or reverted subcalls",()=>{
    expect(tracedNativeDelta({type:"CALL",from:token,to:"router",value:"100",calls:[
      {type:"DELEGATECALL",from:token,to:"router",value:"100"},
      {type:"CALL",to:token,value:"20"},
      {type:"CALL",error:"reverted",calls:[{type:"CALL",to:token,value:"900"}]},
    ]},token)).toBe(-80n);
  });
  it('retains gains after a full sale and does not count sale proceeds twice',()=>{
    const state=initialPnlState();
    applyPnlFill(state,{token,side:'buy',amount:'100',cashUsd:100,at:now-5000});
    applyPnlFill(state,{token,side:'sell',amount:'100',cashUsd:140,at:now-1000});
    markUnrealized(state,{},now,{});
    expect(pnlDisplay(JSON.stringify(state),now,now)).toMatchObject({dayUsd:40,lifetimeUsd:40});
    markUnrealized(state,{},now+1000,{});
    expect(state.total).toMatchObject({dayUsd:40,lifetimeUsd:40});
  });
  it("shows both periods with clear signs and never substitutes zero for missing data",()=>{
    const html=renderToStaticMarkup(<BotPnl pnl={{dayUsd:12.345,lifetimeUsd:-5,at:now,pending:false}}/>);
    expect(html).toContain("24h P&amp;L"); expect(html).toContain("Lifetime P&amp;L");
    expect(html).toContain("+$12.35"); expect(html).toContain("-$5.00");
    expect(html).not.toContain("Unrealized gains/losses");
    expect(renderToStaticMarkup(<BotPnl/>)).toContain("Calculating");
    expect(renderToStaticMarkup(<BotPnl pnl={{dayUsd:null,lifetimeUsd:null,at:now,pending:false}}/>)).toContain("Unavailable");
  });
});

describe("untraded tokens do not contaminate trading P&L", () => {
  const junk = "0x2222222222222222222222222222222222222222";
  it.each<Record<string, number>>([{}, { [junk]: 1000000 }])("ignores unrelated wallet tokens whether priced or unidentified: %j", extraPrices => {
    const state = initialPnlState();
    applyPnlFill(state, { token, side: "buy", amount: "100", cashUsd: 50, at: now - 1000 });
    const balances = { [token]: "100", [junk]: "999999999999999999999999999999" };
    markUnrealized(state, { [token]: 0.75, ...extraPrices }, now, balances);
    expect(state.total).toMatchObject({ dayUsd: 25, lifetimeUsd: 25 });
    expect(pnlValuationTokens(state)).toEqual([token]);
    expect(balances[junk]).toBe("999999999999999999999999999999");
    expect(state.lots[junk]).toBeUndefined();
  });
  it("keeps realized profits despite unrelated tokens and closed-position residues", () => {
    const state = initialPnlState();
    applyPnlFill(state, { token, side: "buy", amount: "100", cashUsd: 100, at: now - 5000 });
    applyPnlFill(state, { token, side: "sell", amount: "100", cashUsd: 140, at: now - 1000 });
    markUnrealized(state, {}, now, { [junk]: "1000000", [token]: "1" });
    expect(state.total).toMatchObject({ dayUsd: 40, lifetimeUsd: 40 });
    expect(pnlValuationTokens(state)).toEqual([]);
  });
  it("does not discard the cost or losses of a genuine purchased position now worth less than a cent", () => {
    const state = initialPnlState();
    applyPnlFill(state, { token, side: "buy", amount: "100", cashUsd: 100, at: now - 1000 });
    markUnrealized(state, { [token]: 0.00001 }, now, { [token]: "100", [junk]: "1000000" });
    expect(state.total?.lifetimeUsd).toBeCloseTo(-99.999);
    expect(pnlValuationTokens(state)).toEqual([token]);
  });
  it("does not hide a real purchased position merely because its price is missing", () => {
    const state = initialPnlState();
    applyPnlFill(state, { token, side: "buy", amount: "100", cashUsd: 50, at: now - 1000 });
    markUnrealized(state, {}, now, { [token]: "100", [junk]: "1000000" });
    expect(state.total).toMatchObject({ dayUsd: null, lifetimeUsd: null });
  });
});
