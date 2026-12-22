import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import type { Gate } from "./gate.ts";
import { homeOf, isInside } from "./reach.ts";
import type { Packages } from "./types.ts";
import { gitProgram } from "./which.ts";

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

/** What an agent's commands need besides its copy. It is next to the copy, and goes with it. */
const packagesOf = ({ path }: Workspace) => ({ folder: `${path}.packages`, notes: `${path}.notes`, certificates: `${path}.pem` });

/** Makes a place for the packages that an agent's commands download, and for what gets them through the gate. */
export async function placeForPackages(workspace: Workspace, gate?: Gate): Promise<Packages> {
  const { folder, notes, certificates } = packagesOf(workspace);
  await mkdir(folder, { recursive: true });
  if (!gate) return { folder, notes };
  await writeFile(certificates, gate.authorities);
  // Yarn also reads the settings in the folders above.
  const yarn = join(dirname(workspace.path), ".yarnrc.yml");
  await writeFile(yarn, 'httpProxy: "${HTTP_PROXY-}"\nhttpsProxy: "${HTTPS_PROXY-}"\n');
  return { folder, notes, gate: { port: gate.port, certificates, yarn } };
}

/** A copy lies deeper than its project. On Windows, Git takes no path of more than 260 letters unless it is told to. */
const longPaths = process.platform === "win32" ? ["-c", "core.longpaths=true"] : [];

export async function git(args: string[], env?: NodeJS.ProcessEnv, triesLeft = 5): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)(gitProgram(), [...longPaths, ...args], { maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...env }, windowsHide: true });
    return stdout;
  } catch (error) {
    const message = (error as { stderr?: string }).stderr?.trim() || String(error);
    // Some commands look at every copy, and fail if one is only half made at that moment, such as for another agent.
    if (triesLeft === 0 || !/worktrees\/.*\/commondir/.test(message)) throw new Error(message);
    await sleep(100);
    return git(args, env, triesLeft - 1);
  }
}

// A planted setting or hook could run a program with the user's rights.
const noPrograms = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

