import { describe, expect, it, vi } from "vitest";
import { extractGroundedLaunchName, parseWalletCommand } from "../convex/walletCommands";
import { groundedCanonicalCommand, parseXWalletIntent, validateExtractedCommand } from "../convex/xWalletIntent";
import { commandSummary, significantAmount } from "../convex/wallets";
import { isResumeReply } from "../lib/x-direct-post-policy";

describe("reported launch identities", () => {
  it.each([
    "launch token name SNTC20 with a ticker called SNTC",
    "launch SNTC20 with a ticker called SNTC",
    'launch SNTC20 with a ticker called "SNTC"',
    "launch token name SNTC20 and the symbol named SNTC",
    "@Ponsbotfamily deploy a token called SNTC20 with a ticker called SNTC",
    "@Ponsbotfamily deploy token called SNTC20 with a ticker called SNTC",
    "@Ponsbotfamily deploy token called SNTC20 with a ticker SNTC",
    "launch a coin named SNTC20 with the symbol named SNTC",
    "launch a token called SNTC20 and a ticker called $SNTC",
  ])("preserves the intended name and ticker: %s", text => {
    expect(extractGroundedLaunchName(text)).toBe("SNTC20");
    expect(parseWalletCommand(text)).toMatchObject({ kind: "launch", name: "SNTC20", symbol: "SNTC" });
    expect(groundedCanonicalCommand(text)).toMatchObject({ kind: "launch", name: "SNTC20", symbol: "SNTC" });
    // The AI's mistaken fields must also be corrected before execution.
    expect(validateExtractedCommand({ kind: "launch", launchMode: "pons", name: "SNTC20 with a", symbol: "CALLED" }, "launch", text))
      .toMatchObject({ name: "SNTC20", symbol: "SNTC" });
  });

  it.each(["@Ponsbotfamily funded, deploy now", "funded, launch now", "deploy it now", "please launch now", "funded, launch the token now", "funded, deploy this token now", "please deploy my previous token", "resume the token"])("never launches a control reply as a token: %s", async text => {
    expect(isResumeReply(text)).toBe(true);
    expect(parseWalletCommand(text).kind).toBe("unknown");
    expect(groundedCanonicalCommand(text)).toBeNull();
    expect(validateExtractedCommand({ kind: "launch", launchMode: "pons", name: "now", symbol: "NOW" }, "launch", text)).toBeNull();
    await expect(parseXWalletIntent(text, false)).resolves.toEqual({ kind: "unknown_wallet" });
  });

  it("keeps explicit token identities and transfer instructions distinct from controls", () => {
    expect(groundedCanonicalCommand('launch "Ticker Called Dream" ticker TCD')).toMatchObject({name:"Ticker Called Dream",symbol:"TCD"});
    expect(groundedCanonicalCommand('launch "Now" ticker NOW')).toMatchObject({ name: "Now", symbol: "NOW" });
    expect(groundedCanonicalCommand("deploy SNTC20")).toMatchObject({ name: "SNTC20", symbol: "SNTC20" });
    for (const text of ["funded deploy TOKEN ticker TKN", "funded deploy now and send ETH to @alice", "do not deploy now"])
      expect(isResumeReply(text)).toBe(false);
  });
});

describe("transfer quantity formatting", () => {
  it.each(["66", "66.0000", "666.000", "6600", "66.25", "0.000066"])("omits insignificant fractional zeroes: %s", amount => {
    expect(commandSummary({ kind: "send", amount, unit: "token", token: "BEE6", recipient: "@alice" }))
      .toBe(`Sent ${Number(amount)} $BEE6 to @alice!`);
  });
  it("also strips zero padding returned by the production Intl runtime", () => {
    const spy = vi.spyOn(Intl, "NumberFormat").mockImplementation(function () {
      return { format: () => "66.0000" } as unknown as Intl.NumberFormat;
    });
    try { expect(significantAmount("66")).toBe("66"); } finally { spy.mockRestore(); }
  });
});
