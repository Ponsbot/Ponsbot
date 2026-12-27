import { readFile, realpath, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { CdpClient } from "@coinbase/cdp-sdk";
import { requirePonsEnvironment } from "./pons-api-enrollment/core.mjs";
import { EnrollmentStore, windowsProtect } from "./pons-api-enrollment/store.mjs";
import { startEnrollmentServer } from "./pons-api-enrollment/server.mjs";

const root = await realpath(fileURLToPath(new URL("../", import.meta.url)));
if (process.argv.includes("--help")) {
  console.log("Pons Bot assisted API enrollment for Microsoft Edge.\n--check validates local configuration and Windows encrypted storage without contacting CDP or Pons.\nWithout --check, starts a loopback-only operator page. Wallet creation and enrollment begin only when the operator requests them.\nSee docs/pons-api-enrollment.md. No launch or transaction methods are available.");
} else {
  let running;
  try {
    if (root.toLowerCase() !== "c:\\users\\potato\\documents\\ponsbot\\ponsbot") throw new Error("This operator is pinned to the Pons Bot workspace.");
    // Never load or mutate process.env. Ignore inherited Arc/Argos/CDP credentials.
    const env = parseEnv(await readFile(path.join(root, ".env.local"), "utf8"));
    requirePonsEnvironment(env);
    const probe = "Pons Bot enrollment storage probe";
    if (await windowsProtect(await windowsProtect(probe), true) !== probe) throw new Error("Windows encrypted storage self-check failed.");
    if (process.argv.includes("--check")) console.log("Pons project identity and Windows DPAPI verified. No network requests, wallets, signatures, or API keys were created.");
    else {
      const store = new EnrollmentStore(path.join(root, ".deployment-private", "pons-api-enrollment"));
      await store.lock();
      let client;
      const cdp = async () => {
        if (client) return client;
        const candidate = new CdpClient({ apiKeyId: env.CDP_API_KEY_ID, apiKeySecret: env.CDP_API_KEY_SECRET, walletSecret: env.CDP_WALLET_SECRET });
        const witness = await candidate.evm.getAccount({ name: env.AUTOMATED_FEE_ADMIN_CDP_ACCOUNT_NAME });
        if (witness.address.toLowerCase() !== env.AUTOMATED_FEE_ADMIN_ADDRESS.toLowerCase()) throw new Error("Pons CDP witness mismatch.");
        client = candidate; return client;
      };
      try { running = await startEnrollmentServer({ store, cdp }); } catch (error) { await store.close(); throw error; }
      let launcher;
      if (process.argv.includes("--edge-launcher")) {
        launcher = path.join(root, ".deployment-private", "pons-api-enrollment", "open-operator.html");
        await writeFile(launcher, `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${running.url}"><title>Opening local Pons enrollment</title>Opening the local enrollment operator.`, { mode: 0o600 });
        console.log("Local enrollment operator is ready. Open .deployment-private/pons-api-enrollment/open-operator.html in Edge. The private URL is not printed.");
      } else {
        console.log("Local enrollment operator is ready. Open this PRIVATE URL in Microsoft Edge. Do not share it or paste it into chat:");
        console.log(running.url);
      }
      console.log("No wallets have been created by starting this tool. No live Pons Bot/Vercel/Convex settings are changed.");
      const stop = async () => { await running.close(); if (launcher) await unlink(launcher).catch(() => {}); process.exit(0); };
      process.once("SIGINT", stop); process.once("SIGTERM", stop);
    }
  } catch {
    console.error("Enrollment could not start. Verify the Pons workspace, its local CDP/witness settings, Windows DPAPI, and that no operator is already running. Provider errors and secrets are intentionally hidden.");
    process.exitCode = 1;
  }
}
