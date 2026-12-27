import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, parseAbi, parseTransaction, zeroAddress, type Address } from "viem";
import { PONS_V3_FACTORY } from "../lib/pons-v3";
const m = vi.hoisted(() => ({ binding: vi.fn(), get: vi.fn(), create: vi.fn(), sign: vi.fn(), typed: vi.fn(),
  rpc: { getChainId: vi.fn(), call: vi.fn(), estimateGas: vi.fn(), getBlock: vi.fn(), estimateMaxPriorityFeePerGas: vi.fn(),
    getTransactionCount: vi.fn(), getBalance: vi.fn(), readContract: vi.fn(), simulateContract: vi.fn(), sendRawTransaction: vi.fn() } }));
vi.mock("../lib/wallet-signer/owner-binding", () => ({ ponsApiOwnerBinding: m.binding }));
vi.mock("@coinbase/cdp-sdk", () => ({ CdpClient: class { evm = { getAccount: m.get, getOrCreateAccount: m.create, signTransaction: m.sign }; } }));
vi.mock("viem", async original => ({ ...await original<typeof import("viem")>(), createPublicClient: () => m.rpc }));
vi.mock("../lib/wallet-signer/pricing", () => ({ ethUsdPrice: async () => 2000, checkedUsdToEthWei: async () => 10n ** 15n }));
vi.mock("../lib/wallet-native-gas", () => ({ requireWalletNativeGas: vi.fn(), requireNativeGasBalance: async (read: () => Promise<bigint>) => read() }));
vi.mock("../lib/shared-wallet-execution-cache", () => ({ walletExecutionCacheKey: (...keys: string[]) => keys.join(":"),
  sharedWalletExecutionCache: async () => undefined, rememberWalletExecutionCache: async () => undefined }));
vi.mock("../lib/gecko-token-market", () => ({ GECKO_TOKEN_BATCH_SIZE: 30, geckoTokenMarkets: async () => new Map() }));
vi.mock("../lib/token-market-cap", () => ({ tokenUnitPriceUsd: async () => 2 }));
import { prepareExecutionEnvelope, prepareSigned, prepareUnsigned, provisionWallet, signPreparedEnvelope, walletBalance } from "../lib/wallet-signer/service";
const a = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const owner = a(101), other = a(102), token = a(3), recipient = a(4), router = a(5), permit2 = a(6), oldFactory = a(7);
const request = { chainId: 4663 as const, ownerReference: "x:123", walletRef: owner, expectedFrom: owner,
  requireSimulation: true as const, idempotencyKey: "offline-new-reserve-routing" };
