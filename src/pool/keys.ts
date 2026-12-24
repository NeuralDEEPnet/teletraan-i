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
  /** Undefined if there is none. Fails if nobody can tell, such as while the keychain is locked. With `again`, this looks once more, because another window can have a new one. */
  get(name: string, again?: boolean): Promise<string | undefined>;
  set(name: string, key: string): Promise<void>;
  /** Fails if the key is still there after this. */
  remove(name: string): Promise<void>;
}

const service = "Teletraan I";
/** The names of services, and nothing that a program could take for something else. Some keys look almost the same, but they have a long part without any word in it. */
export const isServiceName = (name: string) => /^(?!.*[a-z0-9]{20})[a-z][a-z0-9-]{0,40}$/.test(name);
/** What a key can hold. No key of a service we know has anything else, and none of these means anything to those programs. */
export const isKey = (key: string): boolean => /^[\w.~+/=:-]{1,1000}$/.test(key);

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

const because = (problem: string) => (problem ? `: ${problem.split("\n")[0]!.slice(0, 200)}` : "");
/** What went wrong, in one line, and never with a key in it. */
const failure = (where: string, problem: string) => new Error(`${where} did not take the key${because(problem)}.`);
/** It can be locked, or out of reach, such as for somebody who is only connected over SSH. */
const isShut = (where: string, problem: string) => new Error(`${where} can't be read now${because(problem)}.`);

const onMac = (): Keys => {
  const security = "/usr/bin/security";
  return {
    async get(name) {
      const { code, text, problem } = await tell([security, "find-generic-password", "-s", service, "-a", name, "-w"], "");
      // This one says that there is none.
      if (code !== 0 && code !== 44) throw isShut("Your Mac's keychain", problem);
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
      return undefined;
    }
  };
  return {
    async get(name) {
      const tool = program();
      // Without it, no key was ever kept.
      if (!tool) return undefined;
      const { code, text, problem } = await tell([tool, "lookup", ...place(name)], "");
      // If there is none, it fails too, but without a word.
      if (code !== 0 && problem) throw isShut("Your keychain", problem);
      return code === 0 && text ? text : undefined;
    },
    async set(name, key) {
      const tool = program();
      if (!tool) throw new Error(noKeyring);
      const { code, problem } = await tell([tool, "store", `--label=${service}: ${name}`, ...place(name)], key);
      if (code !== 0) throw /D-Bus|org\.freedesktop\.secrets|autolaunch/i.test(problem) ? new Error(noKeyring) : failure("Your keychain", problem.replaceAll(key, ""));
    },
    async remove(name) {
      const tool = program();
      if (tool) await tell([tool, "clear", ...place(name)], "");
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
      const { code, text, problem } = await run("$s = [Console]::In.ReadLine() | ConvertTo-SecureString; [Console]::Out.Write((New-Object System.Net.NetworkCredential('', $s)).Password)", `${locked.trim()}\n`);
      if (code !== 0) throw isShut("The key that Windows keeps for you", problem);
      return text || undefined;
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
    if (!isServiceName(name)) throw new Error(`There is no service called ${name}`);
    return name;
  };
  return {
    get(name, again) {
      if (again) known.delete(name);
      const key = known.get(checked(name)) ?? system.get(name);
      known.set(name, key);
      // The person can add one in another window, or open the keychain.
      const forget = () => void (known.get(name) === key && known.delete(name));
      key.then((key) => key || forget(), forget);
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
      const left = await system.get(name).catch((error: Error) => error);
      if (left !== undefined) throw new Error(`The key is still on this computer. ${left instanceof Error ? left.message : "Your keychain didn't delete it."}`);
    },
  };
}
