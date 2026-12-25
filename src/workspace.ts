import { randomBytes } from "node:crypto";
import { appendFile, cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { short } from "./briefing.ts";
import { bringInto, inTheWay, isKept, mend, misplaced, wasCutOffIn, type Rights } from "./bring.ts";
import { addLeft, everyStore, filesIn, forAll, gitIn, holdsHome, ignoredIn, isOfAgent, nothingLeft, otherLetters, plainNameOf, projectAt, storeOf, storesOf, type LeftOut, type Plain, type Project } from "./folder.ts";
import type { Gate } from "./gate.ts";
import { asNames, git, GitError, namesIn, noPrograms, succeeds } from "./git.ts";
import { realTarget } from "./reach.ts";
import { addParts, alone, beginFolder, forget, inTurn, own, stage, takeFolder, tipOf, writeWhole } from "./store.ts";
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
  /** What is in there and stays out of the copy. */
  left?: LeftOut;
  /** All of the folder was in the copy once. Since then, it became too big for that. */
  outgrown?: boolean;
}

/** What an agent's commands need besides its copy. It is next to the copy, and goes with it. */
const packagesOf = ({ path }: Workspace) => ({ folder: `${path}.packages`, notes: `${path}.notes`, certificates: `${path}.pem` });
/** Where the pictures go that an agent takes for the person. Its commands can't change them there. */
export const placeForPictures = ({ path }: Workspace): string => `${path}.pictures`;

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
export type Start = Pick<Workspace, "parts" | "left" | "outgrown"> & {
  commit: string;
  /** Our own Git data, if the folder is a plain one. */
  store?: string;
};
/** The same start for another agent. */
export const startAt = (commit: string, { parts, left, outgrown, commonDir }: Workspace): Start => ({ commit, parts, left, outgrown, store: parts && commonDir });

