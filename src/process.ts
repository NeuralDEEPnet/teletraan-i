import { spawnSync, type ChildProcess } from "node:child_process";
import { join } from "node:path";

/** Ends a program and everything it started. On macOS and Linux, it must have been spawned detached. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    // Windows can reuse the id once the program has exited.
    if (child.exitCode !== null || child.signalCode !== null) return;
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
