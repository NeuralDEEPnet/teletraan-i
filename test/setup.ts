import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { after, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ask, type Answer, type Outcome, type Provider, type RunOptions, type UsedUp } from "../src/types.ts";

/** The shell that agents use on this system. */
export const shell = process.platform === "win32" ? "powershell.exe" : "/bin/sh";

export const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" }).toString().trim();

export function putFiles(folder: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(folder, name, ".."), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
}

/** Deletes a folder. A program that is about to end can still write into it, such as the camera, and Node itself doesn't look for new files again. */
async function removeAll(folder: string): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return rmSync(folder, { recursive: true, force: true });
    } catch (error) {
      if (tries === 100) throw error;
      await sleep(200);
    }
  }
}

/** An empty home folder with one repo in it. Not in the temp folder, where agents may write. */
export function setup(t: TestContext, files: Record<string, string> = {}) {
  const base = join(homedir(), ".teletraan-test");
  mkdirSync(base, { recursive: true });
  const home = realpathSync.native(mkdtempSync(join(base, "home-")));
  t.after(() => removeAll(home));
  const repo = join(home, "code", "repo");
  mkdirSync(repo, { recursive: true });
  putFiles(repo, files);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "commit.gpgSign", "false");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", "start");
  return { home, repo, worktrees: join(home, ".teletraan", "worktrees") };
}

/** Puts a scripted stand-in for a provider's program on a PATH of its own, and returns that PATH. */
export function installProgram(home: string, name: string, script: string): string {
  const folder = join(home, "bin");
  putFiles(folder, { [`${name}.js`]: `#!/usr/bin/env node\n${script}` });
  // On Windows this is how npm installs a program.
  if (process.platform === "win32") putFiles(folder, { [`${name}.cmd`]: `"%_prog%"  "%dp0%\\${name}.js" %*` });
  else {
    chmodSync(join(folder, `${name}.js`), 0o755);
    symlinkSync(`${name}.js`, join(folder, name));
  }
  return [folder, process.env.PATH].join(delimiter);
}

/** Has this whole test file use an empty home folder, which is where Teletraan I keeps what it knows about plain folders. */
export function useOwnHome(): string {
  const base = join(homedir(), ".teletraan-test");
  mkdirSync(base, { recursive: true });
  const home = realpathSync.native(mkdtempSync(join(base, "own-")));
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  after(() => removeAll(home));
  return home;
}

/** Settings for a free pool in which nothing is found by itself, such as an AI on the computer of whoever runs a test. */
export const emptyPool = { ".teletraan/pool.json": JSON.stringify({ sources: Object.fromEntries(["ollama", "lmstudio", "llamacpp", "jan", "docker"].map((id) => [id, { isOn: false }])) }) };

/** A clean environment, so that no real account, key or setting can reach a test. */
export function cleanEnv(home: string): NodeJS.ProcessEnv {
  const kept = ["PATH", "PATHEXT", "SystemRoot", "SystemDrive", "ComSpec", "ProgramFiles", "ProgramData", "TEMP", "TMP", "TMPDIR"];
  return {
    ...Object.fromEntries(kept.map((name) => [name, process.env[name]])),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    // Antigravity would replace itself with a newer version in the middle of a test.
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  };
}

export async function until(isTrue: () => unknown, what = String(isTrue)): Promise<void> {
  // Windows takes long to start a program, above all when many tests do that at once.
  const deadline = Date.now() + (process.platform === "win32" ? 90_000 : 30_000);
  while (!(await isTrue())) {
    assert.ok(Date.now() < deadline, `waited too long for ${what}`);
    await sleep(10);
  }
}

/** A provider plug-in whose every step the test decides. */
export function puppet() {
  const runs: { options: RunOptions; ask: (detail: string, reason?: string, cwd?: string) => Promise<Answer>; finish: (outcome?: Outcome, message?: string, usedUp?: UsedUp) => void }[] = [];
  const provider: Provider = {
    id: "puppet",
    name: "Puppet",
    website: "https://example.com",
    signIn: ["login"],
    check: async () => ({ state: "ready" }),
    start(options) {
      const abort = new AbortController();
      let settle!: (outcome: Outcome) => void;
      const done = new Promise<Outcome>((resolve) => (settle = resolve));
      const finish = (outcome: Outcome = "completed", message?: string, usedUp?: UsedUp) => {
        // As with the real ones, a run ends once, also if it is stopped in the moment in which it finishes.
        if (abort.signal.aborted) return;
        abort.abort();
        options.onEvent({ type: "finished", outcome, message, usedUp });
        settle(outcome);
      };
      options.onEvent({ type: "started", sessionId: options.resume ?? `session-${runs.length + 1}` });
      runs.push({ options, finish, ask: (detail, reason, cwd = options.cwd) => ask(options, { action: "command", detail, reason, cwd }, abort.signal) });
      return { done, stop: async () => finish("stopped") };
    },
  };
  return { provider, runs };
}
