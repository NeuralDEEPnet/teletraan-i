import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, type Stats } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, readlink, rm, rmdir, symlink, truncate, unlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { forAll, gitIn, isKey, isOurs, letters, most, otherLetters, type Plain } from "./folder.ts";
import { asNames, contentOf, git, namesIn, noPrograms } from "./git.ts";
import { isInside, realTarget } from "./reach.ts";
import { advance, commit, entriesIn, entriesOf, inTurn, own, putEntries, stage, tipOf, treeOf, withIndex, type Entry } from "./store.ts";

// Puts an agent's work into a folder that Git doesn't keep. Git's own merge is no help there: it stops halfway when a
// program has a file open, writes over files that a .gitignore names, and puts a new file in the place of the old one,
// which then has other rights. Here, either everything gets in, or nothing changes.

/** What the work does to one file. */
interface Change {
  name: string;
  was?: Entry;
  will?: Entry;
}
/** What happens to that file in the person's folder. */
interface Step {
  name: string;
  now?: Entry;
  next?: Entry;
  /** What the system says about it. */
  about?: Stats;
}

const listed = (names: string[]) => `${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`;
const isGone = (error: NodeJS.ErrnoException) => {
  if (!/^(ENOENT|ENOTDIR)$/.test(error.code ?? "")) throw error;
  return undefined;
};
const look = (path: string): Promise<Stats | undefined> => lstat(path).catch(isGone);

const isLink = (entry: Entry) => entry.mode === "120000";
const runs = (entry: Entry) => entry.mode === "100755";
/** Whether two versions hold the same. Many drives can't tell whether a file is a program, so that alone is no difference. */
const isSame = (one: Entry | undefined, other: Entry | undefined) => (one && other ? one.blob === other.blob && isLink(one) === isLink(other) : one === other);

async function changesBetween(project: Plain, from: string, to: string): Promise<Change[]> {
  const rows = namesIn(await gitIn(project, ["diff-tree", "-r", "-z", "--no-renames", from, to]));
  return rows.flatMap((row, index) => {
    const [, was, will, wasBlob, willBlob] = row.match(/^:(\d+) (\d+) (\w+) (\w+) \w$/) ?? [];
    const entry = (mode: string, blob: string) => (/^0+$/.test(mode) ? undefined : { mode, blob });
    return was ? [{ name: rows[index + 1]!, was: entry(was, wasBlob!), will: entry(will!, willBlob!) }] : [];
  });
}

/** The first thing on the way to a file that is no folder. Behind a link, the file would be somewhere else. */
async function onTheWay(top: string, name: string): Promise<string | undefined> {
  const parts = name.split("/");
  for (let length = 1; length < parts.length; length++) {
    const around = parts.slice(0, length).join("/");
    const about = await look(join(top, around));
    if (!about) return undefined;
    if (!about.isDirectory()) return around;
  }
  return undefined;
}

/** What would be lost if a new file came here: something on the way to it, or files in a folder of that name. Without those that go anyway. */
export async function inTheWay(top: string, name: string, goes: Set<string>): Promise<string[]> {
  const around = await onTheWay(top, name);
  if (around) return goes.has(around) ? [] : [around];
  if (!(await look(join(top, name)))?.isDirectory()) return [];
  const inside = async (folder: string): Promise<string[]> => {
    const entries = await readdir(join(top, folder), { withFileTypes: true });
    return (await Promise.all(entries.map((entry) => (entry.isDirectory() ? inside(`${folder}/${entry.name}`) : [`${folder}/${entry.name}`])))).flat();
  };
  return (await inside(name)).filter((file) => !goes.has(file));
}

/**
 * Files that would come into a place that is for Teletraan I or for Git, or one that the system has another name for.
 * Windows knows `.teletraan` as `TELETR~1` too, and drops a dot at the end of a name.
 */
export async function misplaced(top: string, names: string[]): Promise<string[]> {
  const [real, isElsewhere] = [realTarget(top), new Map<string, boolean>()];
  for (const name of names) {
    const folder = dirname(name);
    // A link on the way is something else, and either goes or is in the way.
    if (!isElsewhere.has(folder)) isElsewhere.set(folder, (await onTheWay(top, name)) === undefined && letters(realTarget(join(top, folder))) !== letters(join(real, folder)));
  }
  return names.filter((name) => isOurs(name) || /(^|\/)\.git(\/|$)/i.test(name) || isElsewhere.get(dirname(name)));
}

/** What Git would call the content of a file. Keeps nothing of it. */
async function blobOf(project: Plain, place: string, about: Stats): Promise<string> {
  const said = about.isSymbolicLink() ? gitIn(project, ["hash-object", "--stdin"], {}, await readlink(place)) : gitIn(project, ["hash-object", "--no-filters", "--", place]);
  return (await said).trim();
}

