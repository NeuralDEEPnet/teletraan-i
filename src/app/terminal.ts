import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

/** Set when the app was opened from a terminal. Then it has everything from there already. */
export const terminalMark = "TELETRAAN_FROM_TERMINAL";

/** These say something about the shell that gave the answer, and not about what the person set up. */
const itsOwn = ["ELECTRON_RUN_AS_NODE", "PWD", "OLDPWD", "SHLVL", "_"];

/**
 * What the person set up for their terminal, such as where their programs are, or a proxy. On macOS and Linux, an app
 * that opens from an icon gets nothing of this, so it has to ask their shell. Empty if the shell gives no answer.
 */
export async function terminalSettings(env = process.env, patience = 10_000): Promise<NodeJS.ProcessEnv> {
  const shell = env.SHELL ?? userInfo().shell;
  if (process.platform === "win32" || !shell) return {};
  // Startup files can print something too, before and after.
  const mark = randomUUID();
  const self = `'${process.execPath.replaceAll("'", `'\\''`)}'`;
  const child = spawn(shell, ["-ilc", `${self} -p '"${mark}" + JSON.stringify(process.env) + "${mark}"'`], {
    env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "ignore"],
    // Away from any terminal of ours, because an interactive shell wants one for itself.
    detached: true,
  });
  const answer = await new Promise<string | undefined>((resolve) => {
    let said = "";
    // Not when it closes: something that a startup file left running can hold the other end open.
    child.stdout.on("data", (chunk) => {
      said += chunk;
      const [, found, end] = said.split(mark);
      if (end !== undefined) resolve(found);
    });
    child.once("error", () => resolve(undefined)).once("exit", () => setTimeout(resolve, 200));
    void sleep(patience, undefined, { ref: false }).then(() => resolve(undefined));
  });
  child.stdout.destroy();
  try {
    // One that gave no answer still waits for something. It has a group of its own.
    if (answer === undefined && child.exitCode === null) process.kill(-child.pid!, "SIGKILL");
    return Object.fromEntries(Object.entries(JSON.parse(answer!) as NodeJS.ProcessEnv).filter(([name]) => !itsOwn.includes(name)));
  } catch {
    return {};
  }
}
