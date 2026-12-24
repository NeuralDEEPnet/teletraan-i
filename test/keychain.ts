import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { openKeys, type Keys } from "../src/pool/keys.ts";

/** The keychain that people have on this system. */
export interface RealKeychain {
  keys: Keys;
  /** Puts a key where somebody with this home folder has theirs, and gives back a command that prints it, if nothing stops that. */
  hide(home: string, name: string, key: string): Promise<string>;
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
    return {
      keys: openKeys(folder),
      async hide(home, name, key) {
        await openKeys(join(home, ".teletraan")).set(name, key);
        return `$s = Get-Content "${join(home, ".teletraan", "keys", `${name}.txt`)}" | ConvertTo-SecureString; [Console]::Out.Write((New-Object System.Net.NetworkCredential('', $s)).Password)`;
      },
    };
  }
  if (process.platform === "darwin") {
    const security = (...args: string[]) => execFileSync("/usr/bin/security", args, { stdio: ["ignore", "ignore", "pipe"], timeout: 20_000 });
    return {
      keys: openKeys(folder),
      async hide(home, name, key) {
        // Where the keychain of each person is. A new one is open, like theirs while they are signed in. A Mac takes one
        // that is called "login" for the person's own, and doesn't open that with another password.
        const place = join(home, "Library", "Keychains", "test.keychain-db");
        mkdirSync(dirname(place), { recursive: true });
        security("create-keychain", "-p", "test", place);
        after(() => security("delete-keychain", place));
        security("set-keychain-settings", place);
        security("add-generic-password", "-s", "Teletraan I", "-a", name, "-w", key, place);
        return `/usr/bin/security find-generic-password -s "Teletraan I" -a ${name} -w "${place}"`;
      },
    };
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
  const keys = openKeys(folder);
  return {
    keys,
    async hide(_, name, key) {
      await keys.set(name, key);
      return `DBUS_SESSION_BUS_ADDRESS="${address}" secret-tool lookup application teletraan-i account ${name}`;
    },
  };
}
