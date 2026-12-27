import { formatUnits } from "viem";
export function botAmount(raw: string, decimals = 18) {
  const value = Number(formatUnits(BigInt(raw), decimals));
  return new Intl.NumberFormat("en", { maximumSignificantDigits: 5 }).format(value);
}
export function botDollars(usd?:number) { return usd!==undefined&&Number.isFinite(usd)&&usd>=0?` (${new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(usd)})`:''; }
/** Display filter only: retain raw balances in inventory/accounting and authorization. */
export function identifiableBotAsset(asset: { symbol?: string; decimals?: number; amount?: string }) {
  const symbol = asset.symbol?.trim();
  return Boolean(symbol && /[\p{L}\p{N}]/u.test(symbol)
    && !/^(?:unknown(?: token)?|token|erc[- ]?20|n\/?a|0x[0-9a-f.\u2026]+)$/iu.test(symbol)
    && Number.isInteger(asset.decimals) && asset.decimals! >= 0 && asset.decimals! <= 255
    && (asset.amount === undefined || /^\d+$/.test(asset.amount)));
}
export function botAsset(asset: { token: string; amount: string; symbol?: string; decimals?: number; usdValue?:number }) {
  if (!identifiableBotAsset(asset)) return null;
  return `${botAmount(asset.amount, asset.decimals)} ${asset.symbol!.trim()}`+botDollars(asset.usdValue);
}
export function botBuyLabel(log: { side?: string; outcome: string; buyUsd?: number; tradeUsd?: number; amountIn?: string; amountOut?: string; tokenSymbol?: string; tokenDecimals?: number; token?: string }) {
  if (!log.side || !["buy","sell"].includes(log.side) || log.outcome !== "live_filled") return null;
  const symbol = log.tokenSymbol ?? `${log.token?.slice(0, 6)}...${log.token?.slice(-4)}`;
  const rawAmount=log.side==="buy"?log.amountOut:log.amountIn;
  const quantity=rawAmount && log.tokenDecimals!==undefined?`${botAmount(rawAmount,log.tokenDecimals)} `:"";
  const usd=log.tradeUsd??(log.side==="buy"?log.buyUsd:undefined);
  const dollars=usd!==undefined && Number.isFinite(usd) && usd>=0?` (${new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(usd)})`:"";
  return `${log.side==="buy"?"Bought":"Sold"} ${quantity}${symbol}${dollars}`;
}
