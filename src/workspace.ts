import { randomBytes } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { addParts, beginFolder, bringInto, filesIn, gitIn, plainNameOf, projectAt, stage, takeFolder, type Project } from "./folder.ts";
import type { Gate } from "./gate.ts";
import { git, namesIn, noPrograms, succeeds } from "./git.ts";
import type { Packages } from "./types.ts";

export interface Workspace {
  path: string;
  branch: string;
  /** The commit the agent started from. */
  base: string;
  /** Git's data for this copy. */
  gitDir: string;
  /** Git's data for the whole repo, which the copy shares with the user's own checkout. For a folder that Git doesn't keep, our store. */
  commonDir: string;
  /** Which parts of a folder that Git doesn't keep are in the copy. "." is all of it, and none means that it is too big. */
  parts?: string[];
  /** Files in there that stay out of the copy, because they can hold a key or are very big. */
  left?: string[];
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

/** Where a copy begins, if not with what the person has: with another agent's snapshot. */
export type Start = Pick<Workspace, "parts" | "left"> & { commit: string };

/** Gives an agent its own Git worktree and branch, outside the person's folder. */
export async function createWorkspace(repo: string, id: string, root: string, snapshot?: Start): Promise<Workspace> {
  const { top, store } = await projectAt(repo);
  const from = snapshot ?? (store ? await beginFolder({ top, store }) : undefined);
  const branch = `teletraan/${id}`;
  const path = join(root, plainNameOf(top), id);
  await mkdir(dirname(path), { recursive: true });
  // The branch can be there already if Git gave up halfway. To track another one, Git would write in the repo's settings,
  // and only one agent at a time can do that.
  const add = [...(store ? ["--git-dir", store] : ["-C", top]), ...(from ? noPrograms : []), "worktree", "add", "--no-track", "-B", branch, path];
  // What an agent wrote must not choose where Git LFS connects to.
  if (from) await git([...add, from.commit], { GIT_LFS_SKIP_SMUDGE: "1" });
  else await git(add);
  const facts = await git(["-C", path, "rev-parse", "HEAD", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
  const [base, gitDir, commonDir] = facts.trim().split(/\r?\n/) as [string, string, string];
  return { path, branch, base, gitDir: resolve(gitDir), commonDir: resolve(commonDir), ...(store && { parts: from!.parts, left: from!.left }) };
}

/** Runs Git on a copy without trusting what the agent left there. */
const safeGit = ({ gitDir, path }: Workspace, args: string[], env?: NodeJS.ProcessEnv) =>
  git(["--git-dir", gitDir, "--work-tree", path, ...noPrograms, ...args], env);

/** Has an index hold the copy as it is now, new files included. */
async function addEverything(workspace: Workspace, index = join(workspace.gitDir, "index")): Promise<void> {
  if (!workspace.parts) return void (await safeGit(workspace, ["add", "--all"], { GIT_INDEX_FILE: index }));
  // Agents make repos of their own in there, such as for a new project, and Git would not look into those.
  const copy = { top: workspace.path, store: workspace.gitDir };
  // What the person has stays in, also if the agent has Git ignore it from now on.
  const known = namesIn(await safeGit(workspace, ["ls-files", "-z"], { GIT_INDEX_FILE: index }));
  await stage(copy, index, [...new Set([...known, ...(await filesIn(copy))])]);
}

/** Lets Git see the copy as it is now, and leaves the copy's own index alone. */
async function withEverything<T>(workspace: Workspace, use: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const index = join(workspace.gitDir, `teletraan-${randomBytes(4).toString("hex")}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    // Git needs the time of its index to notice a file that changed within a second of its last look.
    await cp(join(workspace.gitDir, "index"), index, { preserveTimestamps: true });
    await addEverything(workspace, index);
    return await use(env);
  } finally {
    await rm(index, { force: true });
  }
}

const changedSince = (workspace: Workspace, commit: string, ...options: string[]) =>
  withEverything(workspace, (env) => safeGit(workspace, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", commit, ...options], env));
/** Everything the agent changed since it started. */
const diff = (workspace: Workspace, ...options: string[]) => changedSince(workspace, workspace.base, ...options);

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

/** The folder that a copy of this one is made of: the top of the repo, or the folder itself. */
export const topOf = async (folder: string) => (await projectAt(folder)).top;

/** Whether Git keeps this folder for the person. If not, we do. */
export const isRepo = async (folder: string) => (await projectAt(folder)).store === undefined;

/** Where Git keeps the data of the repo that this folder is in. The same for the repo and all copies of it. */
export async function commonDirOf(repo: string): Promise<string> {
  const { store } = await projectAt(repo);
  return store ?? resolve((await git(["-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"])).trim());
}

/** The branch that the person is on, if any. */
export const branchOf = async (repo: string) => ((await isRepo(repo)) ? (await git(["-C", repo, "branch", "--show-current"])).trim() || undefined : undefined);

/** The person's last commit. */
export const headOf = async (repo: string) => (await git(["-C", repo, "rev-parse", "HEAD"])).trim();

/** How many files in the person's own checkout have changes that no copy gets, because they are not committed. */
export const countUncommitted = async (repo: string) => ((await isRepo(repo)) ? (await git(["-C", repo, "status", "--porcelain"])).split("\n").filter(Boolean).length : 0);

const isClean = async (workspace: Workspace) => (workspace.parts ? await changedSince(workspace, "HEAD") : await safeGit(workspace, ["status", "--porcelain", "--ignore-submodules=dirty"])) === "";
const lastCommit = async (workspace: Workspace) => (await safeGit(workspace, ["rev-parse", "HEAD"])).trim();

/** Moves a copy on to what the person has now, if everything in it is part of that already. Returns whether that brought something new. */
export async function catchUp(workspace: Workspace, repo: string): Promise<boolean> {
  const { top, store } = await projectAt(repo);
  if (!(await isClean(workspace))) return false;
  const head = await lastCommit(workspace);
  const holdsIt = async (commit: string) => (await safeGit(workspace, ["merge-base", head, commit])).trim() === head;
  if (store && !(await holdsIt("refs/heads/folder"))) return false;
  const now = store ? await takeFolder({ top, store }, workspace.parts!, head) : { commit: await headOf(repo), left: undefined };
  if (!store && !(await holdsIt(now.commit))) return false;
  const isSame = head === now.commit || (await safeGit(workspace, ["diff", "--name-only", head, now.commit])) === "";
  if (head !== now.commit) await safeGit(workspace, ["merge", "--ff-only", "--quiet", now.commit]);
  // From here on, its changes are what comes after this.
  Object.assign(workspace, { base: now.commit, ...(store && { left: now.left }) });
  return !isSame;
}

/**
 * Takes more of the person's folder into a copy. The agent must not be at work, because it could lead us astray with a
 * link. Returns what stayed out.
 */
export async function takeIn(workspace: Workspace, repo: string, parts: string[]): Promise<string[]> {
  const { top, store } = await projectAt(repo);
  const { commit, left } = await addParts({ top, store: store! }, workspace.base, parts);
  await safeGit(workspace, ["merge", "--quiet", "--no-edit", commit]);
  Object.assign(workspace, { base: commit, parts: [...new Set([...workspace.parts!, ...parts])], left: [...new Set([...(workspace.left ?? []), ...left])] });
  return left;
}

/** Where the work in a copy also is, and so what would be lost without the copy. */
export async function standing(workspace: Workspace): Promise<"only here" | "on its branch" | "merged" | "taken back" | "no changes"> {
  if (!(await isClean(workspace))) return "only here";
  const head = await lastCommit(workspace);
  if (head === workspace.base) return "no changes";
  const branches = await safeGit(workspace, ["for-each-ref", "--format=%(refname:short)", "--contains", head, "refs/heads", "refs/remotes"]);
  if (!branches.split(/\r?\n/).some((name) => name !== "" && name !== workspace.branch)) return "on its branch";
  return (await mergesIn(workspace.commonDir)).findLast(({ branch }) => branch === workspace.branch)?.undone ? "taken back" : "merged";
}

/** Deletes a copy. Its branch goes too, unless that holds work that is nowhere else. */
export async function removeWorkspace(workspace: Workspace, keepBranch: boolean): Promise<void> {
  const { commonDir, path, branch } = workspace;
  await git(["--git-dir", commonDir, ...noPrograms, "worktree", "remove", "--force", path]);
  for (const place of Object.values(packagesOf(workspace))) await rm(place, { recursive: true, force: true });
  if (!keepBranch) await git(["--git-dir", commonDir, "branch", "--quiet", "-D", branch]);
}

/** A name for commits, if the person has not told Git theirs. Without one, Git makes no commit. */
async function signedBy(run: (...args: string[]) => Promise<string>): Promise<NodeJS.ProcessEnv> {
  if (await succeeds(run("var", "GIT_COMMITTER_IDENT"))) return {};
  const { username } = userInfo();
  const email = `${username}@localhost`;
  return { GIT_AUTHOR_NAME: username, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: username, GIT_COMMITTER_EMAIL: email };
}

/** Merges a commit into the branch that the person is on. If that doesn't work, everything stays as it was. */
async function mergeInto(repo: string, commit: string): Promise<void> {
  // The changes can hold hooks, and those must not run before the person had a chance to look.
  const inRepo = (...args: string[]) => git(["-C", repo, ...noPrograms, ...args]);
  const isMerging = () => succeeds(inRepo("rev-parse", "--quiet", "--verify", "MERGE_HEAD"));
  if (await isMerging()) throw new Error("You are in the middle of a merge already. Finish that one first.");
  try {
    await git(["-C", repo, ...noPrograms, "merge", "--quiet", "--no-edit", commit], await signedBy(inRepo));
  } catch (error) {
    if (!(await isMerging())) throw error;
    const clash = (await inRepo("diff", "--name-only", "--diff-filter=U", "-z")).split("\0").filter(Boolean);
    await inRepo("merge", "--abort");
    if (clash.length === 0) throw error;
    throw new Error(`Nothing was merged, because your branch now has other changes in the same place: ${clash.join(", ")}.`);
  }
}

/** One merge, which the person can take back. */
interface Merge {
  /** Whose work it was, and what that was about. */
  branch: string;
  title: string;
  /** What the person had right before and right after it. */
  before: string;
  after: string;
  /** What took it back, if something did. */
  undone?: string;
}
const mergesFile = (commonDir: string) => join(commonDir, "teletraan", "merges.json");
/** The last merges into a folder with this Git data, oldest first. */
const mergesIn = (commonDir: string): Promise<Merge[]> => readFile(mergesFile(commonDir), "utf8").then(JSON.parse).catch(() => []);
async function noteMerges(commonDir: string, merges: Merge[]): Promise<void> {
  await mkdir(dirname(mergesFile(commonDir)), { recursive: true });
  await writeFile(mergesFile(commonDir), JSON.stringify(merges.slice(-20), null, 2));
}

/** Brings a commit into what the person has. */
async function bring(repo: string, commit: string): Promise<Pick<Merge, "before" | "after">> {
  const { top, store } = await projectAt(repo);
  if (store) return bringInto({ top, store }, commit);
  const before = await headOf(repo);
  await mergeInto(repo, commit);
  return { before, after: await headOf(repo) };
}

/** Makes a commit that turns one version into another one, whatever else happened since. */
async function turn(project: Project, from: string, to: string, message: string): Promise<string> {
  const name = await signedBy((...args) => gitIn(project, args));
  return (await gitIn(project, ["commit-tree", `${to}^{tree}`, "-p", from, "-m", message], name)).trim();
}

/** Brings an agent's work into the person's folder, or into the branch that they are on. Also if they took it back before. */
export async function mergeBranch(repo: string, workspace: Workspace, title = workspace.branch): Promise<void> {
  const { branch, commonDir } = workspace;
  const merges = await mergesIn(commonDir);
  const last = (await standing(workspace)) === "taken back" ? merges.findLast((merge) => merge.branch === branch) : undefined;
  const merge = await bring(repo, last ? await turn(await projectAt(repo), last.undone!, last.after, title) : `refs/heads/${branch}`);
  await noteMerges(commonDir, [...merges.filter((merge) => merge !== last), { branch, title, ...merge }]);
}

/** The last merge here that is still in place. */
export async function lastMerge(repo: string): Promise<Pick<Merge, "branch" | "title"> | undefined> {
  const last = (await mergesIn(await commonDirOf(repo))).findLast(({ undone }) => !undone);
  // On another branch, there is nothing of it to take back.
  return last && (await succeeds(gitIn(await projectAt(repo), ["merge-base", "--is-ancestor", last.after, "HEAD"]))) ? last : undefined;
}

/** Takes back the last merge. What the person did since then stays. Returns what it was about. */
export async function undoMerge(repo: string): Promise<string> {
  const last = await lastMerge(repo);
  if (!last) throw new Error("Nothing that Teletraan I merged here is left to take back.");
  const commonDir = await commonDirOf(repo);
  const merges = await mergesIn(commonDir);
  const merge = merges.findLast(({ undone }) => !undone)!;
  merge.undone = await turn(await projectAt(repo), merge.after, merge.before, `Undo: ${merge.title}`);
  await bring(repo, merge.undone);
  await noteMerges(commonDir, merges);
  return merge.title;
}

/** Commits the agent's changes to its branch. Returns false when there is nothing to commit. */
export async function keepChanges(workspace: Workspace, message: string): Promise<boolean> {
  await addEverything(workspace);
  if ((await safeGit(workspace, ["diff", "--cached", "--name-only", "--ignore-submodules=dirty", "HEAD"])) === "") return false;
  const name = await signedBy((...args) => safeGit(workspace, args));
  // The user's hooks would run the agent's code with the user's rights, so they are left out.
  await safeGit(workspace, ["-c", "commit.gpgSign=false", "commit", "--quiet", "--no-verify", "--message", message], name);
  return true;
}
