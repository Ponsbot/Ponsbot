import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, rename, open, unlink } from "node:fs/promises";
import path from "node:path";

// DPAPI binds this inventory (including API keys) to the current Windows user.
// Secrets are piped over stdin, never supplied in a command-line argument.
export function windowsProtect(value, decrypt = false) {
  if (process.platform !== "win32") throw new Error("Enrollment secret storage requires Windows DPAPI.");
  const code = String.raw`$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $v=[Console]::In.ReadToEnd(); $entropy=[Text.Encoding]::UTF8.GetBytes('PonsBot.ApiEnrollment.v1'); ` + (decrypt
    ? "[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)))"
    : "[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($v),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)))");
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", code], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let output = "", size = 0, settled = false;
    const timer = setTimeout(() => { child.kill(); fail(); }, 15_000);
    const fail = () => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error("Windows secret storage could not finish. No plaintext fallback is allowed.")); } };
    child.on("error", fail); child.stdin.on("error", fail);
    child.stdout.on("data", chunk => { size += chunk.length; if (size > 4_000_000) { child.kill(); fail(); } else output += chunk; });
    child.stderr.resume();
    child.on("close", exit => { if (exit !== 0) return fail(); if (!settled) { settled = true; clearTimeout(timer); resolve(output); } });
    child.stdin.end(value);
  });
}

export class EnrollmentStore {
  constructor(directory, protect = windowsProtect) { this.directory = directory; this.protect = protect; this.file = path.join(directory, "inventory.dpapi"); }
  async lock() {
    await mkdir(this.directory, { recursive: true });
    this.lockPath = path.join(this.directory, "operator.lock");
    try { this.lockFile = await open(this.lockPath, "wx", 0o600); }
    catch { throw new Error("Enrollment inventory is locked. Close the other operator process. After a crash, verify it has stopped before removing operator.lock."); }
    await this.lockFile.writeFile(String(process.pid));
  }
  async close() { await this.pendingWrite; if (this.lockFile) { await this.lockFile.close(); await unlink(this.lockPath); this.lockFile = null; } }
  async read() {
    let ciphertext;
    try { ciphertext = await readFile(this.file, "utf8"); }
    catch (error) { if (error.code === "ENOENT") return { version: 1, selectedId: null, wallets: [] }; throw new Error("Enrollment inventory could not be read."); }
    const value = JSON.parse(await this.protect(ciphertext, true));
    if (value.version !== 1 || !Array.isArray(value.wallets) || value.wallets.length > 1000) throw new Error("Invalid enrollment inventory.");
    return value;
  }
  write(state) {
    if (!this.lockFile) throw new Error("Enrollment inventory must be locked before writing.");
    const snapshot = JSON.stringify(state);
    const next = (this.pendingWrite ?? Promise.resolve()).then(() => this.writeSnapshot(snapshot));
    this.pendingWrite = next.catch(() => {});
    return next;
  }
  async writeSnapshot(snapshot) {
    const ciphertext = await this.protect(snapshot);
    const temporary = this.file + ".tmp";
    await writeFile(temporary, ciphertext, { mode: 0o600 });
    const handle = await open(temporary, "r+");
    try { await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, this.file);
  }
}
