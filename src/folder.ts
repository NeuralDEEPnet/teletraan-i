import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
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
export type Plain = Required<Project>;

/** What people call a folder. The top of a drive has no name of its own. */
export const nameOf = (folder: string): string => basename(folder) || folder.replace(/[\\/]+$/, "") || folder;

/** The same, as a name for a file. */
export const plainNameOf = (folder: string): string => nameOf(folder).replace(/[^\p{L}\p{N} ._-]+/gu, "") || "top";

/** Where two paths lead, whichever way they are written. */
const way = (from: string, to: string): [from: string, to: string] => [realTarget(resolve(from)), realTarget(resolve(to))];
export const isSamePlace = (one: string, other: string): boolean => relative(...way(one, other)) === "";
export const isHome = (folder: string): boolean => isSamePlace(folder, homeOf(process.env));
/** Whether this is the person's home folder, or one around it. */
export const holdsHome = (folder: string): boolean => isHome(folder) || isInside(...way(folder, homeOf(process.env)));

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
  const real = realTarget(path);
  if (!(await lstat(real).catch(() => undefined))?.isDirectory()) throw new Error(`There is no folder called ${path}.`);
  if (/(^|[\\/])\.git($|[\\/])/i.test(real)) throw new Error(`${path} is where Git keeps its own data. Open the folder around it.`);
  if (!(await succeeds(git(["--version"])))) throw new Error("Teletraan I makes its copies with the program Git, and that is not installed. Get it from https://git-scm.com, and open Teletraan I again.");
  const inFolder = (...args: string[]) => git(["-C", path, ...args], { LC_ALL: "C" });
  const top = await inFolder("rev-parse", "--show-toplevel").then((text) => resolve(text.trim()), ({ message }: Error) => {
    if (/not a git repository|run in a work tree|bare repository/.test(message)) return undefined;
    // Such as a repo that belongs to someone else. The person should know that, and not get something else instead.
    throw new Error(`Git doesn't open ${path}. It says:\n${message}`);
  });
  // Without .git, Git can take a folder with certain files in it for a repo, and an agent could have made those.
  const isRepo = top !== undefined && (await succeeds(lstat(join(top, ".git"))));
  // Some people have Git keep the settings in their home folder. That says nothing about the folders in there.
  const isOwn = isRepo && (!holdsHome(top) || isSamePlace(top, path));
  // Agents start from the last commit, and a new repo has none.
  return isOwn && (await succeeds(inFolder("rev-parse", "--quiet", "--verify", "HEAD"))) ? { top } : { top: path, store: storeOf(path) };
}

/** What keeps agents from working on this folder, if anything does. */
export const problemWith = (folder: string): Promise<string | undefined> => projectAt(folder).then(() => undefined, (error: Error) => error.message);

const allStores = () => realTarget(join(homedir(), ".teletraan", "folders"));
/** What we call a folder in our own files, whichever way leads there. */
export function markOf(folder: string): string {
  const real = realTarget(resolve(folder));
  // Windows and Macs give the same folder for other letters, and then the real one is known.
  const mark = createHash("sha256").update(process.platform === "win32" ? real.toLowerCase() : real).digest("hex").slice(0, 10);
  return `${plainNameOf(real)}-${mark}`;
}

/** Where the store of a folder is. An agent that only gets parts of a folder has one of its own, which no other agent can read. */
export const storeOf = (folder: string, agent?: string): string => join(allStores(), [markOf(folder), agent].filter(Boolean).join("-"));

export const isOfAgent = (store: string): boolean => /-[0-9a-f]{10}-[^\\/]+$/.test(store);

async function storesNamed(fits: (name: string) => boolean): Promise<string[]> {
  const names = (await readdir(allStores()).catch(() => [])).filter(fits);
  const isReady = await Promise.all(names.map((name) => succeeds(lstat(join(allStores(), name, "folder.txt")))));
  return names.filter((_, index) => isReady[index]).map((name) => join(allStores(), name));
}
/** Every store that there is for a folder. */
export function storesOf(folder: string): Promise<string[]> {
  const mark = markOf(folder);
  return storesNamed((name) => name === mark || name.startsWith(`${mark}-`));
}
export const everyStore = () => storesNamed(() => true);

/** Runs Git on the person's own files. */
export const gitIn = ({ top, store }: Project, args: string[], env?: NodeJS.ProcessEnv, input?: string): Promise<string> =>
  git(["-C", top, ...(store ? ["--git-dir", store, "--work-tree", top] : []), ...noPrograms, ...args], env, input);