/** Gives an agent its own Git worktree and branch, outside the person's folder. */
export async function createWorkspace(repo: string, id: string, root: string, start?: Start): Promise<Workspace> {
  const { top, store } = await projectAt(repo);
  if (store) await mendStores(top);
  const from: Start | undefined = start ?? (store ? await beginFolder({ top, store }, id) : undefined);
  const branch = `teletraan/${id}`;
  const path = join(root, plainNameOf(top), id);
  await mkdir(dirname(path), { recursive: true });
  // The branch can be there already if Git gave up halfway. To track another one, Git would write in the repo's settings,
  // and only one agent at a time can do that.
  const add = [...(from?.store ? ["--git-dir", from.store] : ["-C", top]), ...noPrograms, "worktree", "add", "--no-track", "-B", branch, path];
  // What an agent wrote must not choose where Git LFS connects to.
  if (from) await git([...add, from.commit], { GIT_LFS_SKIP_SMUDGE: "1" });
  else await git(add);
  const facts = await git(["-C", path, "rev-parse", "HEAD", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
  const [base, gitDir, commonDir] = facts.trim().split(/\r?\n/) as [string, string, string];
  return { path, branch, base, gitDir: realTarget(resolve(gitDir)), commonDir: realTarget(resolve(commonDir)), ...(from?.store && { parts: from.parts, left: from.left, outgrown: from.outgrown }) };
}

/** What a copy was made of. Stays the same if the person has Git keep their folder from now on. */
const projectOf = async ({ parts, commonDir }: Workspace, repo: string): Promise<Project> => (parts ? { top: resolve(repo), store: commonDir } : { top: await topOf(repo) });

/** Runs Git on a copy without trusting what the agent left there. */
const safeGit = ({ gitDir, path }: Workspace, args: string[], env?: NodeJS.ProcessEnv) =>
  git(["--git-dir", gitDir, "--work-tree", path, ...noPrograms, ...args], env);

/** Has an index hold the copy as it is now, new files included. */
async function addEverything(workspace: Workspace, index = join(workspace.gitDir, "index")): Promise<void> {
  if (!workspace.parts) return void (await safeGit(workspace, ["add", "--all"], { GIT_INDEX_FILE: index }));
  // Agents make repos of their own in there, such as for a new project, and Git would not look into those.
  const copy = copyIn(workspace);
  const { files } = await filesIn(copy);
  // What the person has stays in, also if the agent has Git ignore it from now on.
  const known = namesIn(await safeGit(workspace, ["ls-files", "-z"], { GIT_INDEX_FILE: index }));
  const newNameOf = otherLetters(workspace.path, files);
  const hasNewName = await forAll(known, 64, async (name) => (await newNameOf(name)) !== undefined);
  await forget(copy, index, known.filter((_, index) => hasNewName[index]));
  await stage(copy, index, [...new Set([...known.filter((_, index) => !hasNewName[index]), ...files])]);
}
const copyIn = ({ path, gitDir }: Workspace): Plain => ({ top: path, store: gitDir });

/** What a .gitignore in a copy of a plain folder keeps out of the changes. In a repo, the person knows about theirs. */
export async function ignoredBy(workspace: Workspace): Promise<string[]> {
  if (!workspace.parts) return [];
  const copy = copyIn(workspace);
  return ignoredIn(copy, (await filesIn(copy)).ruled);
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

/** Files that bring something to life which no sandbox holds, and what to know about them. A plain folder can hold many projects, or a home folder. */
const lively: [files: RegExp, why: string][] = [
  [/(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|pyproject\.toml|requirements[^/]*\.txt|(uv|poetry)\.lock|Cargo\.(toml|lock)|go\.mod|Gemfile(\.lock)?)$/,
    "That is where new packages come in, and they run with your own rights once you install them."],
  [/(^|\/)(\.github\/(workflows|actions)\/|\.circleci\/|(\.gitlab-ci\.yml|(azure|bitbucket)-pipelines\.yml|Jenkinsfile)$)/, "Once you push, that runs with the keys of your project."],
  [/(^|\/)(\.(husky|githooks)\/|(\.?lefthook\.ya?ml|\.pre-commit-config\.yaml)$)/, "Git runs that with your own rights, such as when you commit."],
  [/(^|\/)(\.((bash|zsh|ksh|csh|tcsh)rc|profile|bash_(profile|login|logout|aliases)|z(shenv|profile|login|logout)|x(profile|initrc|session)|gitconfig)|autorun\.inf|(windows)?powershell\/[^/]*profile\.ps1|\.ssh\/(config|rc|authorized_keys))$|(^|\/)(\.config\/(autostart|systemd|fish|git)|Library\/Launch(Agents|Daemons)|Start Menu\/Programs\/Startup)\//i,
    "Your computer or your own programs read that when they start, so it works with your own rights."],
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

/** What agents would get from now on if this work comes in, because it changes a .gitignore that named it until now. */
async function freedBy(workspace: Workspace, files: string[]): Promise<string[]> {
  const ignored = workspace.left?.ignored ?? [];
  if (ignored.length === 0 || !files.some((file) => basename(file) === ".gitignore")) return [];
  // They are not in the copy, so Git can't see which of them are folders. A name with something in it is one.
  const asked = new Map(ignored.map((name) => [`${name}/x`, name]));
  const { path, gitDir } = workspace;
  const said = await git(["-C", path, "--git-dir", gitDir, "--work-tree", path, ...noPrograms, "-c", "core.excludesFile=", "check-ignore", "-z", "--no-index", "--stdin"], {}, asNames([...asked.keys()])).catch((error) => (error instanceof GitError ? error.said : ""));
  for (const name of namesIn(said)) asked.delete(name);
  return [...asked.values()];
}

/**
 * Files that hold almost nothing of what the person had in them. Weaker AIs write a page anew when they should add a line,
 * and then say that they added it.
 */
async function rewritten(workspace: Workspace): Promise<string[]> {
  const many = (await changeCounts(workspace)).filter(({ added = 0, removed = 0 }) => added > 0 && removed >= 3).slice(0, 50);
  const isAnew = await forAll(many, 8, async ({ file, removed }) => {
    const old = await safeGit(workspace, ["cat-file", "blob", `${workspace.base}:${file}`]).catch(() => "");
    const lines = old.split("\n").length - (old.endsWith("\n") ? 1 : 0);
    return removed! >= lines * 0.8;
  });
  return many.flatMap(({ file }, index) => (isAnew[index] ? [file] : []));
}

/** What to look at before the person merges these changes of an agent. */
export async function adviceFor(workspace: Workspace, files: string[]): Promise<string | undefined> {
  const freed = await freedBy(workspace, files);
  const anew = await rewritten(workspace);
  const gone = anew.length > 0 && `Look at ${short(anew)} before you merge. Almost nothing of what was in there is left.`;
  const more = freed.length > 0 && `Look at .gitignore before you merge. It doesn't name this any more, so agents get it from then on: ${short(freed)}`;
  return [gone, adviceOn(files), more].filter(Boolean).join("\n") || undefined;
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
  return store ?? realTarget(resolve((await git(["-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"])).trim()));
}

/** Every place where Git data about this folder can be. It can have been a plain one before, and agents of a big one have a store each. */
export const commonDirsOf = async (repo: string): Promise<string[]> => [...new Set([await commonDirOf(repo), ...(await storesOf(repo))])];

/** The branch that the person is on, if any. */
export const branchOf = async (repo: string) => ((await isRepo(repo)) ? (await git(["-C", repo, "branch", "--show-current"])).trim() || undefined : undefined);

/** The person's last commit. */
export const headOf = async (repo: string) => (await git(["-C", repo, "rev-parse", "HEAD"])).trim();

/** How many files in the person's own checkout have changes that no copy gets, because they are not committed. */
export const countUncommitted = async (repo: string) => ((await isRepo(repo)) ? (await git(["-C", repo, "status", "--porcelain"])).split("\n").filter(Boolean).length : 0);

const isClean = async (workspace: Workspace) => (workspace.parts ? await changedSince(workspace, "HEAD", "--name-only") : await safeGit(workspace, ["status", "--porcelain", "--ignore-submodules=dirty"])) === "";
const lastCommit = async (workspace: Workspace) => (await safeGit(workspace, ["rev-parse", "HEAD"])).trim();

/** What a copy got when it moved on. */
export interface News {
  /** Whether anything in it is different now. */
  moved: boolean;
  /** Work of this agent that the person took back since, as the versions before and after it. */
  takenBack: Pick<Merge, "before" | "after">[];
  /** Whether other work of this agent is still in there. */
  hasMore: boolean;
}

/** Moves a copy on to what the person has now, if everything in it is part of that already. */
export async function catchUp(workspace: Workspace, repo: string): Promise<News> {
  const stays: News = { moved: false, takenBack: [], hasMore: false };
  const { top, store } = await projectOf(workspace, repo);
  if (!(await isClean(workspace))) return stays;
  const head = await lastCommit(workspace);
  const holds = (commit: string, older: string) => succeeds(safeGit(workspace, ["merge-base", "--is-ancestor", older, commit]));
  if (store && !(await holds(own, head))) return stays;
  if (store) await mendStores(top);
  // One that was too big can fit again, such as once what a build made is gone.
  const mayFit = workspace.outgrown && !holdsHome(top);
  const now = store ? await takeFolder({ top, store }, [...(mayFit ? [["."]] : []), workspace.parts!], head) : { commit: await headOf(repo) };
  if (!store && !(await holds(now.commit, head))) return stays;
  const isSame = head === now.commit || (await safeGit(workspace, ["diff", "--name-only", head, now.commit])) === "";
  if (head !== now.commit) await safeGit(workspace, ["merge", "--ff-only", "--quiet", now.commit]);
  // From here on, its changes are what comes after this.
  workspace.base = now.commit;
  if ("parts" in now) {
    const isWhole = now.parts.includes(".");
    Object.assign(workspace, { left: now.left, parts: isWhole ? ["."] : workspace.parts!.filter((part) => part !== "."), outgrown: isWhole ? undefined : now.tooBig ? true : workspace.outgrown });
  }
  const its = await itsMerges(workspace, repo);
  const back = await forAll(its, 4, async (merge) => (!merge.undone || (await holds(head, merge.undone)) ? [] : [merge]));
  return { moved: !isSame, takenBack: back.flat(), hasMore: its.some(({ undone }) => !undone) };
}

/**
 * Takes more of the person's folder into a copy. The agent must not be at work, because it could lead us astray with a
 * link. Returns what stayed out.
 */
export async function takeIn(workspace: Workspace, repo: string, parts: string[]): Promise<LeftOut> {
  const project = { top: resolve(repo), store: workspace.commonDir };
  // Its last work can be in the folder already. Then this comes after it, or the next merge would bring that once more.
  const base = (await safeGit(workspace, ["merge-base", "HEAD", (await tipOf(project))!])).trim();
  const { commit, left } = await addParts(project, base, parts);
  try {
    await safeGit(workspace, ["merge", "--quiet", "--no-edit", commit]);
  } catch (error) {
    // Or Git would wait for someone who sorts that out.
    await safeGit(workspace, ["merge", "--abort"]).catch(() => {});
    throw error;
  }
  Object.assign(workspace, { base: commit, parts: [...new Set([...workspace.parts!, ...parts])], left: addLeft(workspace.left ?? nothingLeft, left) });
  return left;
}

/**
 * Where the work in a copy of this folder also is, and so what would be lost without the copy. It is merged if the branch
 * that the person is on has it. If only another one of theirs has it, it is elsewhere.
 */
export async function standing(workspace: Workspace, repo: string): Promise<"only here" | "on its branch" | "elsewhere" | "merged" | "taken back" | "no changes"> {
  if (!(await isClean(workspace))) return "only here";
  const head = await lastCommit(workspace);
  const isBack = takenBackOf(await itsMerges(workspace, repo)).length > 0;
  if (head === workspace.base) return isBack ? "taken back" : "no changes";
  const branches = (await safeGit(workspace, ["for-each-ref", "--format=%(refname)", "--contains", head, "refs/heads", "refs/remotes"])).split(/\r?\n/).filter(Boolean);
  // Nobody looks for a branch where there is no repo.
  if (workspace.parts) return !branches.includes(own) ? "only here" : isBack ? "taken back" : "merged";
  if (await succeeds(git(["-C", repo, ...noPrograms, "merge-base", "--is-ancestor", head, "HEAD"]))) return isBack ? "taken back" : "merged";
  // Another agent can have started from it, and its branch can go at any time. The person can have pushed this branch as it is, too.
  return branches.some((name) => !/^refs\/(heads|remotes\/[^/]+)\/teletraan\//.test(name)) ? "elsewhere" : "on its branch";
}

/** Deletes a copy. Its branch goes too, unless that holds work that is nowhere else. */
export async function removeWorkspace(workspace: Workspace, keepBranch: boolean): Promise<void> {
  const { commonDir, path, branch } = workspace;
  await git(["--git-dir", commonDir, ...noPrograms, "worktree", "remove", "--force", path]);
  for (const place of [...Object.values(packagesOf(workspace)), placeForPictures(workspace)]) await rm(place, { recursive: true, force: true });
  if (!keepBranch) await git(["--git-dir", commonDir, ...noPrograms, "branch", "--quiet", "-D", branch]);
  // Nobody needs the store of an agent once it has no copy, nothing to take back, and nothing that could not be put back.
  const isInUse = !isOfAgent(commonDir) || (await readdir(commonDir).catch(() => [])).some(isKept) || (await readdir(join(commonDir, "worktrees")).catch(() => [])).length > 0 || (await mergesIn(commonDir)).length > 0;
  if (!isInUse) await rm(commonDir, { recursive: true, force: true, maxRetries: 3 });
}

/** A name for commits, if the person has not told Git theirs. Without one, Git makes no commit. */
async function signedBy(run: (...args: string[]) => Promise<string>): Promise<NodeJS.ProcessEnv> {
  if (await succeeds(run("var", "GIT_COMMITTER_IDENT"))) return {};
  // Not every system knows a name for the account, such as a container.
  const username = await Promise.resolve().then(() => userInfo().username).catch(() => "teletraan");
  const email = `${username}@localhost`;
  return { GIT_AUTHOR_NAME: username, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: username, GIT_COMMITTER_EMAIL: email };
}

/** Says no to a commit that Git would merge, although something would be lost or end up in the wrong place. */
async function check(top: string, commit: string): Promise<void> {
  const inRepo = (...args: string[]) => git(["-C", top, ...noPrograms, ...args]);
  const base = (await inRepo("merge-base", "HEAD", commit)).trim();
  const named = async (state: string) => namesIn(await inRepo("diff", "--name-only", "--no-renames", "-z", `--diff-filter=${state}`, base, commit));
  const [comes, goes] = [await named("A"), new Set(await named("D"))];
  const wrong = await misplaced(top, comes);
  if (wrong.length > 0) throw new Error(`Nothing was merged, because the work has files in a place that is for Teletraan I or for Git, or that leads somewhere else: ${short(wrong)}.`);
  const found = await forAll(comes, 16, async (name) => {
    const inWay = await inTheWay(top, name, goes);
    const about = inWay.length === 0 ? await lstat(join(top, name)).catch(() => undefined) : undefined;
    if (!about?.isFile()) return about?.isSymbolicLink() ? [name] : inWay;
    const [there, then] = await Promise.all([inRepo("hash-object", "--", name), inRepo("rev-parse", `${commit}:${name}`)]);
    return there === then ? [] : [name];
  });
  // Git writes over files that a .gitignore names, as if they could always be made again. For all others, it says itself that they are in the way.
  const ignored = namesIn(await git(["-C", top, ...noPrograms, "check-ignore", "-z", "--stdin"], {}, asNames(found.flat())).catch((error) => (error instanceof GitError ? error.said : "")));
  if (ignored.length > 0) throw new Error(`Nothing was merged, because you already have files there that Git ignores, and no agent saw them: ${ignored.join(", ")}`);
}

/** Merges a commit into the branch that the person is on. If that doesn't work, everything stays as it was. */
async function mergeInto(top: string, commit: string): Promise<void> {
  // The changes can hold hooks, and those must not run before the person had a chance to look.
  const inRepo = (...args: string[]) => git(["-C", top, ...noPrograms, ...args]);
  const isMerging = () => succeeds(inRepo("rev-parse", "--quiet", "--verify", "MERGE_HEAD"));
  if (await isMerging()) throw new Error("You are in the middle of a merge already. Finish that one first.");
  await check(top, commit);
  try {
    await git(["-C", top, ...noPrograms, "merge", "--quiet", "--no-edit", commit], await signedBy(inRepo));
  } catch (error) {
    if (!(await isMerging())) throw error;
    const clash = namesIn(await inRepo("diff", "--name-only", "--diff-filter=U", "-z"));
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
  /** When it was, in milliseconds. */
  at?: number;
  /** What took it back, if something did. In a repo, that can be on one branch and not on another. */
  undone?: string[];
  /** What came in after that from the same agent. Where the person has one of these, this one doesn't come back in. */
  replacedBy?: string[];
  /** Who could read what this took away, for when it comes back. */
  rights?: Rights;
}
const mergesFile = (commonDir: string) => join(commonDir, "teletraan", "merges.json");
/** The last merges into a folder with this Git data, oldest first. */
const mergesIn = (commonDir: string): Promise<Merge[]> => readFile(mergesFile(commonDir), "utf8").then(JSON.parse).catch(() => []);
/** Changes that list as it is at this moment. Another window can have added something. */
async function noteMerges(commonDir: string, change: (merges: Merge[]) => Merge[]): Promise<void> {
  const merges = change(await mergesIn(commonDir));
  const branches = new Set((await git(["--git-dir", commonDir, "for-each-ref", "--format=%(refname)", "refs/heads/teletraan"])).split(/\r?\n/));
  // What the person took back can come back in for as long as the agent's branch is there.
  const canComeBack = ({ undone, replacedBy, branch }: Merge) => undone && !replacedBy && branches.has(`refs/heads/${branch}`);
  await mkdir(dirname(mergesFile(commonDir)), { recursive: true });
  await writeWhole(mergesFile(commonDir), JSON.stringify(merges.filter((merge, index) => index >= merges.length - 20 || canComeBack(merge)), null, 2));
}

/** A merge that is part of what the person has now, what took it back there, if something did, and whether something newer came after that. */
type Present = Omit<Merge, "undone" | "replacedBy"> & { undone?: string; isReplaced: boolean };
/** Those of these merges that the branch has that the person is on, oldest first. They can have merged others elsewhere. */
async function presentIn(project: Project, merges: Merge[]): Promise<Present[]> {
  // Where there is no repo, there is only one line of versions.
  const isIn = async (commit: string) => project.store !== undefined || (await succeeds(gitIn(project, ["merge-base", "--is-ancestor", commit, "HEAD"])));
  const those = async (commits: string[]) => (await forAll(commits, 1, async (commit) => ((await isIn(commit)) ? [commit] : []))).flat();
  const found = await forAll(merges, 4, async ({ undone = [], replacedBy = [], ...merge }): Promise<Present[]> =>
    (await isIn(merge.after)) ? [{ ...merge, undone: (await those(undone)).at(-1), isReplaced: (await those(replacedBy)).length > 0 }] : []);
  return found.flat();
}
const itsMerges = async (workspace: Workspace, repo: string): Promise<Present[]> =>
  presentIn(await projectOf(workspace, repo), (await mergesIn(workspace.commonDir)).filter(({ branch }) => branch === workspace.branch));

/** The work of an agent that the person took back and that nothing newer of it came after, oldest first. */
const takenBackOf = (its: Present[]): Present[] => its.slice(its.findLastIndex(({ undone }) => !undone) + 1).filter(({ isReplaced }) => !isReplaced);

/** Brings a commit into what the person has. Returns nothing if that already held all of it. */
async function bring({ top, store }: Project, commit: string, known?: Rights): Promise<Pick<Merge, "before" | "after" | "rights"> | undefined> {
  if (store) {
    const { before, after, files, rights } = await bringInto({ top, store }, commit, known);
    return files.length > 0 ? { before, after, rights } : undefined;
  }
  const before = await headOf(top);
  await mergeInto(top, commit);
  const after = await headOf(top);
  return before === after ? undefined : { before, after };
}

/** Makes a commit that turns one version into another one, whatever else happened since. */
async function turn(project: Project, from: string, to: string, message: string): Promise<string> {
  const name = await signedBy((...args) => gitIn(project, args));
  return (await gitIn(project, ["commit-tree", `${to}^{tree}`, "-p", from, "-m", message], name)).trim();
}

/** Merges into a folder happen one after the other. Someone can press the button twice, or in two windows. */
async function inTurnAt<T>(repo: string, act: () => Promise<T>): Promise<T> {
  const { top, store } = await projectAt(repo);
  const lock = store ? `${storeOf(top)}.merge` : join(dirname(mergesFile(await commonDirOf(repo))), "merge.lock");
  return inTurn(`merge ${realTarget(top)}`, () => alone(lock, async () => (await mendStores(repo), act())));
}

const newsFile = (repo: string) => `${storeOf(resolve(repo))}.news`;
/** Puts a folder back as it was if a merge into it was cut off, such as by a power cut. What the person should know about that waits for them. */
async function mendStores(repo: string, more: string[] = []): Promise<void> {
  const top = resolve(repo);
  const said = await Promise.all([...new Set([...(await storesOf(top)), ...more])].map((store) => mend({ top, store })));
  for (const about of said.filter(Boolean)) await appendFile(newsFile(repo), `${about}\n`);
}
/** What the person should know about a merge that was cut off. They hear it once. */
export async function newsOf(repo: string): Promise<string | undefined> {
  // Two windows can ask at the same moment.
  const taken = `${newsFile(repo)}.${randomBytes(4).toString("hex")}`;
  if (!(await succeeds(rename(newsFile(repo), taken)))) return undefined;
  const said = await readFile(taken, "utf8");
  await rm(taken, { force: true });
  return said.trim() || undefined;
}
/** Does that when a folder is opened, also if it has another name since then, and tells about it if there still is somebody to tell. */
export async function mendFolder(repo: string, isWanted = () => true): Promise<string | undefined> {
  const top = resolve(repo);
  const stores = await everyStore();
  const areAbout = await Promise.all(stores.map((store) => wasCutOffIn({ top, store }).catch(() => false)));
  await mendStores(top, stores.filter((_, index) => areAbout[index]));
  return isWanted() ? newsOf(repo) : undefined;
}

/** Brings an agent's work into the person's folder, or into the branch that they are on. Also if they took it back before. Returns whether that changed anything. */
export const mergeBranch = (repo: string, workspace: Workspace, title = workspace.branch): Promise<boolean> =>
  inTurnAt(repo, async () => {
    const { branch, commonDir } = workspace;
    const project = await projectOf(workspace, repo);
    const its = await itsMerges(workspace, repo);
    const back = (await standing(workspace, repo)) === "taken back" ? takenBackOf(its) : [];
    for (const [index, { undone, isReplaced, ...was }] of back.entries()) {
      const again = await turn(project, undone!, was.after, was.title).then((commit) => bring(project, commit)).catch((error: Error) => {
        const isIn = back.slice(0, index).map(({ title }) => title);
        throw isIn.length > 0 ? new Error(`This is back in: ${isIn.join(", ")}\nThis is not: ${was.title}\n${error.message}`) : error;
      });
      const next = { ...was, ...again, at: Date.now() };
      // In a repo, another branch can still have it from the first time.
      const first = (merge: Merge) => (project.store || !again ? [] : [{ ...merge, replacedBy: [...(merge.replacedBy ?? []), next.after] }]);
      await noteMerges(commonDir, (merges) => merges.flatMap((merge) => (merge.after === was.after ? [...first(merge), next] : [merge])));
    }
    if (back.length > 0) return true;
    const merge = await bring(project, `refs/heads/${branch}`);
    const out = new Set(its.filter(({ undone }) => undone).map(({ after }) => after));
    const replaced = (other: Merge) => (merge && out.has(other.after) ? { ...other, replacedBy: [...(other.replacedBy ?? []), merge.after] } : other);
    if (merge) await noteMerges(commonDir, (merges) => [...merges.map(replaced), { branch, title, ...merge, at: Date.now() }]);
    return merge !== undefined;
  });

/** Every place where merges into this folder are noted. */
async function notesOf(repo: string): Promise<{ project: Project; commonDir: string }[]> {
  const now = await commonDirOf(repo);
  return Promise.all((await commonDirsOf(repo)).map(async (commonDir) => ({ commonDir, project: commonDir === now && (await isRepo(repo)) ? { top: await topOf(repo) } : { top: resolve(repo), store: commonDir } })));
}
/** The last merge here that is still in place, and where it is noted. */
async function lastIn(repo: string): Promise<{ merge: Present; project: Project; commonDir: string } | undefined> {
  const found = await Promise.all((await notesOf(repo)).map(async ({ project, commonDir }) => {
    // Two can come in at the same moment. Then the order of the list counts.
    for (const noted of (await mergesIn(commonDir)).reverse().sort((one, other) => (other.at ?? 0) - (one.at ?? 0))) {
      const [merge] = await presentIn(project, [noted]);
      if (merge && !merge.undone) return [{ merge, project, commonDir }];
    }
    return [];
  }));
  return found.flat().sort((one, other) => (one.merge.at ?? 0) - (other.merge.at ?? 0)).at(-1);
}
export const lastMerge = async (repo: string): Promise<Pick<Merge, "branch" | "title" | "at"> | undefined> => (await lastIn(repo))?.merge;

/** Takes back the last merge, if it is the one that the person means. What they did since then stays. Returns what it was about. */
export const undoMerge = (repo: string, branch?: string): Promise<string> =>
  inTurnAt(repo, async () => {
    const last = await lastIn(repo);
    if (!last) throw new Error("Nothing that Teletraan I merged here is left to take back.");
    if (branch && last.merge.branch !== branch) {
      const its = await Promise.all((await notesOf(repo)).map(async ({ project, commonDir }) => presentIn(project, (await mergesIn(commonDir)).filter((merge) => merge.branch === branch))));
      throw new Error(its.flat().some(({ undone }) => !undone) ? `Something else came in after that, so take that back first: ${last.merge.title}` : "Nothing of that agent is in there now, so there is nothing to take back.");
    }
    const { merge, project, commonDir } = last;
    const undone = await turn(project, merge.after, merge.before, `Undo: ${merge.title}`);
    await bring(project, undone, merge.rights);
    await noteMerges(commonDir, (merges) => merges.map((other) => (other.after === merge.after ? { ...other, undone: [...(other.undone ?? []), undone] } : other)));
    return merge.title;
  });

/** Commits the agent's changes to its branch. Returns false when there is nothing to commit. */
export const keepChanges = (workspace: Workspace, message: string): Promise<boolean> =>
  inTurn(`keep ${workspace.gitDir}`, async () => {
    await addEverything(workspace);
    if ((await safeGit(workspace, ["diff", "--cached", "--name-only", "--ignore-submodules=dirty", "HEAD"])) === "") return false;
    const name = await signedBy((...args) => safeGit(workspace, args));
    // The user's hooks would run the agent's code with the user's rights, so they are left out.
    await safeGit(workspace, ["-c", "commit.gpgSign=false", "commit", "--quiet", "--no-verify", "--message", message], name);
    return true;
  });
