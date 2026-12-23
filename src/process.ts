import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import { join } from "node:path";

const launched = new Set<ChildProcess>();
// However Teletraan I ends, no agent is left working without it.
process.once("exit", () => launched.forEach(killTree));

// Reads a line with all agents that run, each time that changes. When we are gone, the last line says who is left.
const guardScript = 'while read -r line; do left=$line; done; [ "$left" ] || exit; end() { for id in $left; do kill -s $1 -- -$id; done; }; end TERM; sleep 3; end KILL';
let guard: ChildProcess | undefined;

/** Has a small program end the agents in case we are killed and can't. Windows needs none: it ends them with us. */
function tellGuard(): void {
  if (process.platform === "win32") return;
  if (!guard) {
    guard = spawn("/bin/sh", ["-c", guardScript], { stdio: ["pipe", "ignore", "ignore"], detached: true });
    guard.on("error", () => {});
    guard.stdin!.on("error", () => {});
    // It doesn't keep us running.
    guard.unref();
    (guard.stdin as Socket).unref();
  }
  guard.stdin!.write(`${[...launched].map(({ pid }) => pid).join(" ")}\n`);
}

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
  tellGuard();
  child.once("exit", () => {
    launched.delete(child);
    tellGuard();
  });
  return child;
}

const asked = new Set<ChildProcess>();
process.once("exit", () => asked.forEach(killTree));

/**
 * Runs a short command and returns what it printed, also when it fails. It runs away from our terminal, and ends with us:
 * on a Mac, we can't end ourselves while a program that we left behind still has a closed terminal in use. After this
 * many milliseconds, what it said until then is the answer.
 */
export const outputOf = ([program, ...args]: string[], env: NodeJS.ProcessEnv, cwd?: string, limit = 20_000): Promise<{ ok: boolean; text: string }> =>
  new Promise((resolve) => {
    const child = spawn(program!, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
    asked.add(child);
    const said = { stdout: "", stderr: "" };
    const late = setTimeout(() => {
      killTree(child);
      // Something that it left behind can hold these open, and would keep us waiting.
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, limit);
    const end = (code?: number | null) => {
      clearTimeout(late);
      asked.delete(child);
      resolve({ ok: code === 0, text: (said.stdout || said.stderr).trim() });
    };
    child.once("error", () => end()).once("close", end);
    // Without a free place for one more open file, there are none.
    for (const from of ["stdout", "stderr"] as const) child[from]?.setEncoding("utf8").on("data", (more: string) => (said[from] += more));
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
