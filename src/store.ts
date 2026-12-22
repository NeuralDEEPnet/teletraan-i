import { randomBytes } from "node:crypto";
import { appendFile, cp, link, lstat, mkdir, open, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { forAll, gitIn, holdsHome, leftAlone, letters, listParts, placeIn, placesOfPrograms, storeOf, TooBig, isNoPart, type LeftOut, type Plain } from "./folder.ts";
import { asNames, git, namesIn, succeeds } from "./git.ts";
import { realTarget } from "./reach.ts";
import { isOpen, markOpen, seeOpen } from "./records.ts";

// What Teletraan I keeps for a folder that Git doesn't keep.

/** The branch that holds the folder as the person has it. */
export const own = "refs/heads/folder";

const settings = `[user]
	name = Teletraan I
	email = teletraan@localhost
[core]
	autocrlf = false
	safecrlf = false
	longpaths = true
	looseCompression = 1
	fsync = objects,derived-metadata,reference
[checkout]
	workers = 0
[commit]
	gpgSign = false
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
    await writeFile(join(fresh, "info", "exclude"), leftAlone);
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

/** Has the system write a file to the disk now. Otherwise that can take half a minute, and the power can go before. Not every drive can do it. */
export async function settle(file: string): Promise<void> {
  const handle = await open(file, "r+").catch(() => open(file, "r")).catch(() => undefined);
  await handle?.sync().catch(() => {});
  await handle?.close();
}
/** Writes a list of ours so that the whole of it is there, or the one before, also if the power goes. */
export async function writeWhole(file: string, text: string): Promise<void> {
  const fresh = `${file}.${randomBytes(4).toString("hex")}`;
  await writeFile(fresh, text, { flush: true });
  await rename(fresh, file).catch(async () => {
    // On Windows, someone can be reading the old one right now.
    await writeFile(file, text, { flush: true });
    await rm(fresh, { force: true });
  });
  // The new name is only in the folder.
  await settle(dirname(file));
}

const queues = new Map<string, Promise<unknown>>();
/** Does one thing after the other with the same Git data. */
export function inTurn<T>(place: string, act: () => Promise<T>): Promise<T> {
  const turn = (queues.get(place) ?? Promise.resolve()).then(act);
  queues.set(place, turn.catch(() => {}));
  return turn;
}
const underway = new Set<Promise<unknown>>();
/** Has this program stay open until all of something is done, such as every step of a merge. */
export function inOnePiece<T>(act: () => Promise<T>): Promise<T> {
  const work = act();
  const ended = work.then(() => {}, () => {}).finally(() => underway.delete(ended));
  underway.add(ended);
  return work;
}
/** Waits until nothing is in line or underway any more. Before that, this program must not end: a merge would stop halfway. */
export async function allDone(): Promise<void> {
  const all = () => [...queues.values(), ...underway];
  const last = new Set(all());
  await Promise.all(last);
  if (all().some((work) => !last.has(work))) await allDone();
}

/** Renews the time of a file for as long as something goes on. When it stands still, this program is gone. */
export async function marking<T>(file: string, act: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => void utimes(file, new Date(), new Date()).catch(() => {}), 1000).unref();
  try {
    return await act();
  } finally {
    clearInterval(timer);
  }
}

const doors = () => join(homedir(), ".teletraan", "open");
let ownDoor: Promise<string> | undefined;
/** The name of a door that is open for as long as this program is there, also while it is paused. Its number would not tell that: another program can have the same one later. */
async function openDoor(): Promise<string> {
  const name = `lock-${randomBytes(4).toString("hex")}`;
  markOpen(doors(), name);
  // Not every drive can have one.
  return (await isOpen(doors(), name)) ? name : "";
}
/** Whether the program that made this mark is still there, if we can tell. */
async function isThere(mark: string): Promise<boolean | undefined> {
  const [, door, computer] = mark.split(" ");
  return door && computer === hostname() ? seeOpen(doors(), door) : undefined;
}

const patience = { step: 200, look: 5000, gone: 15_000, most: 300_000 };
/**
 * Does something that no other program of ours can do at the same time, such as the app next to a terminal. Whoever
 * stands still for long can lose the turn if nobody can tell that they are there. So `isMine` is for before each step.
 */
export async function alone<T>(lock: string, act: (isMine: () => Promise<boolean>) => Promise<T>): Promise<T> {
  await mkdir(dirname(lock), { recursive: true, mode: 0o700 });
  const mark = `${randomBytes(4).toString("hex")} ${await (ownDoor ??= openDoor().catch(() => ""))} ${hostname()}`;
  const markOf = (file: string) => readFile(file, "utf8").catch(() => "");
  const claim = () => writeFile(lock, mark, { flag: "wx" }).then(() => true, ({ code }: NodeJS.ErrnoException) => {
    // Windows says the others about a file that is on its way out.
    if (code !== "EEXIST" && !(process.platform === "win32" && /^(EPERM|EACCES|EBUSY)$/.test(code!))) throw new Error(`Teletraan I can't write in ${dirname(lock)}: ${code}`);
    return false;
  });
  /** Only one at a time takes an old mark away. Otherwise a slow one could take away the mark of a faster one. */
  const takeAway = async (old: string) => {
    const broom = `${lock}.old`;
    if (await succeeds(writeFile(broom, mark, { flag: "wx" }))) {
      if ((await markOf(lock)) === old) await rm(lock, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      return rm(broom, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
    // This takes a moment, so an old one is of a program that ended just then.
    if (Date.now() - ((await lstat(broom).catch(() => undefined))?.mtimeMs ?? Infinity) > patience.gone) await rm(broom, { force: true }).catch(() => {});
    await sleep(patience.step / 4);
  };
  let [last, seen, since, looked, answer] = ["", "", 0, 0, undefined as boolean | undefined];
  for (let waited = 0; !(await claim()); waited += patience.step) {
    if (waited > patience.most) throw new Error("Another window of Teletraan I has been busy with this folder for minutes, or is paused. Try that again later.");
    const [other, about] = [await markOf(lock), await lstat(lock).catch(() => undefined)];
    const now = `${other} ${about?.mtimeMs}`;
    if (now !== seen) [seen, since] = [now, waited];
    // Too many looks would fill up the queue at the door of a program that is paused.
    if (other !== last || waited - looked >= patience.look) [last, looked, answer] = [other, waited, await isThere(other)];
    // Counts only the time in which we were awake ourselves, because the whole computer can have been asleep.
    if (about && (answer === false || (answer === undefined && waited - since > patience.gone))) await takeAway(other);
    else await sleep(patience.step);
  }
  let sure = Date.now();
  const isMine = async () => {
    // It takes longer than this to lose it.
    if (Date.now() - sure < 1000) return true;
    const isSo = (await markOf(lock)) === mark;
    if (isSo) sure = Date.now();
    return isSo;
  };
  try {
    return await marking(lock, () => act(isMine));
  } finally {
    if ((await markOf(lock)) === mark) await rm(lock, { force: true, maxRetries: 3 });
  }
}
/** Does something with our Git data for a folder, one after the other, also if two programs are at it. */
export const withStore = <T>(store: string, act: (isMine: () => Promise<boolean>) => Promise<T>): Promise<T> => inTurn(store, () => alone(`${store}.lock`, act));

/** Works on an index of its own, which can begin as a copy of another one. */
export async function withIndex<T>(store: string, from: string | undefined, use: (index: string) => Promise<T>): Promise<T> {
  const index = join(store, `index-${randomBytes(4).toString("hex")}`);
  try {
    // Git needs the time of its index to notice a file that changed within a second of its last look.
    if (from) await cp(from, index, { preserveTimestamps: true }).catch(() => {});
    return await use(index);
  } finally {
    await rm(index, { force: true });
  }
}

/** What Git keeps of one file: what kind it is, and what is in it. */
export interface Entry {
  mode: string;
  blob: string;
}
const rowOf = (name: string, entry?: Entry) => (entry ? `${entry.mode} ${entry.blob}\t${name}` : `0 ${"0".repeat(40)}\t${name}`);

/** Puts entries into an index without a look at any file. Without an entry, the name goes. A file goes too if there is a folder of that name now, or the other way round. */
export async function putEntries(project: Plain, index: string, entries: Iterable<[name: string, entry?: Entry]>): Promise<void> {
  const rows = [...entries].map(([name, entry]) => rowOf(name, entry));
  if (rows.length > 0) await gitIn(project, ["update-index", "-z", "--replace", "--index-info"], { GIT_INDEX_FILE: index }, asNames(rows));
}

/** Every file in an index. */
export async function entriesOf(project: Plain, index: string): Promise<Map<string, Entry>> {
  const rows = namesIn(await gitIn(project, ["ls-files", "--stage", "-z"], { GIT_INDEX_FILE: index }));
  return new Map(rows.map((row) => {
    const [, mode, blob, name] = row.match(/^(\d+) (\w+) \d\t([^]*)$/)!;
    return [name!, { mode: mode!, blob: blob! }];
  }));
}

/** Every file in a commit. */
export async function entriesIn(project: Plain, commit: string): Promise<Map<string, Entry>> {
  const rows = namesIn(await gitIn(project, ["ls-tree", "-r", "-z", commit]));
  return new Map(rows.map((row) => {
    const [, mode, blob, name] = row.match(/^(\d+) \w+ (\w+)\t([^]*)$/)!;
    return [name!, { mode: mode!, blob: blob! }];
  }));
}

let gitVersion: Promise<number[]> | undefined;
/** Whether Git can put many new files into one file of its own. An older one would make one for each of them. */
async function canPack(): Promise<boolean> {
  const [major = 0, minor = 0] = await (gitVersion ??= git(["--version"]).then((text) => (text.match(/\d+/g) ?? []).map(Number)));
  return major > 2 || (major === 2 && minor >= 40);
}

/**
 * Has Git take files into an index as they are now, and forget those that are gone. A file that nobody can read at the
 * moment stays as it was. Git makes a file of its own for each new one, and Windows needs a while for that. So if there
 * are many new ones, all go into one. Git does that with big files, so every file is a big one for this step.
 */
export async function stage(project: Plain, index: string, files: string[], areManyNew = false): Promise<void> {
  if (files.length === 0) return;
  const packs = areManyNew && (await canPack()) ? join(project.store, "objects", "pack") : undefined;
  const update = async (how: string, files: string[]) => {
    try {
      await gitIn(project, [...(packs ? ["-c", "core.bigFileThreshold=1"] : []), ...["update-index", "-z", "--add", "--remove", "--replace", how, "--stdin"].filter(Boolean)], { GIT_INDEX_FILE: index }, asNames(files));
    } catch (error) {
      // What it had so far can be as big as the folder.
      for (const name of packs ? await readdir(packs).catch(() => []) : []) if (name.startsWith("tmp_pack_")) await rm(join(packs!, name), { force: true }).catch(() => {});
      throw error;
    }
  };
  await update("", files).catch(async () => {
    const real = realTarget(project.top);
    const [usable, gone]: [string[], string[]] = [[], []];
    await forAll(files, 16, async (name) => {
      const place = join(project.top, name);
      const about = await lstat(place).catch((error: NodeJS.ErrnoException) => (/^(ENOENT|ENOTDIR)$/.test(error.code!) ? "gone" : "closed"));
      // What is behind a link is somewhere else, and a folder is not this file. A Mac writes an umlaut in another way than Git.
      if (about === "gone" || (typeof about !== "string" && about.isDirectory()) || letters(realTarget(dirname(place))) !== letters(dirname(join(real, name)))) return gone.push(name);
      const isReadable = typeof about !== "string" && (!about.isFile() || (await open(place).then((file) => file.close()).then(() => true, () => false)));
      return isReadable && usable.push(name);
    });
    if (gone.length > 0) await update("--force-remove", gone);
    if (usable.length > 0) await update("", usable);
  });
}

const areMany = (files: string[]) => files.length > 200;

/** Has an index forget these files. */
export const forget = async (project: Plain, index: string, files: string[]): Promise<void> => putEntries(project, index, files.map((name) => [name]));

export const treeOf = async (project: Plain, index: string) => (await gitIn(project, ["write-tree"], { GIT_INDEX_FILE: index })).trim();
export const commit = async (project: Plain, tree: string, parents: string[], message: string) => (await gitIn(project, ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-m", message])).trim();
/** What the folder branch is at. */
export const tipOf = (project: Plain) => gitIn(project, ["rev-parse", "--quiet", "--verify", own]).then((text) => text.trim(), () => undefined);

/** Puts a new version of the folder on its branch. Another window can have done the same in this moment. */
export async function advance(project: Plain, tree: string, message: string, link?: string, triesLeft = 5): Promise<string> {
  const tip = await tipOf(project);
  if (tip && !link && (await gitIn(project, ["rev-parse", `${tip}^{tree}`])).trim() === tree) return tip;
  const next = await commit(project, tree, [tip, link].filter((parent) => parent !== undefined), message);
  const moved = await gitIn(project, ["update-ref", own, next, tip ?? "0".repeat(next.length)]).then(() => true, (error) => {
    if (triesLeft === 0) throw error;
    return false;
  });
  return moved ? next : advance(project, tree, message, link, triesLeft - 1);
}

/** One version of the folder, and what is missing in it. */
export interface Version {
  commit: string;
  /** Which parts of the folder are in there, besides the files that a copy had already. */
  parts: string[];
  left: LeftOut;
  /** Why it doesn't hold everything, if it is too big for that. */
  tooBig?: string;
}

/** Keeps the folder as it is now, or parts of it. A file that a copy has already, as `known` says, is always one of them. */
async function takeParts(project: Plain, parts: string[], known?: string): Promise<Version> {
  await openStore(project);
  const had = known ? await entriesIn(project, known) : new Map<string, Entry>();
  const { files, sealed, left } = await listParts(project, parts, [...had.keys()]);
  // This index remembers what each file looked like. So the next time, Git only reads those that changed.
  const seen = join(project.store, "seen");
  return withIndex(project.store, seen, async (index) => {
    const [wanted, there] = [new Set(files), new Set(namesIn(await gitIn(project, ["ls-files", "-z"], { GIT_INDEX_FILE: index })))];
    await forget(project, index, [...there].filter((name) => !wanted.has(name)));
    await stage(project, index, files, areMany(files.filter((name) => !there.has(name))));
    // The person can have put a real key into such a file since then. The copy keeps what it had.
    await putEntries(project, index, sealed.map((name) => [name, had.get(name)]));
    const version = await advance(project, await treeOf(project, index), "The folder as the person has it");
    // An empty folder has no index.
    await rename(index, seen).catch(() => {});
    return { commit: version, parts, left };
  });
}

/** The folder as it is now, with what `known` has and the first of these choices that is not too big. If all are, nothing new comes in. */
export const takeFolder = (project: Plain, choices: string[][], known: string): Promise<Version> =>
  withStore(project.store, async () => {
    let tooBig: string | undefined;
    for (const parts of choices) {
      try {
        return { ...(await takeParts(project, parts, known)), tooBig };
      } catch (error) {
        if (!(error instanceof TooBig)) throw error;
        tooBig = error.message;
      }
    }
    return { ...(await takeParts(project, [], known)), tooBig };
  });

/** Whether any earlier version has one of these files, or something in one of these folders. */
async function hadOnce(project: Plain, names: string[]): Promise<boolean> {
  if (names.length === 0) return false;
  const all = namesIn(await gitIn(project, ["-c", "log.showRoot=true", "log", "--all", "--format=", "--name-only", "--no-renames", "-z"]));
  const asked = new Set(names);
  return all.some((name) => name.split("/").some((_, index, parts) => asked.has(parts.slice(0, index + 1).join("/"))));
}

/** The first version that a copy of this folder begins with: all of it, or nothing if it is too big. */
export async function beginFolder(project: Plain, agent: string): Promise<Version & { store: string }> {
  // A home folder holds everything that a person has.
  let tooBig = `${project.top} holds everything you have.`;
  if (!holdsHome(project.top)) {
    try {
      const all = await withStore(project.store, () => takeParts(project, ["."]));
      if (!(await hadOnce(project, all.left.ignored))) return { ...all, store: project.store };
      // Agents can read what a store has of earlier times. The person hears that no agent gets this, so it is not in the store of a new one.
      const store = storeOf(project.top, agent);
      return { ...(await withStore(store, () => takeParts({ ...project, store }, ["."]))), store };
    } catch (error) {
      if (!(error instanceof TooBig)) throw error;
      tooBig = error.message;
    }
  }
  // What the person allows this agent to have is for no other one.
  const store = storeOf(project.top, agent);
  return { ...(await withStore(store, () => takeParts({ ...project, store }, []))), store, tooBig };
}

/**
 * Adds more of the folder to what a copy began with, and returns the commit that the copy can move on to. Only looks at
 * these parts, so nothing else in the copy changes.
 */
export const addParts = (project: Plain, base: string, parts: string[]): Promise<Version> =>
  withStore(project.store, async () => {
    const { files, left } = await listParts(project, parts);
    const there = await entriesIn(project, base);
    return withIndex(project.store, undefined, async (index) => {
      await gitIn(project, ["read-tree", base], { GIT_INDEX_FILE: index });
      const more = files.filter((name) => !there.has(name));
      await stage(project, index, more, areMany(more));
      const added = await commit(project, await treeOf(project, index), [base], "More of the folder");
      // From here on, both sides know these files. So a merge can tell what the agent changed in them.
      const tip = await tipOf(project);
      await advance(project, (await gitIn(project, ["rev-parse", `${tip}^{tree}`])).trim(), "More of the folder is in use", added);
      return { commit: added, parts, left };
    });
  });

/** Looks whether these parts would fit into a copy, and returns their names. Says what is wrong if they don't. */
export async function checkParts(project: Plain, given: string[]): Promise<{ parts: string[]; ofPrograms: string[] }> {
  const parts = given.map((part) => placeIn(project.top, part));
  for (const [index, part] of parts.entries()) {
    const path = resolve(project.top, part);
    if (holdsHome(path)) throw new Error(`${path} holds everything that the person has. Name what you need in it.`);
    if (!(await lstat(path).catch(() => undefined))) throw new Error(`There is no ${given[index]} in ${project.top}.`);
    if (isNoPart(part)) throw new Error(`${given[index]} never goes into a copy.`);
  }
  await openStore(project);
  const { files, left } = await listParts(project, parts);
  if (files.length === 0 && left.keys.length > 0) throw new Error(`${left.keys.join(", ")} can't go into a copy, because it can hold a key or is very big.`);
  return { parts, ofPrograms: placesOfPrograms(files) };
}