/** Brings together what two sides did to a text. Nothing comes back if both did something to the same place. */
async function mergeText({ store }: Plain, work: string, was: Entry, now: Entry, will: Entry): Promise<Entry | undefined> {
  if ([was, now, will].some(isLink)) return undefined;
  const place = join(work, randomBytes(4).toString("hex"));
  const versions = await Promise.all([now, was, will].map(async ({ blob }, index) => {
    const path = `${place}.${index}`;
    await writeFile(path, await contentOf(store, blob), { mode: 0o600 });
    return path;
  }));
  // It fails for a clash, and also for what is no text.
  const fits = await git(["--git-dir", store, ...noPrograms, "merge-file", "--quiet", ...versions]).then(() => true, () => false);
  return fits ? { mode: now.mode, blob: (await git(["--git-dir", store, ...noPrograms, "hash-object", "-w", "--no-filters", "--", versions[0]!])).trim() } : undefined;
}

/** The rights of files that a merge took away, if not everyone may read them, and of folders, which have a slash at the end. */
export type Rights = Record<string, number>;

/**
 * Brings a commit into the folder itself, and into its branch. If anything is in the way, nothing changes. `before` is
 * the folder as it was right before that. What comes back after an earlier merge took it away gets the `rights` that it
 * had, and what goes now has its own in the answer.
 */