// ---------- What is in a folder ----------

/** What can be made again, and what the system keeps for itself. It is in no copy, and is never a change. */
const remade = [
  "node_modules", ".venv", "venv", "__pycache__", ".gradle", ".next", ".nuxt", ".turbo", ".parcel-cache", ".cache",
  "$RECYCLE.BIN", "System Volume Information", ".Trash", ".Trashes", ".Spotlight-V100", ".fseventsd", "lost+found",
];
const clutter = [".DS_Store", "Thumbs.db", "desktop.ini"];
/** Has Git leave all of that out. */
export const leftAlone = [...remade.map((name) => `${name}/`), ...clutter, ""].join("\n");

/** Whether something is where Teletraan I keeps its own data, whoever names it, and in whatever letters. */
export const isOurs = (name: string): boolean => /(^|\/)\.teletraan(\/|$)/i.test(name);
/** What never goes into a copy. */
export const isNoPart = (name: string) => isOurs(name) || name.split("/").some((part) => part === ".git" || remade.includes(part));

/** Whether a file is there to hold a key or a sign-in, by its name. Agents don't get those. Keynote uses one of the endings too, for bigger files. */
export const holdsKey = (path: string, size: number): boolean => {
  const name = basename(path);
  return /^\.env($|\.(?!(example|sample|template|dist|defaults)$))/i.test(name) || /\.(pem|p12|pfx|ppk|kdbx|keystore|jks)$/i.test(name) ||
    /^(id_(rsa|dsa|ecdsa|ed25519).*|\.envrc|[._]netrc|\.pgpass|\.git-credentials|\.pypirc)$/i.test(name) || (/\.key$/i.test(name) && size < 20_000) ||
    /(^|[\\/])(\.aws[\\/]credentials|\.docker[\\/]config\.json|\.kube[\\/]config|\.config[\\/](gh[\\/]hosts\.yml|git[\\/]credentials)|\.codex[\\/]auth\.json|\.claude[\\/]\.credentials\.json|\.cargo[\\/]credentials(\.toml)?|\.gem[\\/]credentials|\.m2[\\/]settings\.xml|application_default_credentials\.json)$/i.test(path);
};
/** The same, for a file on the disk. The settings of npm are for everyone, unless there is a sign-in among them. */
export const isKey = async (path: string, size: number): Promise<boolean> =>
  holdsKey(path, size) || (basename(path) === ".npmrc" && /_auth|_password/i.test(await readFile(path, "utf8").catch(() => "")));

/** Where programs keep what is theirs, such as a sign-in, in a list of files. */
export const placesOfPrograms = (files: string[]): string[] =>
  [...new Set(files.flatMap((file) => file.match(/^(.*?\/)??(\.(ssh|aws|azure|kube|docker|gnupg|config|local|mozilla|thunderbird|password-store|claude|codex|gemini)|AppData|Application Support|Keychains)(?=\/)/i)?.[0] ?? []))];

/** The most that a copy holds. A bigger folder stays where it is, and agents take in what they work on. */
export const most = { files: 20_000, bytes: 500 * 2 ** 20, file: 50 * 2 ** 20, entries: 60_000 };

/** There is more in a place than a copy can hold. */
export class TooBig extends Error {}

/** Does something for each one, a few at a time. When one of them fails, it waits for those that have begun. */
export async function forAll<T, R>(list: T[], atOnce: number, act: (one: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < list.length; start += atOnce) {
    for (const one of await Promise.allSettled(list.slice(start, start + atOnce).map(act))) {
      if (one.status === "rejected") throw one.reason;
      results.push(one.value);
    }
  }
  return results;
}

/** Where something is in a folder, with slashes, as Git writes it. */
export const nameIn = (top: string, path: string): string => path.slice(top.length).split(sep).filter(Boolean).join("/");

/** This folder and every repo inside it, and the folders that this person can't look into. Stops early when there is more in it than it should hold. */
async function reposIn(root: string, limit: number): Promise<{ repos: string[]; closed: string[] }> {
  const [repos, closed, waiting]: [string[], string[], string[]] = [[root], [], [root]];
  let count = 0;
  while (waiting.length > 0) {
    await Promise.all(waiting.splice(0, 32).map(async (folder) => {
      const entries = await readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        // An empty copy must not pass for a folder that nobody could look into.
        if (folder === root) throw error;
        if (error.code !== "ENOENT") closed.push(folder);
        return [];
      });
      if (folder !== root && entries.some(({ name }) => name === ".git")) repos.push(folder);
      if ((count += entries.length) > limit) throw new TooBig(`${root} holds too much for a copy.`);
      // This leaves out links to other folders.
      waiting.push(...entries.filter((entry) => entry.isDirectory() && !isNoPart(entry.name)).map(({ name }) => join(folder, name)));
    }));
  }
  return { repos, closed };
}

