import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { botAsset, identifiableBotAsset } from "../lib/trading-agents/display";
import { formatBotStatus } from "../lib/trading-agents/status";
import { BOT_YARD_POSITION_SYNC_MS, BOT_YARD_WORKER_TICK_MS, BOT_YARD_VIEW_REFRESH_MS, BOT_PNL_TICK_MS, BOT_PNL_REFRESH_MS, BOT_PNL_RETRY_MS, BOT_PNL_REFERENCE_MAX_AGE_MS } from "../lib/trading-agents/cadence";
import { applyPnlFill, initialPnlState, markUnrealized } from "../lib/trading-agents/pnl";

it("doubles routine background and browser rates without changing recovery or valuation retention", () => {
  expect(BOT_YARD_POSITION_SYNC_MS).toBe(30_000);
  expect(BOT_YARD_WORKER_TICK_MS).toBe(180_000);
  expect(BOT_YARD_VIEW_REFRESH_MS).toBe(90_000);
  expect(BOT_PNL_TICK_MS).toBe(600_000);
  expect(BOT_PNL_REFRESH_MS).toBe(3_000_000);
  expect(BOT_PNL_RETRY_MS).toBe(600_000);
  expect(BOT_PNL_REFERENCE_MAX_AGE_MS).toBe(12_000_000);
  const crons = readFileSync("convex/crons.ts", "utf8");
  expect(crons).toContain('"recover owner bot transactions", { minutes: 1 }');
  expect(readFileSync("components/MyBots.tsx", "utf8")).toContain("}, 10000)");
});

const unknown = { token: `0x${"1".repeat(40)}`, amount: "2699728734643716958576283" };
it.each([
  {}, { decimals: 18 }, { symbol: "TEST" }, { symbol: "Unknown", decimals: 18 },
  { symbol: "Token", decimals: 18 }, { symbol: "0x1234...abcd", decimals: 18 },
  { symbol: "TEST", decimals: -1 }, { symbol: "TEST", decimals: 256 },
  { symbol: "TEST", decimals: NaN }, { symbol: "TEST", decimals: 1.5 },
])("hides unidentified holdings instead of exposing raw base units: %j", metadata => {
  const asset = { ...unknown, ...metadata };
  expect(identifiableBotAsset(asset)).toBe(false);
  expect(botAsset(asset)).toBeNull();
});
it("keeps identified assets, including Unicode tickers, and never mutates balances", () => {
  const known = { ...unknown, symbol: "猫", decimals: 18, usdValue: 13.79 };
  const holdings = [unknown, known];
  expect(holdings.filter(identifiableBotAsset)).toEqual([known]);
  expect(botAsset(known)).toBe("2,699,700 猫 ($13.79)");
  const text = formatBotStatus({ name: "Test", cashWei: "1", updatedAt: 1, holdings });
  expect(text).toContain("猫");
  expect(text).not.toContain("base units");
  expect(text).not.toContain("0x1111");
  expect(holdings).toHaveLength(2);
  expect(unknown.amount).toBe("2699728734643716958576283");
});
it("retains a rolling daily reference at the slower PNL cadence", () => {
  const at = 200_000_000, token = unknown.token, state = initialPnlState();
  applyPnlFill(state, { token, amount: "100", cashUsd: 100, side: "buy", at: at - 100_000_000 });
  state.marks = [{ at: at - 86_400_000 - BOT_PNL_REFRESH_MS, prices: { [token]: 1 } }];
  markUnrealized(state, { [token]: 2 }, at);
  expect(state.total?.dayUsd).toBe(100);
});
