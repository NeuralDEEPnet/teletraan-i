import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { openKeys, type Keys } from "../src/pool/keys.ts";

/** The keychain that people have on this system, and what a command would try to get a key out of it. */
export interface RealKeychain {
  keys: Keys;
  /** Prints the key, if nothing stops it. */
  steal(name: string): string;
}

const has = (...programs: string[]) => programs.every((program) => {
  try {
    execFileSync("which", [program], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
});

/** Opens the real one. Linux gets one for this file alone, away from the person's own. Undefined if this computer has none. */
export async function realKeychain(): Promise<RealKeychain | undefined> {
  const folder = mkdtempSync(join(tmpdir(), "keys-"));
  after(() => rmSync(folder, { recursive: true, force: true }));
  if (process.platform === "win32") {
    const program = "[Console]::Out.Write((New-Object System.Net.NetworkCredential('', $s)).Password)";
    return { keys: openKeys(folder), steal: (name) => `$s = Get-Content "${join(folder, "keys", `${name}.txt`)}" | ConvertTo-SecureString; ${program}` };
  }
  if (process.platform === "darwin") {
    const place = execFileSync("/usr/bin/security", ["default-keychain"]).toString().trim().replaceAll('"', "");
    return { keys: openKeys(folder), steal: (name) => `HOME="${homedir()}" /usr/bin/security find-generic-password -s "Teletraan I" -a ${name} -w "${place}"` };
  }
  if (!has("dbus-daemon", "gnome-keyring-daemon", "secret-tool")) return undefined;
  const bus = spawn("dbus-daemon", ["--session", "--nofork", "--print-address"], { stdio: ["ignore", "pipe", "ignore"] });
  const address = await new Promise<string>((done) => bus.stdout.once("data", (line) => done(String(line).trim())));
  const env = { ...process.env, HOME: folder, XDG_DATA_HOME: folder, XDG_RUNTIME_DIR: folder, DBUS_SESSION_BUS_ADDRESS: address };
  const ring = spawn("gnome-keyring-daemon", ["--foreground", "--unlock", "--components=secrets"], { env, stdio: ["pipe", "ignore", "ignore"] });
  ring.stdin.end("test");
  after(() => [ring, bus].forEach((child) => child.kill()));
  process.env.DBUS_SESSION_BUS_ADDRESS = address;
  // It says nowhere when it is ready.
  for (let tries = 0; tries < 50; tries++) {
    const names = execFileSync("dbus-send", ["--session", "--print-reply", "--dest=org.freedesktop.DBus", "/", "org.freedesktop.DBus.ListNames"], { env }).toString();
    if (names.includes("org.freedesktop.secrets")) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  return { keys: openKeys(folder), steal: (name) => `DBUS_SESSION_BUS_ADDRESS="${address}" secret-tool lookup application teletraan-i account ${name}` };
}