// Outside of Git, only the .gitignore files in the folder itself count, and not what the person has Git ignore everywhere.
const rules = ["-c", "core.excludesFile="];
/** Names an index that is not there, because nothing in the folder is known to Git. */
const nothingKnown = (store: string) => ({ GIT_INDEX_FILE: join(store, "none") });

/** Leaves out the repos that a .gitignore around them names. */
async function onlyWanted(store: string, repos: string[]): Promise<string[]> {
  const around = new Map(repos.slice(1).map((repo) => [repo, repos.filter((other) => isInside(other, repo)).reduce((a, b) => (a.length > b.length ? a : b))]));
  const outside = new Set<string>();
  await forAll([...new Set(around.values())], 8, async (top) => {
    const inside = [...around].flatMap(([repo, outer]) => (outer === top ? nameIn(top, repo) : []));
    // It also says no if there is none.
    const said = await gitIn({ top, store }, [...rules, "check-ignore", "-z", "--no-index", "--stdin"], nothingKnown(store), asNames(inside)).catch((error) => (error instanceof GitError ? error.said : ""));
    for (const name of namesIn(said)) outside.add(join(top, name));
  });
  const isOut = (repo: string): boolean => outside.has(repo) || (around.has(repo) && isOut(around.get(repo)!));
  return repos.filter((repo) => !isOut(repo));
}

/**
 * The folder whose .gitignore files count for this part: the repo that it is in, or the top. If one of them names the
 * part itself, it is there because someone asked for it by name. Then only the rules below that count.
 */
async function ruledFrom({ top, store }: Plain, part: string): Promise<string> {
  let from = part;
  for (let around = dirname(part); from !== top && (around === top || isInside(top, around)); around = dirname(around)) {
    if (await succeeds(lstat(join(from, ".git")))) break;
    const isNamed = await succeeds(gitIn({ top: around, store }, [...rules, "check-ignore", "--quiet", "--no-index", "--", nameIn(around, part)], nothingKnown(store)));
    if (isNamed) break;
    from = around;
  }
  return from;
}

/** A folder whose .gitignore files count, and the part of it that this is about. */
interface Ruled {
  from: string;
  part: string;
}
const only = ({ from, part }: Ruled) => (part === from ? [] : ["--", `:(literal)${nameIn(from, part)}`]);

/** The files in a folder and in the repos inside it, without what the .gitignore files there leave out. */
export async function filesIn({ top, store }: Plain, root = top, limit = Infinity): Promise<{ files: string[]; ruled: Ruled[]; closed: string[] }> {
  const { repos: [, ...inside], closed } = await reposIn(root, limit);
  const from = await ruledFrom({ top, store }, root);
  const [, ...repos] = await onlyWanted(store, [from, ...inside]);
  const ruled = [{ from, part: root }, ...repos.map((repo) => ({ from: repo, part: repo }))];
  // Git takes a repo inside another folder for one thing, and doesn't look into it. None of its own settings count here.
  const found = await forAll(ruled, 8, async (one) =>
    namesIn(await gitIn({ top: one.from, store }, [...rules, "ls-files", "-z", "--others", "--exclude-standard", ...only(one)], nothingKnown(store))).filter((name) => !name.endsWith("/")).map((name) => join(one.from, name)));
  return { files: [...new Set(found.flat().map((path) => nameIn(top, path)))].filter((name) => !isOurs(name)), ruled, closed: closed.map((path) => nameIn(top, path)) };
}

/** What the .gitignore files leave out there. */
export async function ignoredIn({ top, store }: Plain, ruled: Ruled[]): Promise<string[]> {
  const found = await forAll(ruled, 8, async (one) =>
    namesIn(await gitIn({ top: one.from, store }, ["ls-files", "-z", "--others", "--ignored", "--exclude-per-directory=.gitignore", "--directory", ...only(one)], nothingKnown(store))).map((name) => resolve(one.from, name))
      // A repo in there has rules of its own.
      .filter((path) => !ruled.some(({ from }) => isInside(one.from, from) && (path === from || isInside(from, path) || isInside(path, from))))
      .map((path) => nameIn(top, path)));
  return found.flat().filter((name) => !isNoPart(name) && !clutter.includes(basename(name))).sort();
}