const transfer = { token, amount: "666", unit: "token" as const, quoterAddress: a(8), wethAddress: a(9), fee: 10000 as const };
const trade = { token, amount: "0.001", unit: "eth" as const, slippageBps: 300, routerAddress: router, quoterAddress: a(8),
  wethAddress: a(9), ponsFactoryAddress: oldFactory, v4QuoterAddress: a(10), universalRouterAddress: router, permit2Address: permit2, fee: 10000 as const };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Live network forbidden in routing tests"); }));
  for (const key of ["CDP_API_KEY_ID", "CDP_API_KEY_SECRET", "CDP_WALLET_SECRET", "WALLET_SIGNER_IDEMPOTENCY_SECRET"]) vi.stubEnv(key, "synthetic-routing-test-only");
  vi.stubEnv("ROBINHOOD_RPC_URL", "https://rpc.invalid");
  vi.stubEnv("PONS_V4_QUOTER_ADDRESS", a(10));
  vi.stubEnv("PONS_V4_UNIVERSAL_ROUTER_ADDRESS", router);
  vi.stubEnv("PONS_PERMIT2_ADDRESS", permit2);
  m.binding.mockImplementation(async (ref: string) => ({ address: ref === "x:456" ? other : owner,
    accountName: ref === "x:456" ? "pons-api-0123456789abcdef-2" : "ponsbot-api-0123456789abcdef-1" }));
  m.get.mockImplementation(async ({ name }: { name: string }) => {
    const address = name.endsWith("-2") ? other : owner;
    return { address, signTypedData: async (data: unknown) => { m.typed(address, data); return `0x${"11".repeat(65)}`; } };
  });
  m.sign.mockResolvedValue({ signature: "0x1234" });
  m.rpc.getChainId.mockResolvedValue(4663); m.rpc.call.mockResolvedValue({ data: "0x" }); m.rpc.estimateGas.mockResolvedValue(21000n);
  m.rpc.getBlock.mockResolvedValue({ baseFeePerGas: 900000000n }); m.rpc.estimateMaxPriorityFeePerGas.mockResolvedValue(100000000n);
  m.rpc.getTransactionCount.mockResolvedValue(5); m.rpc.getBalance.mockResolvedValue(10n ** 18n);
  m.rpc.readContract.mockImplementation(async ({ address, functionName }: { address: string; functionName: string }) => {
    if (functionName === "getLaunchedToken") return address.toLowerCase() === PONS_V3_FACTORY.toLowerCase()
      ? { exists: true, token, creatorFeeRecipient: owner, curve: zeroAddress, pairToken: zeroAddress, phase: 2,
        graduationThreshold: 0n, sweptQuote: 0n, sweptTokens: 0n, sweptAt: 0n, poolFee: 10000, tickSpacing: 200 }
      : { exists: false };
    if (functionName === "hookOf") return a(11);
    if (functionName === "feeEscrow") return a(12);
    if (functionName === "balanceOf") return 1000n * 10n ** 18n;
    if (functionName === "allowance") return address.toLowerCase() === permit2 ? [0n, 0, 0] : 2n ** 200n;
    if (functionName === "decimals") return 18;
    if (functionName === "symbol") return "TEST";
    if (functionName === "name") return "Routing Test";
    throw new Error(`Unexpected read ${functionName}`);
  });
  m.rpc.simulateContract.mockResolvedValue({ result: [10n ** 18n, 100000n] });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("new reserve wallet routes beyond sponsored launches", () => {
  it.each(["eth", "usd", "percent"] as const)("prepares an ETH transfer denominated in %s from the assigned reserve", async unit => {
    const result = await prepareExecutionEnvelope({ ...request, operation: { type: "eth_transfer", recipient, amount: unit === "percent" ? "25" : "0.001", unit } });
    expect(parseTransaction(result.unsignedTransaction)).toMatchObject({ to: recipient, chainId: 4663 });
    expect(m.get).toHaveBeenCalledWith({ name: "ponsbot-api-0123456789abcdef-1" });
    expect(m.create).not.toHaveBeenCalled(); expect(m.sign).not.toHaveBeenCalled(); expect(m.rpc.sendRawTransaction).not.toHaveBeenCalled();
  });
  it.each([false, true])("keeps token amounts and the correct reserve for transfer/burn (burn=%s)", async burn => {
    const result = await prepareExecutionEnvelope({ ...request, operation: burn
      ? { ...transfer, type: "erc20_burn_to_dead", deadAddress: "0x000000000000000000000000000000000000dEaD" }
      : { ...transfer, type: "erc20_transfer", recipient } });
    const tx = parseTransaction(result.unsignedTransaction);
    const decoded = decodeFunctionData({ abi: parseAbi(["function transfer(address to,uint256 amount) returns(bool)"]), data: tx.data! });
    expect(decoded.args[0].toLowerCase()).toBe((burn ? "0x000000000000000000000000000000000000dead" : recipient).toLowerCase());
    expect(decoded.args[1]).toBe(666n * 10n ** 18n); expect(tx.to).toBe(token);
    expect(m.create).not.toHaveBeenCalled(); expect(m.sign).not.toHaveBeenCalled();
  });
  it("buys a new-factory token through its actual V4 hook using the assigned reserve", async () => {
    const result = await prepareExecutionEnvelope({ ...request, operation: { ...trade, type: "uniswap_v3_buy" } });
    expect(parseTransaction(result.unsignedTransaction)).toMatchObject({ to: router, value: 10n ** 15n });
    expect(m.rpc.simulateContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: "quoteExactInputSingle",
      args: [expect.objectContaining({ poolKey: expect.objectContaining({ hooks: a(11) }) })] }));
    expect(m.create).not.toHaveBeenCalled(); expect(m.sign).not.toHaveBeenCalled();
  });
  it("signs a sell's Permit2 authorization with the reserve, not the old deterministic account", async () => {
    const result = await prepareExecutionEnvelope({ ...request, operation: { ...trade, type: "uniswap_v3_sell", amount: "25", unit: "percent" } });
    expect(parseTransaction(result.unsignedTransaction).to).toBe(router);
    expect(m.typed).toHaveBeenCalledWith(owner, expect.objectContaining({ domain: expect.objectContaining({ chainId: 4663, verifyingContract: permit2 }) }));
    expect(m.create).not.toHaveBeenCalled(); expect(m.sign).not.toHaveBeenCalled();
  });
  it("routes an ERC20 approval from the reserve before a sell when allowance is missing", async () => {
    const read = m.rpc.readContract.getMockImplementation()!;
    m.rpc.readContract.mockImplementation(args => args.functionName === "allowance" ? 0n : read(args));
    const result = await prepareExecutionEnvelope({ ...request, operation: { ...trade, type: "uniswap_v3_sell", amount: "25", unit: "percent" } });
    expect(result.approval).toBe(true); expect(parseTransaction(result.unsignedTransaction).to).toBe(token);
    expect(m.create).not.toHaveBeenCalled(); expect(m.sign).not.toHaveBeenCalled();
  });
  it("uses the same reserve for persisted liquidity envelopes and later signing", async () => {
    const envelope = await prepareUnsigned(request, router, "0x1234", 0n);
    await signPreparedEnvelope(request, envelope);
    expect(m.sign).toHaveBeenCalledWith(expect.objectContaining({ address: owner }));
    expect(m.create).not.toHaveBeenCalled(); expect(m.rpc.sendRawTransaction).not.toHaveBeenCalled();
  });
  it("claims native new-launch fees from the actual escrow using the reserve", async () => {
    const result = await prepareExecutionEnvelope({ ...request, operation: { type: "pons_v2_claim_fees", factoryAddress: oldFactory, token } });
    const tx = parseTransaction(result.unsignedTransaction);
    expect(tx.to).toBe(a(12));
    expect(decodeFunctionData({ abi: parseAbi(["function claim()"]), data: tx.data! }).functionName).toBe("claim");
    expect(m.rpc.readContract).toHaveBeenCalledWith(expect.objectContaining({ address: PONS_V3_FACTORY, functionName: "feeEscrow" }));
    expect(m.create).not.toHaveBeenCalled(); expect(m.sign).not.toHaveBeenCalled();
  });
  it("reassigns new-launch fee rights through the new factory from the same reserve", async () => {
    const result = await prepareExecutionEnvelope({ ...request, operation: { type: "pons_v2_transfer_creator_fee_recipient", factoryAddress: oldFactory, token, newRecipient: recipient } });
    const tx = parseTransaction(result.unsignedTransaction);
    expect(tx.to?.toLowerCase()).toBe(PONS_V3_FACTORY.toLowerCase());
    const decoded = decodeFunctionData({ abi: parseAbi(["function transferCreatorFeeRecipient(address token,address recipient)"]), data: tx.data! });
    expect(decoded.args.map(s => s.toLowerCase())).toEqual([token, recipient]);
    expect(m.get).toHaveBeenCalledWith({ name: "ponsbot-api-0123456789abcdef-1" });
    expect(m.create).not.toHaveBeenCalled(); expect(m.sign).not.toHaveBeenCalled();
  });
  it("keeps concurrently assigned users separate for withdrawal/funding calls", async () => {
    await Promise.all([prepareSigned(request, recipient, "0x", 1n), prepareSigned({ ...request, ownerReference: "x:456", expectedFrom: other, walletRef: other }, recipient, "0x", 2n)]);
    expect(m.sign.mock.calls.map(([r]) => r.address).sort()).toEqual([owner, other].sort());
    expect(m.create).not.toHaveBeenCalled();
  });
  it("rejects a sibling owner's address and binding lookup failure without creating a replacement", async () => {
    await expect(prepareUnsigned({ ...request, expectedFrom: other }, router, "0x", 0n)).rejects.toThrow("wallet owner mismatch");
    m.binding.mockRejectedValueOnce(new Error("Binding unavailable"));
    await expect(provisionWallet(request.ownerReference)).rejects.toThrow("Binding unavailable");
    expect(m.create).not.toHaveBeenCalled(); expect(m.sign).not.toHaveBeenCalled();
  });
  it("looks up actual ETH and token balances at the new address with dollar values", async () => {
    expect((await walletBalance(owner, "ETH")).display).toContain("$2,000");
    expect((await walletBalance(owner, token)).display).toContain("$2,000");
    expect(m.rpc.getBalance).toHaveBeenCalledWith({ address: owner });
    expect(m.rpc.readContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: "balanceOf", args: [owner] }));
    expect(m.sign).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
});
