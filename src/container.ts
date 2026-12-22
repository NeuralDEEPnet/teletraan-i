import { randomBytes } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { outputOf } from "./process.ts";
import { packagesAbove, pathOf } from "./reach.ts";
import { findExecutable, nodeProgram } from "./which.ts";

/**
 * Microsoft's own program that starts something in a container of Windows 11. Claude Code has no sandbox on Windows, so
 * Teletraan I puts its commands into one. This stays when Teletraan I gets an update.
 */
export const containerProgram = join(homedir(), ".teletraan", "containers", "1.3.0", "wxc-exec.exe");

/** Whether a program for containers finds everything it needs here. Windows 10 and early versions of Windows 11 can't hold a command. */
export const worksHere = (program: string): Promise<boolean> =>
  outputOf([program, "--probe"], process.env).then(({ text }) => JSON.parse(text).tier === "base-container").catch(() => false);

let answer: Promise<boolean> | undefined;
/** Whether commands can be put into containers on this computer. */
export const hasContainers = async (): Promise<boolean> => process.platform === "win32" && (answer ??= worksHere(containerProgram));

/** What a command in a container can reach. Nothing else is open, except for what every program on Windows can read. */
export interface Walls {
  cwd: string;
  read: string[];
  write: string[];
  env: NodeJS.ProcessEnv;
  /** Where to write down what to run. Commands must not be able to change that. */
  notes: string;
  /** Where our gate for packages listens. */
  gate: number;
}

const tunnel = join(import.meta.dirname, "tunnel.ts");
const links = join(import.meta.dirname, "links.cjs");

let itself: Promise<string> | undefined;
/** Where Node really is. A version manager can put a link or a small program in its place, which doesn't work in a container. */
const realNode = (env: NodeJS.ProcessEnv): Promise<string> =>
  (itself ??= outputOf([nodeProgram(pathOf(env)), "-p", "process.execPath"], env).then(({ text }) => realpath(text)));

/** The newest PowerShell that can start in a container. One from Microsoft's Store can't. */
function powerShell(env: NodeJS.ProcessEnv): string {
  try {
    const found = findExecutable("pwsh", pathOf(env));
    if (!/\\WindowsApps\\/i.test(found)) return found;
  } catch {
    // Only the one that comes with Windows is there.
  }
  return join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

// Claude Code reads UTF-8, and an older PowerShell would write in the letters of the country it is set to. A newer one colours its errors.
const before = "$ProgressPreference = 'SilentlyContinue'; if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }; try { [Console]::OutputEncoding = $OutputEncoding = [Text.UTF8Encoding]::new() } catch {}";
// By itself, PowerShell doesn't pass on the number that a program ended with.
const after = "$worked = $?; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }; exit [int](-not $worked)";

/** Gives a line for PowerShell that runs this command in a container. The line itself holds nothing of the command. */
export async function contain(command: string, { cwd, read, write, env, notes, gate }: Walls): Promise<string> {
  const name = join(notes, randomBytes(6).toString("hex"));
  const quoted = (part: string) => `'${part.replaceAll("'", "''")}'`;
  // Windows points these at places of the container's own, where a file can't be moved. pnpm would try that for a minute.
  const places = ["LOCALAPPDATA", "TEMP", "TMP"].flatMap((name) => (env[name] ? [`$env:${name} = ${quoted(env[name])}`] : [])).join("; ");
  const node = await realNode(env);
  const inside = [node, tunnel, "inside", powerShell(env), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", `${name}.ps1`];
  const settings = {
    version: "1.0.0",
    containment: "processcontainer",
    process: {
      commandLine: inside.map((part) => `"${part}"`).join(" "),
      cwd,
      env: Object.entries({ ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --require "${links.replaceAll("\\", "/")}"` }).flatMap(([name, value]) => (value === undefined ? [] : `${name}=${value}`)),
    },
    filesystem: { readonlyPaths: [...read, dirname(node), tunnel, links, ...packagesAbove(import.meta.dirname), `${name}.ps1`], readwritePaths: write },
    // Packages come through our tunnel. A container's own way to a proxy would also let commands ask for the names of
    // servers, and a name can carry data out.
    network: { egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } },
    // PowerShell doesn't start without this, although it shows nothing.
    ui: { disable: false, clipboard: "none", injection: false },
    processContainer: { ui: { isolation: "container", desktopSystemControl: false, ime: false } },
  };
  await mkdir(notes, { recursive: true });
  // The mark at the start tells an older PowerShell that this is UTF-8.
  await writeFile(`${name}.ps1`, `\uFEFF${before}; ${places}\n${command}\n${after}\n`);
  await writeFile(`${name}.json`, JSON.stringify(settings));
  return `& ${[node, tunnel, "outside", String(gate), containerProgram, `${name}.json`].map(quoted).join(" ")}; Remove-Item ${quoted(`${name}.*`)}`;
}
