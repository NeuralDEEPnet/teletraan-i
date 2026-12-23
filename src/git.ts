import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { gitProgram } from "./which.ts";

/** A copy lies deeper than its project. On Windows, Git takes no path of more than 260 letters unless it is told to. */
const longPaths = process.platform === "win32" ? ["-c", "core.longpaths=true"] : [];

// Certain files in a folder make a repo of it, even without .git. An agent could have made those, with settings that run a program.
const onlyRealRepos = ["-c", "safe.bareRepository=explicit"];

// A planted setting or hook could run a program with the user's rights.
export const noPrograms = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

/** Git said no. `said` is what it wrote apart from the reason, which some commands use for an answer. */
export class GitError extends Error {
  readonly said: string;
  constructor(message: string, said: string) {
    super(message);
    this.said = said;
  }
}

/** Runs Git, and returns what it says. What is given as input can be longer than a command line. */
export async function git(args: string[], env?: NodeJS.ProcessEnv, input?: string, triesLeft = 5): Promise<string> {
  try {
    const running = promisify(execFile)(gitProgram(), [...longPaths, ...onlyRealRepos, ...args], { maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...env }, windowsHide: true });
    // It can end before it has read everything, and then says why.
    running.child.stdin?.on("error", () => {}).end(input);
    return (await running).stdout;
  } catch (error) {
    const { stderr = "", stdout = "" } = error as { stderr?: string; stdout?: string };
    const message = stderr.trim() || String(error);
    // Some commands look at every copy, and fail if one is only half made at that moment, such as for another agent.
    if (triesLeft === 0 || !/worktrees\/.*\/commondir/.test(message)) throw new GitError(message, stdout);
    await sleep(100);
    return git(args, env, input, triesLeft - 1);
  }
}

/** What one version of a file holds, to the byte. */
export async function contentOf(store: string, blob: string): Promise<Buffer> {
  const { stdout } = await promisify(execFile)(gitProgram(), ["--git-dir", store, ...noPrograms, "cat-file", "blob", blob], { encoding: "buffer", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return stdout;
}

/** Whether Git says yes to this. */
export const succeeds = (asked: Promise<unknown>): Promise<boolean> => asked.then(() => true, () => false);

/** Reads a list that Git wrote with -z. */
export const namesIn = (text: string): string[] => text.split("\0").filter(Boolean);
/** Writes a list that Git reads with -z. */
export const asNames = (names: string[]): string => names.map((name) => `${name}\0`).join("");