/** What stays out of a copy, and why. */
export interface LeftOut {
  /** Files that can hold a key, or are very big. */
  keys: string[];
  /** What a .gitignore in the folder names. */
  ignored: string[];
  /** What this person can't open. */
  closed: string[];
}
export const nothingLeft: LeftOut = { keys: [], ignored: [], closed: [] };
/** Everything that stays out of either of two parts. */
export const addLeft = (one: LeftOut, other: LeftOut): LeftOut =>
  Object.fromEntries(Object.entries(one).map(([why, names]) => [why, [...new Set([...names, ...other[why as keyof LeftOut]])]])) as unknown as LeftOut;

export interface Listing {
  /** Where each file is in the folder, with slashes. */
  files: string[];
  left: LeftOut;
  /** Files that a copy has already, although they can hold a key. Nobody looks at what is in them now. */
  sealed: string[];
}

/** A name as a system sees it that doesn't care for capitals. */
export const letters = (name: string): string => name.normalize("NFC").toLowerCase();
/** Finds the name of the same file in other letters, such as after a change of capitals. Most Windows computers and Macs give a file for either. */
export function otherLetters(top: string, names: Iterable<string>): (name: string) => Promise<string | undefined> {
  const all = new Map([...names].map((name) => [letters(name), name]));
  return async (name) => {
    const other = all.get(letters(name));
    if (!other || other === name) return undefined;
    const [one, two] = await Promise.all([name, other].map((name) => lstat(join(top, name), { bigint: true }).catch(() => undefined)));
    return one && two && one.ino === two.ino && one.dev === two.dev ? other : undefined;
  };
}

/** What a copy of these parts of a folder holds, and what it has already. "." is all of it. */
export async function listParts(project: Plain, parts: string[], had: string[] = []): Promise<Listing> {
  const { top } = project;
  const found = await Promise.all(parts.map(async (part) => {
    const place = resolve(top, part);
    // The folder itself can be a link.
    const isFolder = place === resolve(top) || (await lstat(place).catch(() => undefined))?.isDirectory();
    if (!isFolder) return { files: [nameIn(top, place)], ignored: [], closed: [] };
    const { files, ruled, closed } = await filesIn(project, place, most.entries);
    return { files, closed, ignored: await ignoredIn(project, ruled) };
  }));
  const listed = found.flatMap(({ files }) => files);
  const newNameOf = otherLetters(top, listed);
  const isStill = await forAll(had, 64, async (name) => (await newNameOf(name)) === undefined);
  const before = new Set(had.filter((_, index) => isStill[index]));
  const [keys, sealed]: [string[], string[]] = [[], []];
  let bytes = 0;
  const files = await forAll([...new Set([...listed, ...before])], 64, async (name) => {
    const about = await lstat(join(top, name)).catch(() => undefined);
    if (!about?.isFile() && !about?.isSymbolicLink()) return [];
    if (about.isFile() && (await isKey(join(top, name), about.size))) {
      if (before.has(name)) sealed.push(name);
      keys.push(name);
      return [];
    }
    if (about.size > most.file && !before.has(name)) {
      keys.push(name);
      return [];
    }
    bytes += about.size;
    return [name];
  }).then((found) => found.flat().sort());
  if (files.length > most.files || bytes > most.bytes) throw new TooBig(`${parts.map((part) => resolve(top, part)).join(" and ")} is too much for a copy: ${files.length.toLocaleString("en")} files, ${Math.ceil(bytes / 2 ** 20).toLocaleString("en")} MB.`);
  return { files, sealed, left: { keys: keys.sort(), ignored: found.flatMap(({ ignored }) => ignored), closed: found.flatMap(({ closed }) => closed) } };
}

/** Where something is in the folder, by the names that the system has for it. Stops at links that lead out of it. */
export function placeIn(top: string, given: string): string {
  const path = resolve(top, given);
  const no = new Error(`${given} is not in ${top}.`);
  // Not even a look at it: a path can name another computer, which would hear of that.
  if (relative(resolve(top), path) !== "" && !isInside(resolve(top), path)) throw no;
  const [root, real] = way(top, path);
  if (relative(root, real) !== "" && !isInside(root, real)) throw no;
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
        if (entry.isDirectory() && !isNoPart(entry.name)) waiting.push(place);
      }
    }));
  }
  return [found.length === 0 ? `Nothing in ${root} has ${name} in its name.` : found.join("\n"), ...(waiting.length > 0 ? ["There is more that was not looked at. Search in a smaller part."] : [])].join("\n");
}