/** Gives an agent its own git worktree and branch, outside the user's checkout. It starts from another agent's snapshot if one is given. */
export async function createWorkspace(repo: string, id: string, root: string, snapshot?: string): Promise<Workspace> {
  const top = await topOf(repo);
  const branch = `teletraan/${id}`;
  const path = join(root, basename(top), id);
  await mkdir(dirname(path), { recursive: true });
  // The branch can be there already if Git gave up halfway. To track another one, Git would write in the repo's settings,
  // and only one agent at a time can do that.
  const add = ["worktree", "add", "--no-track", "-B", branch, path];
  // What an agent wrote must not choose where Git LFS connects to.
  if (snapshot) await git(["-C", top, ...noPrograms, ...add, snapshot], { GIT_LFS_SKIP_SMUDGE: "1" });
  else await git(["-C", top, ...add]);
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

/** Files that bring something to life which no sandbox holds, and what to know about them. */
const lively: [files: RegExp, why: string][] = [
  [/(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|pyproject\.toml|requirements[^/]*\.txt|(uv|poetry)\.lock|Cargo\.(toml|lock)|go\.mod|Gemfile(\.lock)?)$/,
    "That is where new packages come in, and they run with your own rights once you install them."],
  [/^\.github\/(workflows|actions)\/|^\.gitlab-ci\.yml$|^\.circleci\/|^(azure|bitbucket)-pipelines\.yml$|^Jenkinsfile$/, "Once you push, that runs with the keys of your project."],
  [/^\.(husky|githooks)\/|^\.?lefthook\.ya?ml$|^\.pre-commit-config\.yaml$/, "Git runs that with your own rights, such as when you commit."],
];

/** What to look at before a merge. */
export function adviceOn(files: string[]): string | undefined {
  const advice = lively.flatMap(([sign, why]) => {
    const found = files.filter((file) => sign.test(file));
    const shown = found.length > 3 ? [...found.slice(0, 2), `${found.length - 2} more like that`] : found;
    return found.length > 0 ? `Look at ${new Intl.ListFormat("en").format(shown)} before you merge. ${why}` : [];
  });
  return advice.join("\n") || undefined;
}

/** How many lines changed in each file. Git doesn't count them in a file that isn't text. */
export async function changeCounts(workspace: Workspace): Promise<{ file: string; added?: number; removed?: number }[]> {
  const rows = (await diff(workspace, "--numstat", "-z", "--no-renames")).split("\0").filter(Boolean);
  return rows.map((row) => {
    const [, added, removed, file] = row.match(/^(\S+)\t(\S+)\t([^]*)$/)!;
    return added === "-" ? { file: file! } : { file: file!, added: Number(added), removed: Number(removed) };
  });
}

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

/** The top folder of the repo that this folder is in. */
export const topOf = async (folder: string) => resolve((await git(["-C", folder, "rev-parse", "--show-toplevel"])).trim());

/** Whether this is the person's home folder, or one around it. */
export function holdsHome(folder: string): boolean {
  const home = homeOf(process.env);
  return resolve(folder) === home || isInside(folder, home);
}

/** What keeps agents from working on this folder, if anything does. */
export async function problemWith(folder: string): Promise<string | undefined> {
  const isKept = await topOf(folder).then(() => true, () => false);
  if (!isKept && holdsHome(folder)) return `${folder} holds more than one project. Choose the folder of a single one.`;
  if (!isKept) return `${folder} is not a Git repository yet, and agents work on copies that Git makes.`;
  const hasCommit = await git(["-C", folder, "rev-parse", "--verify", "HEAD"]).then(() => true, () => false);
  return hasCommit ? undefined : `${folder} has no commit yet, and agents start from your last one.`;
}

/** What the first commit leaves out: downloaded packages, and files that often hold keys. */
const leftOut = ["node_modules/", ".venv/", "__pycache__/", ".env", ".env.*", "!.env.example", "*.pem", "*.key", ".DS_Store"];

/** Gets a folder ready for agents: has Git keep it, with everything in it as the first commit. */
export async function beginProject(folder: string): Promise<void> {
  if (holdsHome(folder)) throw new Error(`${folder} holds more than one project. Choose the folder of a single one.`);
  const inFolder = (...args: string[]) => git(["-C", folder, ...args]);
  if (!(await topOf(folder).catch(() => undefined))) await inFolder("init", "--quiet");
  // "wx" keeps a list that is there already.
  await writeFile(join(folder, ".gitignore"), `${leftOut.join("\n")}\n`, { flag: "wx" }).catch(() => {});
  if (!(await inFolder("config", "user.email").catch(() => ""))) {
    const { username } = userInfo();
    await inFolder("config", "user.name", username);
    await inFolder("config", "user.email", `${username}@localhost`);
  }
  await inFolder("add", "--all");
  await inFolder("commit", "--quiet", "--allow-empty", "--message", "Start");
}

/** Where Git keeps the data of the repo that this folder is in. The same for the repo and all copies of it. */
export const commonDirOf = async (repo: string) => resolve((await git(["-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"])).trim());

/** The branch that the person is on, if any. */
export const branchOf = async (repo: string) => (await git(["-C", repo, "branch", "--show-current"])).trim() || undefined;

/** The person's last commit. */
export const headOf = async (repo: string) => (await git(["-C", repo, "rev-parse", "HEAD"])).trim();

/** How many files in the person's own checkout have changes that no copy gets, because they are not committed. */
export const countUncommitted = async (repo: string) => (await git(["-C", repo, "status", "--porcelain"])).split("\n").filter(Boolean).length;

const isClean = async (workspace: Workspace) => (await safeGit(workspace, ["status", "--porcelain", "--ignore-submodules=dirty"])) === "";
const lastCommit = async (workspace: Workspace) => (await safeGit(workspace, ["rev-parse", "HEAD"])).trim();

/** Moves a copy on to the person's last commit, if everything in it is part of that already. Returns whether that brought something new. */
export async function catchUp(workspace: Workspace, repo: string): Promise<boolean> {
  const last = await headOf(repo);
  const head = await lastCommit(workspace);
  if (!(await isClean(workspace)) || (await safeGit(workspace, ["merge-base", head, last])).trim() !== head) return false;
  if (head !== last) await safeGit(workspace, ["merge", "--ff-only", "--quiet", last]);
  // From here on, its changes are what comes after this.
  workspace.base = last;
  return head !== last;
}

/** Where the work in a copy also is, and so what would be lost without the copy. */
export async function standing(workspace: Workspace): Promise<"only here" | "on its branch" | "merged" | "no changes"> {
  if (!(await isClean(workspace))) return "only here";
  const head = await lastCommit(workspace);
  if (head === workspace.base) return "no changes";
  const branches = await safeGit(workspace, ["for-each-ref", "--format=%(refname:short)", "--contains", head, "refs/heads", "refs/remotes"]);
  return branches.split(/\r?\n/).some((name) => name !== "" && name !== workspace.branch) ? "merged" : "on its branch";
}

/** Deletes a copy. Its branch goes too, unless that holds work that is nowhere else. */
export async function removeWorkspace(workspace: Workspace, keepBranch: boolean): Promise<void> {
  const { commonDir, path, branch } = workspace;
  await git(["--git-dir", commonDir, ...noPrograms, "worktree", "remove", "--force", path]);
  for (const place of Object.values(packagesOf(workspace))) await rm(place, { recursive: true, force: true });
  if (!keepBranch) await git(["--git-dir", commonDir, "branch", "--quiet", "-D", branch]);
}

/** Brings an agent's branch into the branch that the person is on. If that doesn't work, everything stays as it was. */
export async function mergeBranch(repo: string, { branch }: Workspace): Promise<void> {
  const inRepo = (...args: string[]) => git(["-C", repo, ...noPrograms, ...args]);
  const isMerging = () => inRepo("rev-parse", "--quiet", "--verify", "MERGE_HEAD").then(() => true, () => false);
  if (await isMerging()) throw new Error("You are in the middle of a merge already. Finish that one first.");
  try {
    // The changes can hold hooks, and those must not run before the person had a chance to look.
    await inRepo("merge", "--quiet", "--no-edit", branch);
  } catch (error) {
    if (!(await isMerging())) throw error;
    const clash = (await inRepo("diff", "--name-only", "--diff-filter=U", "-z")).split("\0").filter(Boolean);
    await inRepo("merge", "--abort");
    if (clash.length === 0) throw error;
    throw new Error(`Nothing was merged, because your branch now has other changes in the same place: ${clash.join(", ")}.`);
  }
}

/** Commits the agent's changes to its branch. Returns false when there is nothing to commit. */
export async function keepChanges(workspace: Workspace, message: string): Promise<boolean> {
  await safeGit(workspace, ["add", "--all"]);
  if ((await safeGit(workspace, ["diff", "--cached", "--name-only", "--ignore-submodules=dirty", "HEAD"])) === "") return false;
  // The user's hooks would run the agent's code with the user's rights, so they are left out.
  await safeGit(workspace, ["-c", "commit.gpgSign=false", "commit", "--quiet", "--no-verify", "--message", message]);
  return true;
}
