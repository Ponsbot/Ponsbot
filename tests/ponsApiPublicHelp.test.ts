import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { walletHelpMessage } from "../convex/xWalletIntent";
import { advanceGuidedLaunch, createGuidedLaunchState, guidedLaunchPrompt } from "../lib/guided-launch-workflow";
import { guidedHelpQuestionResponse } from "../lib/guided-help-workflow";

describe("public Pons sponsored launch guidance", () => {
  it("does not promise free launches for every wallet or advanced option", () => {
    const message = walletHelpMessage("launch");
    expect(message).toContain("eligible new Pons Bot wallet");
    expect(message).toContain("available Pons sponsorship");
    expect(message).toContain("Other wallets need ETH");
    expect(message).toContain("funded launch flow");
    expect(message).toContain("get started");
    expect(message).toContain("Verified X accounts");
    expect(message).not.toMatch(/all launches are free|em dash|—/i);
  });
  it("distinguishes direct fees from existing automated allocations", () => {
    const message = walletHelpMessage("fees");
    expect(message).toContain("directly to your Pons Bot wallet");
    expect(message).toContain("without a Pons Bot vault or 5%");
    expect(message).toContain("claim creator fees for $TICKER");
    expect(message).toContain("Existing automated-fee tokens keep their current setup");
  });
  it("explains image eligibility without silently changing the user's launch", () => {
    expect(guidedLaunchPrompt("artwork")).toContain("cannot proceed without an image");
    expect(guidedLaunchPrompt("dev_buy")).toContain("funded launch flow");
    expect(guidedLaunchPrompt("fees")).toContain("Pons fee choices use the funded launch flow");
    const result = advanceGuidedLaunch(createGuidedLaunchState(true), "what does this mean?");
    expect(result.kind).toBe("prompt");
    if (result.kind === "prompt") expect(result.message).toContain("32 characters");
  });
  it("keeps website explanations public-facing and conditional", () => {
    const page = readFileSync(new URL("../app/how-it-works/launches/page.tsx", import.meta.url), "utf8");
    expect(page).toContain("Free launch eligibility");
    expect(page).toContain("Existing wallets keep their current address");
    expect(page).toContain("without a Pons Bot vault or 5% allocation");
    expect(page).not.toMatch(/DPAPI|reserve pool|inventory|encryptedApiKey|API key|127|200 wallets/);
  });
  it("keeps general guided launch help consistent", () => {
    expect(guidedHelpQuestionResponse("launch")).toContain("available Pons sponsorship");
  });
});
