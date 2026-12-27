import { identifiableBotAsset } from "./display";

export const BOT_MIN_TRADING_POSITION_USD = 0.01;
type Holding = { token: string; amount: string };
type Market = { address: string; symbol: string; decimals?: number; priceUsd?: number };

/** Trading view only. Never delete raw balances, cost basis or owner access.
 * Callers must supply their independently authorized token universe.
 * Missing prices are unknown, not a claim that the underlying tokens are worthless.
 */
export function botTradingInventory<T extends Market>(holdings: readonly Holding[], markets: readonly T[]) {
  const eligible = new Map<string, T>();
  for (const market of markets) {
    if (!identifiableBotAsset(market) || market.priceUsd === undefined || !Number.isFinite(market.priceUsd) || market.priceUsd <= 0) continue;
    const address = market.address.toLowerCase();
    if (!eligible.has(address)) eligible.set(address, market);
  }
  const meaningful = new Map<string, Holding>();
  const dust = new Set<string>();
  for (const holding of holdings) {
    const token = holding.token.toLowerCase(), market = eligible.get(token);
    if (!market || !/^\d{1,78}$/.test(holding.amount) || BigInt(holding.amount) === 0n) continue;
    const usd = Number(holding.amount) / 10 ** market.decimals! * market.priceUsd!;
    if (!Number.isFinite(usd) || usd < BOT_MIN_TRADING_POSITION_USD) { dust.add(token); continue; }
    if (!meaningful.has(token)) meaningful.set(token, { token, amount: holding.amount });
  }
  return { markets: [...eligible.values()].filter(m => !dust.has(m.address.toLowerCase()) || meaningful.has(m.address.toLowerCase())), holdings: [...meaningful.values()], positionCount: meaningful.size };
}
