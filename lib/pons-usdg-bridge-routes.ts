import { type Address, zeroAddress } from "viem";

export const PONS_BRIDGE_USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168" as Address;
export const PONS_BRIDGE_WETH = "0x0bd7d308f8e1639fab988df18a8011f41eacad73" as Address;
export const PONS_BRIDGE_USDG_WETH_FEE = 100;
export type PonsUsdgBridgeRoute = { symbol: string; asset: Address; kind: "v3" | "v4"; fee: number; tickSpacing: number; hook: Address };

// Reviewed December 26 against both canonical pool identity and live two-hop
// quotes. Candidates only: NOT a declaration of installed production routes.
export const PONS_USDG_BRIDGE_ROUTES: readonly PonsUsdgBridgeRoute[] = [
  ["DKNG", "0x0ef754390Ff70Ee1F2326B3be86f3E51BD0e425c", "v4", 500, 5],
  ["MNST", "0x22D8e3B004288DA6Da60195A17031eba47d537E7", "v3", 3000, 0],
  ["DASH", "0x9cEEd531991D5C04c69A2497056c4b3e984Bca4d", "v3", 3000, 0],
  ["KO", "0xd938E7a9DFC827151815F0caA2Da82dca01De137", "v3", 3000, 0],
  ["HAS", "0x4CB1967BF60DEeb4BE4D3274dC319958EFF2f0AA", "v4", 500, 5],
  ["DPZ", "0x999129F011665F03516186BbF1a61476BC531323", "v3", 3000, 0],
  ["CMG", "0x677406e6d47a78Dd9416Cad79D93f8551282e5f6", "v3", 3000, 0],
  ["SBUX", "0x176CdE2a6ae48dC6aF7C3b6FFf52b3f15CDda6d2", "v3", 3000, 0],
  ["SONY", "0x8B8dAa9d27741528F567221eD724aBB963D9aB26", "v4", 500, 5],
  ["SPOT", "0x94e1c8e6009F4E4717388c02Bed4C08f1Fce7407", "v4", 500, 5],
  ["PEP", "0x9B9C7ef9F0831DD4Af6dE6C525A04A792d577cC4", "v3", 3000, 0],
  ["wsNET", "0x63c12667638f2ae6fc6ae09b43d98ec84a8586ea", "v3", 10000, 0],
].map(([symbol, asset, kind, fee, spacing]) => ({ symbol: String(symbol), asset: asset as Address,
  kind: kind as "v3" | "v4", fee: Number(fee), tickSpacing: Number(spacing), hook: zeroAddress }));

export function ponsUsdgBridgeRoute(asset: string) {
  return PONS_USDG_BRIDGE_ROUTES.find(route => route.asset.toLowerCase() === asset.toLowerCase());
}

export type BridgeQuotePorts = {
  v3: (input: Address, output: Address, fee: number, amount: bigint) => Promise<bigint>;
  v4: (input: Address, output: Address, route: PonsUsdgBridgeRoute, amount: bigint) => Promise<bigint>;
};
/** A route hint is never a quote. Always obtain current amounts for both hops. */
export async function quotePonsUsdgBridge(route: PonsUsdgBridgeRoute, amount: bigint, direction: "to-native" | "from-weth", ports: BridgeQuotePorts) {
  if (amount <= 0n || amount >= 2n ** 128n) throw new Error("PONS_BRIDGE_AMOUNT_INVALID");
  const first = direction === "to-native"
    ? route.kind === "v3" ? await ports.v3(route.asset, PONS_BRIDGE_USDG, route.fee, amount)
      : await ports.v4(route.asset, PONS_BRIDGE_USDG, route, amount)
    : await ports.v3(PONS_BRIDGE_WETH, PONS_BRIDGE_USDG, PONS_BRIDGE_USDG_WETH_FEE, amount);
  if (first <= 0n || first >= 2n ** 128n) throw new Error("PONS_BRIDGE_FIRST_HOP_NO_QUOTE");
  const output = direction === "to-native"
    ? await ports.v3(PONS_BRIDGE_USDG, PONS_BRIDGE_WETH, PONS_BRIDGE_USDG_WETH_FEE, first)
    : route.kind === "v3" ? await ports.v3(PONS_BRIDGE_USDG, route.asset, route.fee, first)
      : await ports.v4(PONS_BRIDGE_USDG, route.asset, route, first);
  if (output <= 0n) throw new Error("PONS_BRIDGE_SECOND_HOP_NO_QUOTE");
  return { intermediateAmount: first, amountOut: output };
}
