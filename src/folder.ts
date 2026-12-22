import { createHash, randomBytes } from "node:crypto";
import { appendFile, cp, lstat, mkdir, open, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { asNames, git, GitError, namesIn, noPrograms, succeeds } from "./git.ts";
import { homeOf, isInside, realTarget } from "./reach.ts";

/**
 * Where the person works: a repo of theirs, or any other folder. For a folder that Git doesn't keep, Teletraan I has a
 * store of its own in the person's home folder. So agents get copies there too, and a merge can be undone. Nothing of
 * it is in the person's folder.
 */
export interface Project {
  /** The top folder of the repo, or the folder itself. */
  top: string;
  /** Our own Git data, for a folder that Git doesn't keep. */
  store?: string;
}
type Plain = Required<Project>;

/** What people call a folder. The top of a drive has no name of its own. */
export const nameOf = (folder: string): string => basename(folder) || folder.replace(/[\\/]+$/, "") || folder;

/** The same, as a name for a file. */
export const plainNameOf = (folder: string): string => nameOf(folder).replace(/[^\p{L}\p{N} ._-]+/gu, "") || "top";

/** Whether this is the person's home folder, or one around it. */
export function holdsHome(folder: string): boolean {
  const home = homeOf(process.env);
  return resolve(folder) === home || isInside(folder, home);
}

const known = new Map<string, Promise<Project>>();

/** Finds out what keeps this folder. The answer stays the same while this program runs, unless it should look again. */
export function projectAt(folder: string, again = false): Promise<Project> {
  const path = resolve(folder);
  const found = (!again && known.get(path)) || find(path);
  known.set(path, found);
  found.catch(() => known.delete(path));
  return found;
}

async function find(path: string): Promise<Project> {
  if (!(await lstat(realTarget(path)).catch(() => undefined))?.isDirectory()) throw new Error(`There is no folder called ${path}.`);
  if (!(await succeeds(git(["--version"])))) throw new Error("Teletraan I makes its copies with the program Git, and that is not installed. Get it from https://git-scm.com, and open Teletraan I again.");
  const inFolder = (...args: string[]) => git(["-C", path, ...args]);
  const top = await inFolder("rev-parse", "--show-toplevel").then((text) => resolve(text.trim()), () => undefined);
  // Some people have Git keep the settings in their home folder. That says nothing about the folders in there.
  const isOwn = top !== undefined && (!holdsHome(top) || (await realpath(top)) === (await realpath(path)));
  // Agents start from the last commit, and a new repo has none.
  return isOwn && (await succeeds(inFolder("rev-parse", "--quiet", "--verify", "HEAD"))) ? { top } : { top: path, store: storeOf(path) };
}

/** What keeps agents from working on this folder, if anything does. */
export const problemWith = (folder: string): Promise<string | undefined> => projectAt(folder).then(() => undefined, (error: Error) => error.message);

/** One store for each folder, whichever way leads there. */
function storeOf(folder: string): string {
  const real = realTarget(folder);
  const mark = createHash("sha256").update(process.platform === "win32" ? real.toLowerCase() : real).digest("hex").slice(0, 10);
  return join(homedir(), ".teletraan", "folders", `${plainNameOf(folder)}-${mark}`);
}

/** Runs Git on the person's own files. */
export const gitIn = ({ top, store }: Project, args: string[], env?: NodeJS.ProcessEnv, input?: string): Promise<string> =>
  git(["-C", top, ...(store ? ["--git-dir", store, "--work-tree", top] : []), ...noPrograms, ...args], env, input);

// ---------- What is in a folder ----------

/** What can be made again, what the system keeps for itself, and what we keep. It is in no copy, and is never a change. */
const remade = [
  ".teletraan",
  "node_modules", ".venv", "venv", "__pycache__", ".gradle", ".next", ".nuxt", ".turbo", ".parcel-cache", ".cache",
  "$RECYCLE.BIN", "System Volume Information", ".Trash", ".Trashes", ".Spotlight-V100", ".fseventsd", "lost+found",
];
const clutter = [".DS_Store", "Thumbs.db", "desktop.ini"];

/** Whether a file is there to hold a key. Agents don't get those. Keynote uses one of the endings too, for bigger files. */
export const holdsKey = (name: string, size: number): boolean =>
  /^\.env($|\.(?!(example|sample|template|dist|defaults)$))/i.test(name) || /\.(pem|p12|pfx|ppk|kdbx|keystore|jks)$/i.test(name) ||
  /^id_(rsa|dsa|ecdsa|ed25519)/.test(name) || (/\.key$/i.test(name) && size < 20_000);

/** The most that a copy holds. A bigger folder stays where it is, and agents take in what they work on. */
export const most = { files: 20_000, bytes: 500 * 2 ** 20, file: 50 * 2 ** 20, entries: 60_000 };

/** There is more in a place than a copy can hold. */
export class TooBig extends Error {}

/** Does something for each one, a few at a time. */
async function forAll<T, R>(list: T[], atOnce: number, act: (one: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < list.length; start += atOnce) results.push(...(await Promise.all(list.slice(start, start + atOnce).map(act))));
  return results;
}

/** Where something is in a folder, with slashes, as Git writes it. */
const nameIn = (top: string, path: string): string => path.slice(top.length).split(sep).filter(Boolean).join("/");

/** This folder, and every repo inside it. Stops early when there is more in it than it should hold. */
async function reposIn(root: string, limit: number): Promise<string[]> {
  const [repos, waiting] = [[root], [root]];
  let count = 0;
  while (waiting.length > 0) {
    await Promise.all(waiting.splice(0, 32).map(async (folder) => {
      // What the person can't read is not theirs to copy.
      const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
      if (folder !== root && entries.some(({ name }) => name === ".git")) repos.push(folder);
      if ((count += entries.length) > limit) throw new TooBig(`${root} holds too much for a copy.`);
      // This leaves out links to other folders.
      waiting.push(...entries.filter((entry) => entry.isDirectory() && entry.name !== ".git" && !remade.includes(entry.name)).map(({ name }) => join(folder, name)));
    }));
  }
  return repos;
}

/** The files in a folder and in the repos inside it, without what the .gitignore files there leave out. */
export async function filesIn({ top, store }: Plain, root = top, limit = Infinity): Promise<string[]> {
  const env = { GIT_INDEX_FILE: join(store, `none-${randomBytes(4).toString("hex")}`) };
  // Git takes a repo inside another folder for one thing, and doesn't look into it. None of its own settings count here.
  const found = await forAll(await reposIn(root, limit), 8, async (repo) =>
    namesIn(await gitIn({ top: repo, store }, ["ls-files", "-z", "--others", "--exclude-standard"], env)).filter((name) => !name.endsWith("/")).map((name) => join(repo, name)));
  return [...new Set(found.flat().map((path) => nameIn(top, path)))];
}

export interface Listing {
  /** Where each file is in the folder, with slashes. */
  files: string[];
  /** Files that stay out of a copy, because they can hold a key or are very big. */
  left: string[];
}

/** What a copy of these parts of a folder holds, and what it has already. "." is all of it. */
async function listParts(project: Plain, parts: string[], more: string[] = []): Promise<Listing> {
  const { top } = project;
  const has = new Set(more);
  const found = await Promise.all(parts.map(async (part) => {
    const place = resolve(top, part);
    return (await lstat(place).catch(() => undefined))?.isDirectory() ? filesIn(project, place, most.entries) : [nameIn(top, place)];
  }));
  const names = [...new Set([...found.flat(), ...more])];
  const left: string[] = [];
  let bytes = 0;
  const files = await forAll(names, 64, async (name) => {
    const about = await lstat(join(top, name)).catch(() => undefined);
    if (!about?.isFile() && !about?.isSymbolicLink()) return [];
    if (about.isFile() && !has.has(name) && (holdsKey(basename(name), about.size) || about.size > most.file)) {
      left.push(name);
      return [];
    }
    bytes += about.size;
    return [name];
  }).then((found) => found.flat().sort());
  if (files.length > most.files || bytes > most.bytes) throw new TooBig(`${parts.map((part) => resolve(top, part)).join(" and ")} is too much for a copy: ${files.length.toLocaleString("en")} files, ${Math.ceil(bytes / 2 ** 20).toLocaleString("en")} MB.`);
  return { files, left: left.sort() };
}

/** Where something is in the folder, by the names that the system has for it. Stops at links that lead out of it. */
function placeIn(top: string, given: string): string {
  const [root, real] = [realTarget(top), realTarget(resolve(top, given))];
  if (real !== root && !isInside(root, real)) throw new Error(`${given} is not in ${top}.`);
  return relative(root, real).split(sep).join("/") || ".";
}

const size = (bytes: number) => (bytes < 10_000 ? `${bytes} bytes` : bytes < 1e7 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1e6).toLocaleString("en", { maximumFractionDigits: 0 })} MB`);

/** What is in one part of a folder: names, sizes and dates, but nothing of what is in a file. */
export async function namesOf(top: string, given: string): Promise<string> {
  const place = placeIn(top, given);
  const entries = await readdir(join(top, place), { withFileTypes: true });
  const rows = await forAll(entries.slice(0, 1000), 32, async ({ name }) => {
    const path = join(top, place, name);
    const about = await lstat(path).catch(() => undefined);
    if (!about?.isDirectory()) return `${name}   ${about ? `${size(about.size)}, ${about.mtime.toISOString().slice(0, 10)}` : "closed"}${about?.isSymbolicLink() ? ", a link" : ""}`;
    const inside = await readdir(path).catch(() => undefined);
    return `${name}/   ${inside ? `${inside.length} inside` : "closed"}`;
  });
  return [`${place}:`, ...rows, ...(entries.length > 1000 ? [`... and ${entries.length - 1000} more. Search for a name to find those.`] : []), ...(entries.length === 0 ? ["nothing"] : [])].join("\n");
}

/** Where a name comes up below one part of a folder. Gives up after a while, because a drive can be huge. */
export async function findName(top: string, given: string, name: string, seconds = 20): Promise<string> {
  const [root, wanted, until] = [placeIn(top, given), name.toLowerCase(), Date.now() + seconds * 1000];
  const [found, waiting]: [string[], string[]] = [[], [root]];
  while (waiting.length > 0 && found.length < 200 && Date.now() < until) {
    await Promise.all(waiting.splice(0, 32).map(async (folder) => {
      for (const entry of await readdir(join(top, folder), { withFileTypes: true }).catch(() => [])) {
        const place = folder === "." ? entry.name : `${folder}/${entry.name}`;
        if (entry.name.toLowerCase().includes(wanted)) found.push(entry.isDirectory() ? `${place}/` : place);
        if (entry.isDirectory() && entry.name !== ".git" && !remade.includes(entry.name)) waiting.push(place);
      }
    }));
  }
  return [found.length === 0 ? `Nothing in ${root} has ${name} in its name.` : found.join("\n"), ...(waiting.length > 0 ? ["There is more that was not looked at. Search in a smaller part."] : [])].join("\n");
}

// ---------- The store ----------

/** The branch that holds the folder as the person has it. */
const own = "refs/heads/folder";

const settings = `[user]
	name = Teletraan I
	email = teletraan@localhost
