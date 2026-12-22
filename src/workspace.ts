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

// A planted setting or hook could run a program with the user's rights.
const noPrograms = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

/** Gives an agent its own git worktree and branch, outside the user's checkout. It starts from another agent's snapshot if one is given. */
export async function createWorkspace(repo: string, id: string, root = join(homedir(), ".teletraan", "worktrees"), snapshot?: string): Promise<Workspace> {
  const top = (await git(["-C", repo, "rev-parse", "--show-toplevel"])).trim();
  const branch = `teletraan/${id}`;
  const path = join(root, basename(top), id);
  await mkdir(dirname(path), { recursive: true });
  // What an agent wrote must not choose where Git LFS connects to.
  if (snapshot) await git(["-C", top, ...noPrograms, "worktree", "add", "-b", branch, path, snapshot], { GIT_LFS_SKIP_SMUDGE: "1" });
  else await git(["-C", top, "worktree", "add", "-b", branch, path]);
  const facts = await git(["-C", path, "rev-parse", "HEAD", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
  const [base, gitDir, commonDir] = facts.trim().split(/\r?\n/) as [string, string, string];
  return { path, branch, base, gitDir: resolve(gitDir), commonDir: resolve(commonDir) };
}

/** Runs Git on a copy without trusting what the agent left there. */
const safeGit = ({ gitDir, path }: Workspace, args: string[], env?: NodeJS.ProcessEnv) =>
  git(["--git-dir", gitDir, "--work-tree", path, ...noPrograms, ...args], env);

/** Lets Git see the copy as it is now, new files included, and leaves the copy's own index alone. */
async function withEverything<T>(workspace: Workspace, use: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const index = join(workspace.gitDir, `teletraan-${randomBytes(4).toString("hex")}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    // Git needs the time of its index to notice a file that changed within a second of its last look.
    await cp(join(workspace.gitDir, "index"), index, { preserveTimestamps: true });
    await safeGit(workspace, ["add", "--all"], env);
    return await use(env);
  } finally {
    await rm(index, { force: true });
  }
}

/** Everything the agent changed since it started. */
const diff = (workspace: Workspace, ...options: string[]) =>
  withEverything(workspace, (env) => safeGit(workspace, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", workspace.base, ...options], env));

export const changedFiles = async (workspace: Workspace) => (await diff(workspace, "--name-only", "-z")).split("\0").filter(Boolean);
export const changeSummary = (workspace: Workspace) => diff(workspace, "--stat");
export const changesTo = (workspace: Workspace, file: string) => diff(workspace, "--", `:(top,literal)${file}`);

/** Saves the copy as it is now in a commit on no branch, so that other agents can read it or start from it. */
export const takeSnapshot = (workspace: Workspace): Promise<string> =>
  withEverything(workspace, async (env) => {
    const tree = (await safeGit(workspace, ["write-tree"], env)).trim();
    const [head, headTree] = (await safeGit(workspace, ["rev-parse", "HEAD", "HEAD^{tree}"])).trim().split(/\r?\n/) as [string, string];
    if (tree === headTree) return head;
    const [name, email] = ["Teletraan I", "teletraan@localhost"];
    const author = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
    return (await safeGit(workspace, ["commit-tree", tree, "-p", head, "-m", "Work in progress"], author)).trim();
  });

/** Commits the agent's changes to its branch. Returns false when there is nothing to commit. */
export async function keepChanges(workspace: Workspace, message: string): Promise<boolean> {
  await safeGit(workspace, ["add", "--all"]);
  if ((await safeGit(workspace, ["diff", "--cached", "--name-only", "--ignore-submodules=dirty", "HEAD"])) === "") return false;
  // The user's hooks would run the agent's code with the user's rights, so they are left out.
  await safeGit(workspace, ["-c", "commit.gpgSign=false", "commit", "--quiet", "--no-verify", "--message", message]);
  return true;
}
