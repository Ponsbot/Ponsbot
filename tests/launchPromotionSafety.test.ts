import {afterEach,describe,expect,it,vi} from "vitest";
vi.mock("../convex/llm",()=>({openRouter:vi.fn(),isStructuredOutputAvailabilityError:()=>false}));
import {openRouter} from "../convex/llm";
import {parseWalletCommand} from "../convex/walletCommands";
import {groundedCanonicalCommand,isPromotionalLaunchReference,parseXWalletIntent,validateExtractedCommand} from "../convex/xWalletIntent";
const promotions=[
 "@arbitrum This is the kind of builder support Robinhood Chain needs. We’ve integrated Pons’s launch API into @Ponsbotfamily so verified users with eligible new wallets can launch from an X post without preloading ETH. Pons sponsors gas and the launch fee, and creator fees go directly to",
 "@0xHood_ Hell yeah brother, we've updated @ponsbotfamily launches on X to use Pons Launch API, letting users launch without gas!",
 "We integrated the Pons launch API. Users can launch a token without gas through @Ponsbotfamily.",
];
afterEach(()=>vi.resetAllMocks());
describe("launch authority independent of model classification",()=>{
 it.each(promotions)("never launches promotional capability copy: %s",async text=>{
  expect(isPromotionalLaunchReference(text)).toBe(true);
  expect(parseWalletCommand(text).kind).not.toBe("launch");
  expect(groundedCanonicalCommand(text)).toBeNull();
  for(const name of ["API","fee","token"])expect(validateExtractedCommand({kind:"launch",launchMode:"pons",name,symbol:name.toUpperCase()},"launch",text)).toBeNull();
  vi.mocked(openRouter).mockResolvedValueOnce('{"kind":"command","operation":"launch"}').mockResolvedValue('{"kind":"launch","name":"API","symbol":"API"}');
  await expect(parseXWalletIntent(text,false)).resolves.toEqual({kind:"irrelevant"});
  expect(openRouter).not.toHaveBeenCalled();
 });
 it.each([
  "We integrated the launch API. @Ponsbotfamily launch Fresh Dog ticker $FDOG",
  "Here is a very long story about why our community matters @Ponsbotfamily launch Fresh Dog ticker $FDOG",
  "@Ponsbotfamily launch Fresh Dog ticker $FDOG. We integrated the launch API and users can launch without gas.",
 ])("preserves a separate real directive: %s",text=>{
  expect(isPromotionalLaunchReference(text)).toBe(false);
  expect(groundedCanonicalCommand(text)).toMatchObject({kind:"launch",name:"Fresh Dog",symbol:"FDOG"});
 });
 it.each(['Can you explain whether @Ponsbotfamily launch API ticker API would work?', 'He said @Ponsbotfamily launch API ticker API', 'Translate this: "launch API ticker API"'])("does not authorize examples or reported requests: %s",text=>{
  expect(validateExtractedCommand({kind:"launch",launchMode:"pons",name:"API",symbol:"API"},"launch",text)).toBeNull();
 });
 it.each(["Launch API is now available through @Ponsbotfamily", "Launch fees go directly to your wallet", "launch tokens without gas with Pons Bot", "launch the token when you can"])("does not turn product headlines or unspecified tokens into names: %s",text=>{
  expect(parseWalletCommand(text).kind).not.toBe("launch");
  expect(validateExtractedCommand({kind:"launch",launchMode:"pons",name:"API",symbol:"API"},"launch",text)).toBeNull();
 });
 it.each(['launch "API" ticker API', 'launch Fee ticker FEE'])("still permits explicit identities with product-like names: %s",text=>{
  expect(groundedCanonicalCommand(text)?.kind).toBe("launch");
 });
});