[core]
	autocrlf = false
	safecrlf = false
	longpaths = true
	looseCompression = 1
[commit]
	gpgSign = false
[merge]
	ff = true
`;

async function openStore({ top, store }: Plain): Promise<void> {
  const isReady = () => succeeds(lstat(join(store, "folder.txt")));
  if (await isReady()) return;
  const fresh = `${store}.${randomBytes(4).toString("hex")}`;
  await mkdir(fresh, { recursive: true, mode: 0o700 });
  try {
    await git(["init", "--quiet", "--bare", "--template=", fresh]);
    await appendFile(join(fresh, "config"), settings);
    await writeFile(join(fresh, "HEAD"), `ref: ${own}\n`);
    await mkdir(join(fresh, "info"), { recursive: true });
    await writeFile(join(fresh, "info", "exclude"), [...remade.map((name) => `${name}/`), ...clutter, ""].join("\n"));
    // Files stay as they are, to the byte. Nobody expects the ends of lines to change where there is no Git.
    await writeFile(join(fresh, "info", "attributes"), "* -text -filter -ident -working-tree-encoding\n");
    await writeFile(join(fresh, "folder.txt"), `${top}\n`);
    // Another window can have been faster.
    await rename(fresh, store).catch(async (error) => {
      if (!(await isReady())) throw error;
    });
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
}

const queues = new Map<string, Promise<unknown>>();
/** Has only one at a time work with a store. */
function inTurn<T>({ store }: Plain, act: () => Promise<T>): Promise<T> {
  const turn = (queues.get(store) ?? Promise.resolve()).then(act);
  queues.set(store, turn.catch(() => {}));
  return turn;
}

/** Works on an index of its own, which can begin as a copy of another one. */
async function withIndex<T>(store: string, from: string | undefined, use: (index: string) => Promise<T>): Promise<T> {
  const index = join(store, `index-${randomBytes(4).toString("hex")}`);
  try {
    // Git needs the time of its index to notice a file that changed within a second of its last look.
    if (from) await cp(from, index, { preserveTimestamps: true }).catch(() => {});
    return await use(index);
  } finally {
    await rm(index, { force: true });
  }
}

/** Has Git take files into an index as they are now, and forget those that are gone. A file that nobody can read at the moment stays as it was. */
export async function stage(project: Plain, index: string, files: string[]): Promise<void> {
  if (files.length === 0) return;
  const update = (how: string, files: string[]) => gitIn(project, ["update-index", "-z", "--add", "--remove", "--replace", how, "--stdin"].filter(Boolean), { GIT_INDEX_FILE: index }, asNames(files));
  await update("", files).catch(async () => {
    const real = realTarget(project.top);
    const [usable, gone]: [string[], string[]] = [[], []];
    await forAll(files, 16, async (name) => {
      const place = join(project.top, name);
      const about = await lstat(place).catch((error: NodeJS.ErrnoException) => (/^(ENOENT|ENOTDIR)$/.test(error.code!) ? "gone" : "closed"));
      // What is behind a link is somewhere else, and a folder is not this file.
      if (about === "gone" || (typeof about !== "string" && about.isDirectory()) || realTarget(dirname(place)) !== dirname(join(real, name))) return gone.push(name);
      const isReadable = typeof about !== "string" && (!about.isFile() || (await open(place).then((file) => file.close()).then(() => true, () => false)));
      return isReadable && usable.push(name);
    });
    if (gone.length > 0) await update("--force-remove", gone);
    if (usable.length > 0) await update("", usable);
  });
}

/** Has an index hold these files, and nothing else. */
async function fillIndex(project: Plain, index: string, files: string[]): Promise<void> {
  const env = { GIT_INDEX_FILE: index };
  const wanted = new Set(files);
  const gone = namesIn(await gitIn(project, ["ls-files", "-z"], env)).filter((name) => !wanted.has(name));
  if (gone.length > 0) await gitIn(project, ["update-index", "-z", "--force-remove", "--stdin"], env, asNames(gone));
  await stage(project, index, files);
}

const treeOf = async (project: Plain, index: string) => (await gitIn(project, ["write-tree"], { GIT_INDEX_FILE: index })).trim();
const commit = async (project: Plain, tree: string, parents: string[], message: string) => (await gitIn(project, ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-m", message])).trim();
const tipOf = (project: Plain) => gitIn(project, ["rev-parse", "--quiet", "--verify", own]).then((text) => text.trim(), () => undefined);

/** Puts a new version of the folder on its branch. Another window can have done the same in this moment. */
async function advance(project: Plain, tree: string, message: string, link?: string, triesLeft = 5): Promise<string> {
  const tip = await tipOf(project);
  if (tip && !link && (await gitIn(project, ["rev-parse", `${tip}^{tree}`])).trim() === tree) return tip;
  const next = await commit(project, tree, [tip, link].filter((parent) => parent !== undefined), message);
  const moved = await gitIn(project, ["update-ref", own, next, tip ?? "0".repeat(next.length)]).then(() => true, (error) => {
    if (triesLeft === 0) throw error;
    return false;
  });
  return moved ? next : advance(project, tree, message, link, triesLeft - 1);
}

/** Every file in a commit. */
const filesOf = async (project: Plain, commit: string) => namesIn(await gitIn(project, ["ls-tree", "-r", "-z", "--name-only", commit]));

/** One version of the folder, and what is missing in it. */
export interface Version {
  commit: string;
  left: string[];
  /** Why it doesn't hold everything, if it is too big for that. */
  tooBig?: string;
}

/** Keeps the folder as it is now, or parts of it. A file that a copy has already, as `known` says, is always one of them. */
const takeParts = async (project: Plain, parts: string[], known?: string): Promise<Version> => {
  await openStore(project);
  const { files, left } = await listParts(project, parts, known ? await filesOf(project, known) : []);
  // This index remembers what each file looked like. So the next time, Git only reads those that changed.
  const seen = join(project.store, "seen");
  return withIndex(project.store, seen, async (index) => {
    await fillIndex(project, index, files);
    const version = await advance(project, await treeOf(project, index), "The folder as the person has it");
    // An empty folder has no index.
    await rename(index, seen).catch(() => {});
    return { commit: version, left };
  });
};

/** The same, but if there is too much by now, nothing new comes in. */
const takeWhatFits = async (project: Plain, parts: string[], known?: string): Promise<Version> => {
  try {
    return await takeParts(project, parts, known);
  } catch (error) {
    if (!(error instanceof TooBig)) throw error;
    return { ...(await takeParts(project, [], known)), tooBig: error.message };
  }
};

/** The folder as it is now, for a copy that holds these parts, and what `known` has. */
export const takeFolder = (project: Plain, parts: string[], known: string): Promise<Version> => inTurn(project, () => takeWhatFits(project, parts, known));

/** The first version that a copy of this folder begins with: all of it, or nothing if it is too big. */
export const beginFolder = (project: Plain): Promise<Version & { parts: string[] }> =>
  inTurn(project, async () => {
    // A home folder holds everything that a person has.
    if (holdsHome(project.top)) return { ...(await takeParts(project, [])), parts: [], tooBig: `${project.top} holds everything you have.` };
    const version = await takeWhatFits(project, ["."]);
    return { ...version, parts: version.tooBig ? [] : ["."] };
  });

/**
 * Adds more of the folder to what a copy began with, and returns the commit that the copy can move on to. Only looks at
 * these parts, so nothing else in the copy changes.
 */
export const addParts = (project: Plain, base: string, parts: string[]): Promise<Version> =>
  inTurn(project, async () => {
    const { files, left } = await listParts(project, parts);
    const there = new Set(await filesOf(project, base));
    return withIndex(project.store, undefined, async (index) => {
      await gitIn(project, ["read-tree", base], { GIT_INDEX_FILE: index });
      await stage(project, index, files.filter((name) => !there.has(name)));
      const more = await commit(project, await treeOf(project, index), [base], "More of the folder");
      // From here on, both sides know these files. So a merge can tell what the agent changed in them.
      const tip = await tipOf(project);
      await advance(project, (await gitIn(project, ["rev-parse", `${tip}^{tree}`])).trim(), "More of the folder is in use", more);
      return { commit: more, left };
    });
  });

/** Looks whether these parts would fit into a copy, and returns their names. Says what is wrong if they don't. */
export async function checkParts(project: Plain, given: string[]): Promise<string[]> {
  const parts = given.map((part) => placeIn(project.top, part));
  for (const [index, part] of parts.entries()) {
    const path = resolve(project.top, part);
    if (holdsHome(path)) throw new Error(`${path} holds everything that the person has. Name what you need in it.`);
    if (!(await lstat(path).catch(() => undefined))) throw new Error(`There is no ${given[index]} in ${project.top}.`);
    if (part.split("/").some((name) => name === ".git" || remade.includes(name))) throw new Error(`${given[index]} never goes into a copy.`);
  }
  await openStore(project);
  const { files, left } = await listParts(project, parts);
  if (files.length === 0 && left.length > 0) throw new Error(`${left.join(", ")} can't go into a copy, because it can hold a key or is very big.`);
  return parts;
}

