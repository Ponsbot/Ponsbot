import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({binding:vi.fn(),get:vi.fn(),create:vi.fn()}));
vi.mock("../lib/wallet-signer/owner-binding",()=>({ponsApiOwnerBinding:m.binding}));
vi.mock("@coinbase/cdp-sdk",()=>({CdpClient:class{evm={getAccount:m.get,getOrCreateAccount:m.create};}}));
import {provisionWallet} from "../lib/wallet-signer/service";
const address=`0x${"1".repeat(40)}`;
beforeEach(()=>{
 vi.stubEnv("CDP_API_KEY_ID","synthetic-id");vi.stubEnv("CDP_API_KEY_SECRET","synthetic-secret");vi.stubEnv("CDP_WALLET_SECRET","synthetic-wallet-secret");vi.stubEnv("WALLET_SIGNER_IDEMPOTENCY_SECRET","synthetic-test-idempotency-secret");
 m.binding.mockReset();m.get.mockReset().mockResolvedValue({address});m.create.mockReset().mockResolvedValue({address});
});
afterEach(()=>vi.unstubAllEnvs());
describe("canonical signer mapping",()=>{
 it("uses the assigned reserve without creating a replacement wallet",async()=>{
  m.binding.mockResolvedValue({address,accountName:"ponsbot-api-0123456789abcdef-1"});
  expect(await provisionWallet("x:123")).toEqual({address,walletRef:address});
  expect(m.get).toHaveBeenCalledWith({name:"ponsbot-api-0123456789abcdef-1"});expect(m.create).not.toHaveBeenCalled();
 });
 it("keeps the original HMAC-derived name for legacy wallets",async()=>{
  m.binding.mockResolvedValue(null);await provisionWallet("x:123");
  expect(m.create).toHaveBeenCalledWith({name:expect.stringMatching(/^ponsbot-rh-[a-f0-9]{25}$/)});expect(m.get).not.toHaveBeenCalled();
 });
 it("fails closed on missing mapping service or a wrong CDP address",async()=>{
  m.binding.mockRejectedValueOnce(new Error("unavailable"));await expect(provisionWallet("x:123")).rejects.toThrow();expect(m.create).not.toHaveBeenCalled();
  m.binding.mockResolvedValue({address:`0x${"2".repeat(40)}`,accountName:"pons-api-0123456789abcdef-1"});
  await expect(provisionWallet("x:123")).rejects.toThrow("binding mismatch");expect(m.create).not.toHaveBeenCalled();
 });
});
