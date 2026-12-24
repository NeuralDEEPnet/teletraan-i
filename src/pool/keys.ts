import { spawn } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeWhole } from "../store.ts";
import { findExecutable } from "../which.ts";

// Keeps the person's keys for AI services where the system keeps passwords. Each system has a program of its own for
// that, so nothing has to be installed on Windows and a Mac. A key only ever goes to such a program through its input,
// because everybody on the computer can read how a program was started.

export interface Keys {
  /** Undefined if there is none. With `again`, this looks once more, because another window can have a new one. */
  get(name: string, again?: boolean): Promise<string | undefined>;
  set(name: string, key: string): Promise<void>;
  remove(name: string): Promise<void>;
}

const service = "Teletraan I";
/** The names of our services, and nothing that a program could take for something else. */
const isName = (name: string) => /^[a-z][a-z0-9-]{0,40}$/.test(name);
/** What a key can hold. No key of a service we know has anything else, and none of these means anything to those programs. */
export const isKey = (key: string): boolean => /^[\w.~+/=:-]{8,1000}$/.test(key);

/** Runs a program with something to read, and gives back what it wrote. */
const tell = ([program, ...args]: string[], input: string, env = process.env): Promise<{ code: number; text: string; problem: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(program!, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    // The system can ask the person first, for example to open the keychain.
    const late = setTimeout(() => child.kill(), 120_000);
    const said = { stdout: "", stderr: "" };
    for (const from of ["stdout", "stderr"] as const) child[from].setEncoding("utf8").on("data", (more: string) => (said[from] += more));
    child.once("error", (error) => (clearTimeout(late), reject(error)));
    child.once("close", (code) => (clearTimeout(late), resolve({ code: code ?? 1, text: said.stdout.trim(), problem: said.stderr.trim() })));
    // It can be gone before it read everything.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

/** What went wrong, in one line, and never with a key in it. */
const failure = (where: string, problem: string) => new Error(`${where} did not take the key${problem ? `: ${problem.split("\n")[0]!.slice(0, 200)}` : ""}.`);

const onMac = (): Keys => {
  const security = "/usr/bin/security";
  return {
    async get(name) {
      const { code, text } = await tell([security, "find-generic-password", "-s", service, "-a", name, "-w"], "");
      return code === 0 && text ? text : undefined;
    },
    async set(name, key) {
      // It reads whole commands this way. It says so when one fails, but its own exit code is always 0.
      const { problem } = await tell([security, "-i"], `add-generic-password -U -s "${service}" -a "${name}" -w "${key}"\n`);
      if ((await this.get(name)) !== key) throw failure("Your Mac's keychain", problem.replaceAll(key, ""));
    },
    async remove(name) {
      await tell([security, "delete-generic-password", "-s", service, "-a", name], "");
    },
  };
};

export const noKeyring = "This computer has no keychain that Teletraan I can use. On Ubuntu or Debian, get one with: sudo apt install libsecret-tools gnome-keyring. It opens when you sign in to your desktop.";

const onLinux = (): Keys => {
  const place = (name: string) => ["application", "teletraan-i", "account", name];
  const program = () => {
    try {
      return findExecutable("secret-tool");
    } catch {
      throw new Error(noKeyring);
    }
  };
  return {
    async get(name) {
      const { code, text } = await tell([program(), "lookup", ...place(name)], "");
      return code === 0 && text ? text : undefined;
    },
    async set(name, key) {
      const { code, problem } = await tell([program(), "store", `--label=${service}: ${name}`, ...place(name)], key);
      if (code !== 0) throw /D-Bus|org\.freedesktop\.secrets|autolaunch/i.test(problem) ? new Error(noKeyring) : failure("Your keychain", problem.replaceAll(key, ""));
    },
    async remove(name) {
      await tell([program(), "clear", ...place(name)], "");
    },
  };
};

/**
 * Windows itself encrypts the key for the person's account, as it does for the passwords of a browser. What comes out
 * is no use on another computer or for another account, and it is in our own folder, which no agent can read.
 */
const onWindows = (folder: string): Keys => {
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // A newer PowerShell that started us has a list of modules of its own in here, which this one can't load.
  const { PSModulePath, ...env } = process.env;
  const run = (script: string, input: string) => tell([powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], input, env);
  const file = (name: string) => join(folder, "keys", `${name}.txt`);
  return {
    async get(name) {
      const locked = await readFile(file(name), "utf8").catch(() => "");
      if (!locked) return undefined;
      const { code, text } = await run("$s = [Console]::In.ReadLine() | ConvertTo-SecureString; [Console]::Out.Write((New-Object System.Net.NetworkCredential('', $s)).Password)", `${locked.trim()}\n`);
      return code === 0 && text ? text : undefined;
    },
    async set(name, key) {
      const { code, text, problem } = await run("$s = New-Object System.Security.SecureString; foreach ($c in [Console]::In.ReadLine().ToCharArray()) { $s.AppendChar($c) }; [Console]::Out.Write(($s | ConvertFrom-SecureString))", `${key}\n`);
      if (code !== 0 || !/^[0-9a-f]{100,}$/i.test(text)) throw failure("Windows", problem.replaceAll(key, ""));
      await mkdir(join(folder, "keys"), { recursive: true, mode: 0o700 });
      await writeWhole(file(name), text);
    },
    async remove(name) {
      await rm(file(name), { force: true });
    },
  };
};

/** The keychain of this computer. Each key is read once, because that takes a moment and can ask the person. Without a keychain, no key was ever kept. */
export function openKeys(folder = join(homedir(), ".teletraan")): Keys {
  const system = process.platform === "darwin" ? onMac() : process.platform === "win32" ? onWindows(folder) : onLinux();
  const known = new Map<string, Promise<string | undefined>>();
  const checked = (name: string) => {
    if (!isName(name)) throw new Error(`There is no service called ${name}`);
    return name;
  };
  return {
    get(name, again) {
      if (again) known.delete(name);
      const key = known.get(checked(name)) ?? system.get(name).catch(() => undefined).then((key) => {
        // The person can add one in another window.
        if (!key) known.delete(name);
        return key;
      });
      known.set(name, key);
      return key;
    },
    async set(name, key) {
      if (!isKey(key)) throw new Error("That doesn't look like a key. Copy it again, without anything before or after it.");
      await system.set(checked(name), key);
      known.set(name, Promise.resolve(key));
    },
    async remove(name) {
      known.delete(checked(name));
      await system.remove(name);
    },
  };
}
