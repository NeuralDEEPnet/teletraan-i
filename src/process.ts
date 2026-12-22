import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join } from "node:path";

const launched = new Set<ChildProcess>();
// However Teletraan I ends, no agent is left working without it.
process.once("exit", () => launched.forEach(killTree));

/**
 * Starts a provider's tool away from our terminal. Otherwise a command it runs could read what the person types,
 * or type an approval for them.
 */
export function launch(program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(program, args, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    // Also its own process group on macOS and Linux, so killTree can reach everything it started.
    detached: process.platform !== "win32",
  });
  launched.add(child);
  child.once("exit", () => launched.delete(child));
  return child;
}

/** Runs a short command and returns what it printed, also when it fails. */
export const outputOf = ([program, ...args]: string[], env: NodeJS.ProcessEnv): Promise<{ ok: boolean; text: string }> =>
  new Promise((resolve) => {
    execFile(program!, args, { env, timeout: 20_000, windowsHide: true }, (error, stdout, stderr) => resolve({ ok: !error, text: (stdout || stderr).trim() }));
  });

const running = (child: ChildProcess) => child.pid !== undefined && child.exitCode === null && child.signalCode === null;

/** Ends a program and everything it started. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    // Windows can reuse the id once the program has exited.
    if (!running(child)) return;
    const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    spawnSync(taskkill, ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Nothing left to end.
  }
}

/** Gives a program that was told to finish a moment to save its work, then ends whatever is left. */
export async function endTree(child: ChildProcess, graceMs = 3000): Promise<void> {
  if (running(child)) {
    const force = setTimeout(() => killTree(child), graceMs);
    await new Promise((resolve) => child.once("exit", resolve));
    clearTimeout(force);
  }
  killTree(child);
}
