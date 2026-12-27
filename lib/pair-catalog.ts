import catalog from "./pons-pair-catalog.json";

export const PONS_PAIR_CATALOG: ReadonlyArray<readonly [string, string, string, number?]> = catalog.map(
  (entry) => [entry.address, entry.symbol, entry.name, entry.decimals] as const,
);

export const PUBLISHED_PAIR_SYMBOLS = [
  // Indexing an asset is not evidence that the launch fee stack can convert it.
  // Publish only reviewed, implemented routes; pending USDG bridges stay staged.
  ...catalog
    .filter(entry => "route" in entry)
    .map(entry => entry.symbol)
    .filter((symbol) => !["cbBTC", "USDG"].includes(symbol)),
  "cbBTC",
  "USDG",
  "ETH",
] as const;

export const PUBLISHED_PAIR_LIST = PUBLISHED_PAIR_SYMBOLS.join(", ");