/**
 * Brings the changes of a commit into the folder. Looks only at the files that it changes, so it takes no longer in a
 * big folder. If that doesn't work out, everything stays as it was. Returns the folder's versions before and after.
 */
export const bringInto = (project: Plain, theirs: string): Promise<{ before: string; after: string }> =>
  inTurn(project, async () => {
    const { top, store } = project;
    const tip = (await tipOf(project))!;
    const base = (await gitIn(project, ["merge-base", tip, theirs])).trim();
    const rows = namesIn(await gitIn(project, ["diff-tree", "-r", "-z", "--no-renames", base, theirs]));
    const changes = rows.flatMap((row, index) => (row.startsWith(":") ? { blob: row.split(" ")[3]!, state: row.at(-1)!, name: rows[index + 1]! } : []));
    const goes = new Set(changes.filter(({ state }) => state === "D").map(({ name }) => name));
    // What is new to the agent can be there already, and nobody has seen it.
    const inWay = await forAll(changes.filter(({ state }) => state === "A"), 16, async ({ name, blob }) => {
      const about = await lstat(join(top, name)).catch(() => undefined);
      if (!about) return [];
      // The agent put a file where a folder was. Git would lose what it doesn't know in there.
      if (about.isDirectory()) {
        const inside = await readdir(join(top, name), { recursive: true, withFileTypes: true });
        return inside.filter((entry) => !entry.isDirectory()).map((entry) => nameIn(top, join(entry.parentPath, entry.name))).filter((name) => !goes.has(name));
      }
      const same = about.isFile() && (await gitIn(project, ["hash-object", "--no-filters", "--", join(top, name)]).catch(() => "")).trim() === blob;
      return same ? [] : [name];
    });
    const taken = inWay.flat();
    if (taken.length > 0) throw new Error(`Nothing was changed, because ${top} already has ${taken.length === 1 ? "a file" : "files"} there that the agents did not see: ${taken.slice(0, 5).join(", ")}${taken.length > 5 ? " ..." : ""}`);

    await rm(join(store, "index"), { force: true });
    await rm(join(store, "MERGE_HEAD"), { force: true });
    await stage(project, join(store, "index"), changes.map(({ name }) => name));
    const before = await advance(project, await treeOf(project, join(store, "index")), "The folder before a merge");
    const clash = (files: string[]) => new Error(`Nothing was changed, because you changed the same place in the meantime: ${files.join(", ")}.`);
    // Newer versions of Git can try it first, without touching a file.
    const said = await gitIn(project, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", before, theirs]).then(() => "", (error: GitError) => error.said);
    if (/^[0-9a-f]{40,}\0/.test(said)) throw clash(namesIn(said).slice(1));
    try {
      await gitIn(project, ["merge", "--quiet", "--no-edit", theirs]);
    } catch (error) {
      if (!(await succeeds(gitIn(project, ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"])))) {
        const { message } = error as Error;
        throw new Error(/untracked|would be overwritten/.test(message) ? `Nothing was changed, because something else is in the same place already.\n${message}` : `Not everything could be written. Another program may have one of the files open. Close it, and try again.\n${message}`);
      }
      const files = namesIn(await gitIn(project, ["diff", "--name-only", "--diff-filter=U", "-z"]));
      await gitIn(project, ["merge", "--abort"]);
      throw clash(files);
    }
    return { before, after: (await tipOf(project))! };
  });
