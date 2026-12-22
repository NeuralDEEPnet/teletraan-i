import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

export interface Workspace {
  path: string;
  branch: string;
  /** The commit the agent started from. */
  base: string;
  /** Git's data for this copy. */
  gitDir: string;
  /** Git's data for the whole repo, which the copy shares with the user's own checkout. */
  commonDir: string;
}

async function git(args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)("git", args, { maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...env } });
    return stdout;
  } catch (error) {
    throw new Error((error as { stderr?: string }).stderr?.trim() || String(error));
  }
}

/** Gives an agent its own git worktree and branch, outside the user's checkout. */
export async function createWorkspace(repo: string, id: string, root = join(homedir(), ".teletraan", "worktrees")): Promise<Workspace> {
  const top = (await git(["-C", repo, "rev-parse", "--show-toplevel"])).trim();
  const branch = `teletraan/${id}`;
  const path = join(root, basename(top), id);
  await mkdir(dirname(path), { recursive: true });
  await git(["-C", top, "worktree", "add", "-b", branch, path]);
  const facts = await git(["-C", path, "rev-parse", "HEAD", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
  const [base, gitDir, commonDir] = facts.trim().split(/\r?\n/) as [string, string, string];
  return { path, branch, base, gitDir: resolve(gitDir), commonDir: resolve(commonDir) };
}

/** Runs Git on a copy without trusting what the agent left there. A planted setting or hook could run a program. */
const safeGit = ({ gitDir, path }: Workspace, args: string[], env?: NodeJS.ProcessEnv) =>
  git(["--git-dir", gitDir, "--work-tree", path, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], env);

/** Everything the agent changed since it started, new files included. Leaves the copy as it was. */
async function diff(workspace: Workspace, ...options: string[]): Promise<string> {
  const index = join(workspace.gitDir, `teletraan-${randomBytes(4).toString("hex")}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    // Git needs the time of its index to notice a file that changed within a second of its last look.
    await cp(join(workspace.gitDir, "index"), index, { preserveTimestamps: true });
    await safeGit(workspace, ["add", "--all"], env);
    return await safeGit(workspace, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", workspace.base, ...options], env);
  } finally {
    await rm(index, { force: true });
  }
}

export const changedFiles = async (workspace: Workspace) => (await diff(workspace, "--name-only", "-z")).split("\0").filter(Boolean);
export const changeSummary = (workspace: Workspace) => diff(workspace, "--stat");
export const changesTo = (workspace: Workspace, file: string) => diff(workspace, "--", `:(top,literal)${file}`);

/** Commits the agent's changes to its branch. Returns false when there is nothing to commit. */
export async function keepChanges(workspace: Workspace, message: string): Promise<boolean> {
  await safeGit(workspace, ["add", "--all"]);
  if ((await safeGit(workspace, ["diff", "--cached", "--name-only", "--ignore-submodules=dirty", "HEAD"])) === "") return false;
  // The user's hooks would run the agent's code with the user's rights, so they are left out.
  await safeGit(workspace, ["-c", "commit.gpgSign=false", "commit", "--quiet", "--no-verify", "--message", message]);
  return true;
}