export const bringInto = (project: Plain, theirs: string, rights: Rights = {}): Promise<{ before: string; after: string; files: string[]; rights: Rights }> =>
  inTurn(project.store, async () => {
    const { top, store } = project;
    const tip = (await tipOf(project))!;
    const base = (await gitIn(project, ["merge-base", tip, theirs])).trim();
    const changes = await changesBetween(project, base, theirs);
    const none = (names: string[], why: (files: string) => string) => {
      if (names.length > 0) throw new Error(`Nothing was changed, because ${why(listed(names))}`);
    };
    none(await misplaced(top, changes.map(({ name }) => name)), (files) => `the work has files in a place that is for Teletraan I or for Git, or that leads somewhere else: ${files}.`);

    const goes = new Set(changes.filter(({ will }) => !will).map(({ name }) => name));
    const inWay = await forAll(changes.filter(({ will }) => will), 16, ({ name }) => inTheWay(top, name, goes));
    const strange = new Set(inWay.flat());
    const known = await entriesIn(project, tip);
    const oldNameOf = otherLetters(top, goes);
    // What is there now. For a file that no agent saw, and for one that can hold a key, only whether it is one of the versions of the work.
    const abouts = new Map<string, Stats | undefined>();
    const [secret, unlike]: [Map<string, Entry | undefined>, string[]] = [new Map(), []];
    await forAll(changes, 16, async ({ name, was, will }) => {
      const found = (await onTheWay(top, name)) ? undefined : await look(join(top, name));
      // A folder is not this file, and after a change of capitals, it is the one that goes.
      const about = found?.isDirectory() || (!was && found && (await oldNameOf(name))) ? undefined : found;
      abouts.set(name, about);
      const holdsKey = about?.isFile() && (await isKey(join(top, name), about.size));
      if (!about || (known.has(name) && !holdsKey)) return;
      const blob = about.size > most.file ? "" : await blobOf(project, join(top, name), about);
      const version = [will, was].find((version) => version?.blob === blob && isLink(version) === about.isSymbolicLink());
      if (version) secret.set(name, version);
      else if (known.has(name)) unlike.push(name);
      else strange.add(name);
    });
    none([...strange].sort(), (files) => `${top} already has ${strange.size === 1 ? "a file" : "files"} there that the agents did not see: ${files}`);
    none(unlike.sort(), (files) => `you have something else now in files that can hold a key, and Teletraan I doesn't look into those: ${files}`);

    const work = join(store, `work-${randomBytes(4).toString("hex")}`);
    await mkdir(work, { recursive: true });
    let keepsWork = false;
    try {
      return await withIndex(store, undefined, async (index) => {
        await gitIn(project, ["read-tree", tip], { GIT_INDEX_FILE: index });
        await stage(project, index, changes.map(({ name }) => name).filter((name) => known.has(name) && !secret.has(name)));
        await putEntries(project, index, secret);
        const now = await entriesOf(project, index);
        const clash: string[] = [];
        const steps = (await forAll(changes, 8, async ({ name, was, will }): Promise<Step[]> => {
          const mine = now.get(name);
          let next = isSame(mine, will) ? mine : will;
          if (!isSame(mine, will) && !isSame(mine, was)) {
            next = was && mine && will && (await mergeText(project, work, was, mine, will));
            if (!next) clash.push(name);
          }
          // Whether it is a program is up to the person, unless the work changed that.
          if (next && mine && was && will && !isLink(next)) next = { ...next, mode: was.mode === will.mode ? mine.mode : will.mode };
          return mine?.blob === next?.blob && mine?.mode === next?.mode ? [] : [{ name, now: mine, next, about: abouts.get(name) }];
        })).flat();
        none(clash.sort(), (files) => `you changed the same place in the meantime: ${files}.`);

        const before = await advance(project, await treeOf(project, index), "The folder before a merge");
        const copyOut = (version: string, names: string[]) => gitIn(project, ["checkout-index", `--prefix=${join(work, version).replaceAll("\\", "/")}/`, "-z", "--stdin"], { GIT_INDEX_FILE: index }, asNames(names));
        await copyOut("old", steps.filter(({ now }) => now).map(({ name }) => name));
        await putEntries(project, index, steps.filter(({ next }) => !next).map(({ name }) => [name]));
        await putEntries(project, index, steps.filter(({ next }) => next).map(({ name, next }) => [name, next]));
        await copyOut("new", steps.filter(({ next }) => next).map(({ name }) => name));
        const after = await commit(project, await treeOf(project, index), [before, theirs], "The folder with the work of an agent");
        const taken = await change(top, steps, work, rights, () => gitIn(project, ["update-ref", own, after, before]));
        return { before, after, files: steps.map(({ name }) => name), rights: taken };
      });
    } catch (error) {
      keepsWork = error instanceof HalfDone;
      throw error;
    } finally {
      // If something could not be put back, this is where it still is.
      if (!keepsWork) await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  });

/** Something went wrong, and then not everything could be put back. */
class HalfDone extends Error {}

/**
 * Takes all steps, or none. The old and new versions of all files are in `work`. A file that moves is one that goes and
 * one that comes, and it stays as private as it was, together with a new folder around it. Returns the rights of what is gone.
 */
async function change(top: string, steps: Step[], work: string, rights: Rights, finish: () => Promise<unknown>): Promise<Rights> {
  const [made, begun]: [Set<string>, Step[]] = [new Set(), []];
  const [gone, folders]: [Rights, Map<string, number>] = [{}, new Map()];
  /** The rights of the files that go, and of all folders around them, by what is in them. */
  const moves = new Map<string, { file: number; around: number }>();
  const isNew = (folder: string) => folder !== "." && [...made].some((place) => place === join(top, folder) || isInside(place, join(top, folder)));
  /** Makes the folders around a file. Returns whether the one that it is in is new. */
  const makeRoom = async (name: string, around = 0o777) => {
    const first = await mkdir(dirname(join(top, name)), { recursive: true });
    if (first) made.add(first);
    for (let [folder, limit] = [dirname(name), around]; isNew(folder); [folder, limit] = [dirname(folder), 0o777]) {
      const allowed = rights[`${folder}/`] ?? limit;
      // The person must still be able to use it.
      if (isPrivate(allowed)) await chmod(join(top, folder), (await lstat(join(top, folder))).mode & (allowed | 0o700)).catch(() => {});
    }
    await removeEmpty(join(top, name));
    return isNew(dirname(name));
  };
  const rightsAround = new Map<string, Promise<number>>();
  const allAround = (folder: string): Promise<number> => {
    const known = folder === "." ? Promise.resolve(0o777) : rightsAround.get(folder);
    const found = known ?? Promise.all([lstat(join(top, folder)), allAround(dirname(folder))]).then(([{ mode }, above]) => mode & above);
    rightsAround.set(folder, found);
    return found;
  };
  const begin = async (step: Step) => {
    // The person can have saved it a moment ago.
    const now = await look(join(top, step.name));
    const isAsBefore = (["size", "mtimeMs", "ino"] as const).every((fact) => now?.[fact] === step.about?.[fact]);
    if (!isAsBefore) throw new Error(`${step.name} changed at this very moment.`);
    begun.push(step);
  };
  try {
    // Such as when Word has it open. It's better to know that before the first one changes.
    await forAll(steps.filter(({ about }) => about?.isFile()), 16, async ({ name, about }) => (await open(join(top, name), about!.mode & 0o200 ? "r+" : "r")).close());
    const [going, coming] = [steps.filter(({ next }) => !next), steps.filter(({ next }) => next)];
    for (const { name, now, about } of going) {
      const [file, around, same] = [about?.mode ?? 0o777, await allAround(dirname(name)), moves.get(now!.blob)];
      moves.set(now!.blob, { file: file & (same?.file ?? 0o777), around: around & (same?.around ?? 0o777) });
      if (isPrivate(file)) gone[name] = file & 0o777;
    }
    await forAll(going, 16, async (step) => {
      await begin(step);
      await unlink(join(top, step.name));
    });
    for (const { name } of going) for (const [folder, mode] of await removeEmptied(top, name)) folders.set(folder, mode);
    for (const [folder, mode] of folders) gone[`${folder}/`] = mode & 0o777;
    // Links come last, one by one. Where capitals don't count, one of them could lead away what comes after it.
    for (const [group, atOnce] of [[coming.filter(({ next }) => !isLink(next!)), 16], [coming.filter(({ next }) => isLink(next!)), 1]] as const) {
      await forAll(group, atOnce, async (step) => {
        const { name, now, next, about } = step;
        const around = await onTheWay(top, name);
        if (around) throw new Error(`${around} is in the way of ${name}.`);
        const known = moves.get(next!.blob) ?? { file: 0o777, around: 0o777 };
        const inNewFolder = await makeRoom(name, known.around);
        await begin(step);
        await put(join(work, "new", name), join(top, name), about, { isProgram: now && runs(now) !== runs(next!) ? runs(next!) : undefined, rights: rights[name] ?? (inNewFolder ? known.file : known.file & known.around) });
      });
    }
    await finish();
    return gone;
  } catch (error) {
    const lost: string[] = [];
    for (const { name, now } of begun) if (!now) await unlink(join(top, name)).catch(isGone).catch(() => lost.push(name));
    for (const folder of made) await removeEmpty(folder).catch(() => {});
    for (const { name, now, about } of begun) {
      if (!now) continue;
      const place = join(top, name);
      const putBack = async () => {
        await makeRoom(name);
        await put(join(work, "old", name), place, about);
        if (about) await utimes(place, about.atime, about.mtime).catch(() => {});
      };
      await putBack().catch(() => lost.push(name));
    }
    for (const [folder, mode] of folders) await chmod(join(top, folder), mode & 0o7777).catch(() => {});
    const { message, code } = error as NodeJS.ErrnoException;
    if (lost.length > 0) throw new HalfDone(`Something went wrong, and these files could not be put back: ${listed(lost)}. As they were before, they are in ${join(work, "old")}.\n${message}`);
    const why = /^(EBUSY|EPERM|EACCES|ETXTBSY)$/.test(code ?? "") ? " Another program may have a file open, or it is not yours to change." : "";
    throw new Error(`Nothing was changed, because not everything could be written.${why}\n${message}`);
  }
}

/** Whether not everyone on this computer may read it. Windows has no such rights. */
const isPrivate = (mode: number) => (mode & 0o044) !== 0o044;

/**
 * Puts a version of a file in its place. What was there keeps its rights and its other properties, because only the
 * content changes. A new one gets no more than these `rights`.
 */
async function put(from: string, place: string, about: Stats | undefined, { isProgram, rights = 0o777 }: { isProgram?: boolean; rights?: number } = {}): Promise<void> {
  const [version, old] = await Promise.all([lstat(from), look(place)]);
  // Another name for the same file can be outside of this folder.
  const stays = !version.isSymbolicLink() && old?.isFile() && old.nlink === 1;
  if (old && !stays) await unlink(place);
  if (version.isSymbolicLink()) return symlink(await readlink(from), place);
  if (stays && old && !(old.mode & 0o200)) await chmod(place, old.mode | 0o200);
  await pipeline(createReadStream(from), createWriteStream(place, { flags: stays ? "r+" : "wx", mode: (version.mode & 0o100 ? 0o777 : 0o666) & (rights | 0o600) }));
  if (stays) await truncate(place, version.size);
  if (!about?.isFile()) return;
  const wanted = isProgram === undefined ? about.mode : isProgram ? about.mode | ((about.mode & 0o444) >> 2) : about.mode & ~0o111;
  // Some drives don't know rights.
  await chmod(place, wanted & 0o7777).catch(() => {});
}

/** Removes folders that hold nothing but such folders. */
async function removeEmpty(folder: string): Promise<void> {
  if (!(await look(folder))?.isDirectory()) return;
  for (const name of await readdir(folder)) await removeEmpty(join(folder, name));
  await rmdir(folder);
}

/** Removes the folders around a file that is gone, if nothing else is in them. Returns the rights that they had. */
async function removeEmptied(top: string, name: string): Promise<[folder: string, mode: number][]> {
  const removed: [string, number][] = [];
  for (let folder = dirname(name); folder !== "."; folder = dirname(folder)) {
    const about = await lstat(join(top, folder)).catch(() => undefined);
    if (!about || !(await rmdir(join(top, folder)).then(() => true, () => false))) break;
    removed.push([folder, about.mode]);
  }
  return removed;
}
