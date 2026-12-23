import { randomBytes } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import { chmod, copyFile, lstat, lutimes, mkdir, open, readdir, readFile, readlink, rename, rm, rmdir, statfs, symlink, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { forAll, gitIn, isKey, isOurs, letters, most, otherLetters, type Plain } from "./folder.ts";
import { asNames, contentOf, git, namesIn, noPrograms, succeeds } from "./git.ts";
import { realTarget } from "./reach.ts";
import { advance, commit, entriesIn, entriesOf, own, putEntries, settle, stage, tipOf, treeOf, withIndex, withStore, type Entry } from "./store.ts";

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
  about?: Facts;
}
/** What the system says about a file, in a way that can be written down. */
interface Facts extends Pick<Stats, "size" | "mtimeMs" | "atimeMs" | "ino" | "mode"> {
  isFile: boolean;
}
const factsOf = (about: Stats | undefined): Facts | undefined => {
  if (!about) return undefined;
  const { size, mtimeMs, atimeMs, ino, mode } = about;
  return { size, mtimeMs, atimeMs, ino, mode, isFile: about.isFile() };
};

const listed = (names: string[]) => `${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`;
const isGone = (error: NodeJS.ErrnoException) => {
  if (!/^(ENOENT|ENOTDIR)$/.test(error.code ?? "")) throw error;
  return undefined;
};
const look = (path: string): Promise<Stats | undefined> => lstat(path).catch(isGone);
/** Whether another program may have a file open, or it belongs to someone else. */
const isClosed = ({ code }: NodeJS.ErrnoException) => /^(EBUSY|EPERM|EACCES|ETXTBSY)$/.test(code ?? "");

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

/** Which file each new one was before, if it only got another name, and a few changes at most. */
async function movesBetween(project: Plain, from: string, to: string): Promise<Map<string, string>> {
  const rows = namesIn(await gitIn(project, ["diff-tree", "-r", "-z", "-M", "--diff-filter=R", "--name-status", from, to]));
  return new Map(rows.flatMap((row, index) => (index % 3 === 0 ? [[rows[index + 2]!, rows[index + 1]!] as const] : [])));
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

/** Puts files as an index has them next to the store. */
const copyOut = (project: Plain, index: string, work: string, version: "old" | "new", names: string[]) =>
  gitIn(project, ["checkout-index", "--force", `--prefix=${join(work, version).replaceAll("\\", "/")}/`, "-z", "--stdin"], { GIT_INDEX_FILE: index }, asNames(names));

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
  withStore(project.store, async (isMine) => {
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
    // What an agent took in from a big folder is only in the work until a first merge.
    const known = new Map([...(await entriesIn(project, base)), ...(await entriesIn(project, tip))]);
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

    const work = join(store, `${working}${randomBytes(4).toString("hex")}`);
    await mkdir(work, { recursive: true });
    try {
      return await withIndex(store, undefined, async (index) => {
        await gitIn(project, ["read-tree", tip], { GIT_INDEX_FILE: index });
        await stage(project, index, changes.map(({ name }) => name).filter((name) => known.has(name) && !secret.has(name)));
        await putEntries(project, index, secret);
        // The person deleted these, and now something else gets their place. An undo must not bring them back.
        const [touched, comes] = [new Set(changes.map(({ name }) => name)), changes.filter(({ will }) => will).map(({ name }) => name)];
        const [files, folders] = [new Set(comes), new Set(comes.flatMap(foldersAround))];
        const replaced = [...known.keys()].filter((name) => !touched.has(name) && (folders.has(name) || foldersAround(name).some((folder) => files.has(folder))));
        await putEntries(project, index, replaced.map((name) => [name]));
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
          return mine?.blob === next?.blob && mine?.mode === next?.mode ? [] : [{ name, now: mine, next, about: factsOf(abouts.get(name)) }];
        })).flat();
        none(clash.sort(), (files) => `you changed the same place in the meantime: ${files}.`);

        const before = await advance(project, await treeOf(project, index), "The folder before a merge");
        const inSteps = (which: "now" | "next") => steps.filter((step) => step[which] && !isLink(step[which])).map(({ name }) => name);
        await copyOut(project, index, work, "old", inSteps("now"));
        await putEntries(project, index, steps.filter(({ next }) => !next).map(({ name }) => [name]));
        await putEntries(project, index, steps.filter(({ next }) => next).map(({ name, next }) => [name, next]));
        await copyOut(project, index, work, "new", inSteps("next"));
        const after = await commit(project, await treeOf(project, index), [before, theirs], "The folder with the work of an agent");
        const comesFrom = steps.some(({ next }) => !next) ? await movesBetween(project, base, theirs) : new Map<string, string>();
        const taken = await change(project, after, steps, work, rights, comesFrom, isMine, () => gitIn(project, ["update-ref", own, after, before]));
        return { before, after, files: steps.map(({ name }) => name), rights: taken };
      });
    } finally {
      await discard(work);
    }
  });

/** Whether nobody touched a file between two looks at it. */
const isUntouched = (one: Facts | undefined, other: Facts | undefined) => (["size", "mtimeMs", "ino"] as const).every((fact) => one?.[fact] === other?.[fact]);
/** Somebody changed a file after we looked at it. */
class Changed extends Error {}
async function lookAgain(top: string, name: string, was: Facts | undefined): Promise<Stats | undefined> {
  const there = await look(join(top, name));
  if (!isUntouched(factsOf(there), was)) throw new Changed(`${name} changed at this very moment.`);
  return there;
}
/** The folders around a file, from the inside. */
const foldersAround = (name: string): string[] => (dirname(name) === "." ? [] : [dirname(name), ...foldersAround(dirname(name))]);

/** What it takes to put everything back. It is also written down, in case this program or the computer ends in the middle. */
interface Plan {
  /** What tells the folder from another one that is in its place later, such as on another stick with the same letter. */
  folder: string;
  /** The commit that it brings in. */
  after: string;
  steps: Step[];
  /** The rights of all folders around files that go. */
  around: Rights;
  /** Folders that are not there yet, from the inside out. */
  fresh: string[];
}
const planFile = (work: string) => join(work, "plan.json");
async function identityOf(top: string): Promise<string> {
  const { ino, birthtimeMs } = await lstat(top);
  if (birthtimeMs) return `${ino} ${birthtimeMs}`;
  // Some drives don't know when a folder was made. Then the size of the drive tells more than nothing.
  const { type, bsize, blocks } = await statfs(top);
  return `${ino} ${type} ${bsize * blocks}`;
}

/** Where the old and new versions of files are during a merge. Under the other name it stays, because the person can still need the old ones. */
const [working, kept] = ["work-", "kept-"];
export const isKept = (name: string): boolean => name.startsWith(kept) || name.startsWith(working);
/** Signs in such a folder: it must stay, it can go, and the person has heard about it. */
const signs = { stays: "stays", over: "over", told: "told" };
const sign = (work: string, name: string) => writeFile(join(work, name), "");
const hasSign = (work: string, name: string) => succeeds(lstat(join(work, name)));

const staying = new Set<string>();
/** Keeps such a folder, and returns where it is now. */
async function keep(work: string): Promise<string> {
  staying.add(work);
  // Windows doesn't rename it for as long as a virus scanner reads something in there.
  await sign(work, signs.stays).catch(() => {});
  const place = join(dirname(work), basename(work).replace(working, kept));
  for (let tries = 0; tries < 5; tries++) {
    if (await succeeds(rename(work, place))) return place;
    await sleep(200);
  }
  return work;
}
const keepOld = async (work: string) => `As they were before, they are in ${join(await keep(work), "old")}.`;
/** Deletes such a folder, unless it must stay. The plan goes first, so that nobody follows it once more. */
async function discard(work: string): Promise<void> {
  if (staying.has(work) || (await hasSign(work, signs.stays))) return;
  const remove = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 4 });
  await remove(planFile(work)).catch(() => sign(work, signs.over)).catch(() => {});
  await remove(work).catch(() => {});
}

interface HowToPut {
  isProgram?: boolean;
  rights?: number;
  /** How the file was when we decided to do this. */
  was: Facts | undefined;
  /** Is called if this fails after it changed something, with what it left there. If something else is there later, that is the person's. */
  left: (there: Facts | undefined) => void;
}
/** Puts one version of a file in its place. */
async function write({ top, store }: Plain, work: string, { name, now, next, about }: Step, version: "old" | "new", how: HowToPut): Promise<void> {
  const entry = (version === "old" ? now : next)!;
  // Git for Windows would make a text of a link.
  await put(isLink(entry) ? { target: String(await contentOf(store, entry.blob)) } : { file: join(work, version, name) }, top, name, about, how);
}

/** Whether there is exactly this version of a file. Its time and size would not tell that for sure. */
async function holds({ top, store }: Plain, work: string, { name, now, next }: Step, version: "old" | "new", there: Facts | undefined): Promise<boolean> {
  const entry = version === "old" ? now : next;
  if (!entry || !there) return !entry && !there;
  if (isLink(entry) || !there.isFile) return isLink(entry) && !there.isFile && (await readlink(join(top, name))) === String(await contentOf(store, entry.blob));
  const file = join(work, version, name);
  return (await lstat(file)).size === there.size && (await readFile(file)).equals(await readFile(join(top, name)));
}

/**
 * Whether a file holds nothing but blocks of the old and the new version, as after a write that was cut off. Where the
 * system didn't get to write, there are zeros. The time of a file would not tell that: one that is moved or copied
 * into the folder can bring an old time along.
 */
async function isCutOff({ top }: Plain, work: string, { name, now, next }: Step, there: Facts | undefined): Promise<boolean> {
  if (!there?.isFile) return !there;
  const nothing = Buffer.alloc(0);
  const contentIn = (version: "old" | "new", entry: Entry | undefined) => (entry && !isLink(entry) ? readFile(join(work, version, name)) : nothing);
  const versions = [await contentIn("old", now), await contentIn("new", next), nothing];
  if (there.size > Math.max(...versions.map(({ length }) => length))) return false;
  const found = await readFile(join(top, name));
  const zeros = Buffer.alloc(512);
  for (let start = 0; start < found.length; start += zeros.length) {
    const part = found.subarray(start, start + zeros.length);
    const isFrom = (version: Buffer) => {
      const same = version.subarray(start, start + part.length);
      return part.subarray(0, same.length).equals(same) && part.subarray(same.length).equals(zeros.subarray(same.length, part.length));
    };
    if (!versions.some(isFrom)) return false;
  }
  return true;
}

/**
 * Puts back everything as it was before these steps. What the person saved since then stays: `isTheirs` tells that
 * about a file that is neither the old nor the new one. Returns the names of that, and of what could not be put back.
 */
async function putBack(project: Plain, work: string, { steps, around, fresh }: Pick<Plan, "steps" | "around" | "fresh">, isTheirs: (step: Step, there: Facts | undefined) => boolean | Promise<boolean>): Promise<{ saved: string[]; lost: string[] }> {
  const { top } = project;
  const [lost, saved, written]: [string[], string[], string[]] = [[], [], []];
  // On Windows, a virus scanner or a program that copies to the cloud can have a file for itself for a moment, above all
  // right after a write. In all, this waits 5 seconds for them.
  let waits = process.platform === "win32" ? 25 : 0;
  // First what makes room, because the drive can be full: new files go, and then those come first that get smaller, or grow the least.
  const growth = new Map<Step, number>();
  const atFirst = new Map<Step, Facts | undefined>();
  for (const step of steps) {
    await look(join(top, step.name)).then((there) => atFirst.set(step, factsOf(there)), () => {});
    growth.set(step, step.now ? (step.about?.size ?? 0) - (atFirst.get(step)?.size ?? 0) : -Infinity);
  }
  for (const step of [...steps].sort((one, other) => (growth.get(one)! < growth.get(other)! ? -1 : 1))) {
    const { name, now, about } = step;
    const place = join(top, name);
    const lookThere = async () => {
      const found = await look(place);
      // Only folders of ours can have come here.
      return found?.isDirectory() ? undefined : factsOf(found);
    };
    /** How it was at first, or how our own last try left it, which can be half of it. */
    let known: { there: Facts | undefined } | undefined;
    let isOurs = false;
    const restore = async () => {
      const there = await lookThere();
      // What is not there any more can have been behind a link of ours that is gone by now.
      known ??= { there: there && atFirst.has(step) ? atFirst.get(step) : there };
      const setTimes = async () => about && (await lutimes(place, about.atimeMs / 1000, about.mtimeMs / 1000).catch(() => {}));
      if (await holds(project, work, step, "old", there)) {
        if (there && there.mtimeMs !== about?.mtimeMs) await setTimes();
        return there?.isFile && about && there.mode !== about.mode ? chmod(place, about.mode & 0o7777) : undefined;
      }
      // What changes in this time is the person's, whatever it is.
      if (!isUntouched(known.there, there)) return void saved.push(name);
      if (!isOurs && !(await holds(project, work, step, "new", there)) && (await isTheirs(step, there))) return void saved.push(name);
      isOurs = true;
      if (!now) {
        await lookAgain(top, name, there);
        return void (await unlink(place).catch(isGone));
      }
      for (const folder of foldersAround(name).reverse()) {
        const isNew = await mkdir(join(top, folder)).then(() => true, () => false);
        // The person must still be able to use it.
        if (isNew) await chmod(join(top, folder), ((around[folder] ?? 0o777) & 0o7777) | 0o700).catch(() => {});
      }
      await removeEmpty(place);
      await write(project, work, step, "old", { rights: about && about.mode & 0o777, was: there, left: (there) => (known = { there }) });
      await setTimes();
      if (about?.isFile) written.push(name);
    };
    const restoreInTime = (): Promise<void> => restore().catch(async (error) => {
      if (!(error instanceof Changed)) {
        if (!isClosed(error) || waits-- <= 0) throw error;
        await sleep(200);
      }
      return restoreInTime();
    });
    // Where a link led to is in no file.
    await restoreInTime().catch(async () => lost.push(now && isLink(now) ? `${name}, a link to ${await contentOf(project.store, now.blob)}` : name));
  }
  for (const folder of fresh) await rmdir(join(top, folder)).catch(() => {});
  for (const [folder, mode] of Object.entries(around)) {
    const about = await look(join(top, folder)).catch(() => undefined);
    if (about?.isDirectory() && about.mode !== mode) await chmod(join(top, folder), mode & 0o7777).catch(() => {});
  }
  await forAll(written, 16, (name) => settle(join(top, name)));
  return { saved, lost };
}

const readPlan = async (work: string): Promise<Plan | undefined> => JSON.parse(await readFile(planFile(work), "utf8"));
/** Whether a merge into this very folder was cut off, also if it had another name then. */
export async function wasCutOffIn({ top, store }: Plain): Promise<boolean> {
  const works = (await readdir(store).catch(() => [])).filter((name) => name.startsWith(working));
  const folders = await Promise.all(works.map((name) => readPlan(join(store, name)).then((plan) => plan?.folder).catch(() => undefined)));
  return folders.some(Boolean) && folders.includes(await identityOf(top));
}

/**
 * Puts a folder back as it was before a merge that this program or the computer didn't live to end. Returns what the
 * person should know about that, if there was one.
 */
export async function mend(project: Plain): Promise<string | undefined> {
  const { top, store } = project;
  const halfDone = async () => (await readdir(store).catch(() => [])).filter((name) => name.startsWith(working));
  if ((await halfDone()).length === 0) return undefined;
  // Another window can be in the middle of it right now. Then this waits until it is done.
  return withStore(store, async () => {
    const said: string[] = [];
    for (const name of await halfDone()) {
      const work = join(store, name);
      const about = `Teletraan I was ended in the middle of a merge into ${top}.`;
      if (await hasSign(work, signs.stays)) {
        await keep(work);
        continue;
      }
      // If it is there and nobody can look at it, the old versions must not go.
      const isOver = !(await look(planFile(work)).catch(() => true)) || (await hasSign(work, signs.over));
      const plan = isOver ? undefined : await readPlan(work).catch(() => undefined);
      if (!isOver && !plan) {
        said.push(`${about} Its notes can't be read any more, so nothing was put back, and some files may be half done. ${await keepOld(work)}`);
        continue;
      }
      // Without a plan, it had not begun. And once the folder's branch has it, everything was in.
      if (plan && !(await succeeds(gitIn(project, ["merge-base", "--is-ancestor", plan.after, own])))) {
        if ((await identityOf(top).catch(() => undefined)) !== plan.folder) {
          // It can come back, such as the first of two sticks with the same letter.
          if (!(await hasSign(work, signs.told))) said.push(`${about} There is another folder in that place now, so nothing was put back. When the first one is there again, that happens at the next start. The files as they were before are in ${join(work, "old")}.`);
          await sign(work, signs.told).catch(() => {});
          continue;
        }
        // After a power cut, not all of the copies have to be on the disk. The old ones have, and the new ones are in the store.
        const names = plan.steps.filter(({ next }) => next && !isLink(next)).map(({ name }) => name);
        await withIndex(store, undefined, async (index) => {
          await gitIn(project, ["read-tree", plan.after], { GIT_INDEX_FILE: index });
          await copyOut(project, index, work, "new", names);
        }).catch(() => {});
        const half = new Set<string>();
        const { saved, lost } = await putBack(project, work, plan, async (step, there) => {
          if (!(await isCutOff(project, work, step, there))) return true;
          if (!there?.size) return false;
          // It looks the same when the person took away the end of it. So what is in it stays, too, if there is room for it.
          const copy = join(work, "half", step.name);
          await mkdir(dirname(copy), { recursive: true }).then(() => copyFile(join(top, step.name), copy)).then(() => half.add(step.name), (error) => {
            if (isClosed(error)) throw error;
          });
          return false;
        });
        const isWhole = saved.length + lost.length === 0;
        const folder = isWhole && half.size === 0 ? "" : await keep(work);
        said.push([
          about,
          isWhole && "Your files are as they were before it, and the work is still in its copy.",
          lost.length > 0 && `These files could not be put back: ${listed(lost)}.`,
          saved.length > 0 && `These hold something else by now, so they stay as they are: ${listed(saved)}.`,
          !isWhole && `As they were before, they are in ${join(folder, "old")}.`,
          half.size > 0 && `These were only half written: ${listed([...half])}. If you shortened one of them yourself, that version is in ${join(folder, "half")}.`,
        ].filter(Boolean).join(" "));
      }
      await discard(work);
    }
    // Nobody else works with one of these right now.
    for (const name of await readdir(store)) if (name.startsWith("index-")) await rm(join(store, name), { force: true }).catch(() => {});
    return said.join("\n") || undefined;
  });
}

/**
 * Takes all steps, or none. The old and new versions of all files are in `work`. A file that moves is one that goes and
 * one that comes, and it stays as private as it was, together with a new folder around it. Returns the rights of what is gone.
 */
async function change(project: Plain, after: string, steps: Step[], work: string, rights: Rights, comesFrom: Map<string, string>, isMine: () => Promise<boolean>, finish: () => Promise<unknown>): Promise<Rights> {
  const { top } = project;
  const [going, coming] = [steps.filter(({ next }) => !next), steps.filter(({ next }) => next)];
  const plan: Plan = { folder: await identityOf(top), after, steps, around: {}, fresh: [] };
  const begun: Step[] = [];
  /** What our own writes left of the files that they stopped in. Anything else that is neither old nor new is the person's. */
  const half = new Map<string, Facts | undefined>();
  const goOn = async () => {
    if (!(await isMine())) throw new Error("Another window took over.");
  };
  const begin = async (step: Step) => {
    await goOn();
    // The person can have saved it a moment ago.
    await lookAgain(top, step.name, step.about);
    begun.push(step);
  };
  const allAround = (folder: string): number => foldersAround(`${folder}/x`).reduce((all, folder) => all & (plan.around[folder] ?? 0o777), 0o777);
  try {
    // Such as when Word has it open. It's better to know that before the first one changes.
    await forAll(steps.filter(({ about }) => about?.isFile), 16, async ({ name, about }) => {
      const canWrite = (about!.mode & 0o200) !== 0;
      await (await open(join(top, name), canWrite ? "r+" : "r")).close();
      // This changes nothing, but it fails if the file belongs to someone else, who alone can make it writable.
      if (!canWrite) await chmod(join(top, name), about!.mode & 0o7777);
    });
    for (const folder of new Set(going.flatMap(({ name }) => foldersAround(name)))) {
      const about = await look(join(top, folder));
      if (about) plan.around[folder] = about.mode;
    }
    const needed = new Set(coming.flatMap(({ name }) => foldersAround(name)));
    for (const folder of needed) if (!(await look(join(top, folder)))?.isDirectory()) plan.fresh.push(folder);
    plan.fresh.sort((one, other) => other.length - one.length);
    // All of this must be on the disk for sure before the first file changes.
    await forAll(steps.filter(({ now }) => now && !isLink(now)), 16, ({ name }) => settle(join(work, "old", name)));
    await writeFile(planFile(work), JSON.stringify(plan), { flush: true });
    const fresh = new Set(plan.fresh);

    const gone: Rights = {};
    /** The rights of the files that go, and of all folders around them, by what is in them. */
    const [moves, byName] = [new Map<string, { file: number; around: number }>(), new Map<string, { file: number; around: number }>()];
    for (const { name, now, about } of going) {
      const [file, around, same] = [about?.mode ?? 0o777, allAround(dirname(name)), moves.get(now!.blob)];
      moves.set(now!.blob, { file: file & (same?.file ?? 0o777), around: around & (same?.around ?? 0o777) });
      byName.set(name, { file, around });
      if (isPrivate(file)) gone[name] = file & 0o777;
    }
    /** Makes the folders around a file. */
    const makeRoom = async (name: string, inside: number) => {
      await mkdir(dirname(join(top, name)), { recursive: true });
      for (const folder of foldersAround(name).filter((folder) => fresh.has(folder))) {
        const allowed = rights[`${folder}/`] ?? (folder === dirname(name) ? inside : 0o777);
        // The person must still be able to use it.
        if (isPrivate(allowed)) await chmod(join(top, folder), (await lstat(join(top, folder))).mode & (allowed | 0o700)).catch(() => {});
      }
      await removeEmpty(join(top, name));
    };
    await forAll(going, 16, async (step) => {
      await begin(step);
      await unlink(join(top, step.name));
    });
    // One that something else comes into stays, with its rights and all.
    for (const { name } of going) for (const folder of await removeEmptied(top, name, needed)) gone[`${folder}/`] = plan.around[folder]! & 0o777;
    // Links come last, one by one. Where capitals don't count, one of them could lead away what comes after it.
    for (const [group, atOnce] of [[coming.filter(({ next }) => !isLink(next!)), 16], [coming.filter(({ next }) => isLink(next!)), 1]] as const) {
      await forAll(group, atOnce, async (step) => {
        const { name, now, next } = step;
        const inWay = await onTheWay(top, name);
        if (inWay) throw new Error(`${inWay} is in the way of ${name}.`);
        const known = moves.get(next!.blob) ?? byName.get(comesFrom.get(name)!) ?? { file: 0o777, around: 0o777 };
        await makeRoom(name, known.around);
        await begin(step);
        const allowed = rights[name] ?? (fresh.has(dirname(name)) ? known.file : known.file & known.around);
        await write(project, work, step, "new", { isProgram: now && runs(now) !== runs(next!) ? runs(next!) : undefined, rights: allowed, was: step.about, left: (there) => half.set(name, there) });
      });
    }
    // Once this is noted as done, the old versions go.
    await forAll(coming.filter(({ next }) => !isLink(next!)), 16, ({ name }) => settle(join(top, name)));
    await goOn();
    await finish();
    return gone;
  } catch (error) {
    if (!(await isMine())) {
      // That one puts back what was done, or did already. Two at once would only get into each other's way.
      staying.add(work);
      throw new Error("Another window of Teletraan I took over in the middle of this merge, because this one stood still for too long. It puts back what was done until then. Try the merge again.");
    }
    const { message } = error as Error;
    const { saved, lost } = await putBack(project, work, { ...plan, steps: begun }, ({ name }, there) => !half.has(name) || !isUntouched(half.get(name), there));
    const but = saved.length > 0 ? ` You saved these at the same moment, and they stay as you saved them: ${listed(saved)}.` : "";
    // One that the person saved can have been half written when they opened it.
    const old = lost.length + saved.length > 0 ? ` ${await keepOld(work)}` : "";
    if (lost.length > 0) throw new Error(`Something went wrong, and these files could not be put back: ${listed(lost)}.${but}${old}\n${message}`);
    const why = isClosed(error as Error) ? " Another program may have a file open, or it is not yours to change." : "";
    throw new Error(`Nothing was changed, because not everything could be written.${why}${but}${old}\n${message}`);
  }
}

/** Whether not everyone on this computer may read it. Windows has no such rights. */
const isPrivate = (mode: number) => (mode & 0o044) !== 0o044;
/** Whoever may read it may also run it. */
const running = (mode: number) => mode | ((mode & 0o444) >> 2);

/**
 * Puts a version of a file in its place, or a link to a target. What was there keeps its rights and its other
 * properties, because only the content changes. A new one can be read by no more people than `rights` says.
 */
async function put(from: { file: string } | { target: string }, top: string, name: string, about: Facts | undefined, { isProgram, rights = 0o777, was, left }: HowToPut): Promise<void> {
  const place = join(top, name);
  // Where nothing was before, something that is there now is not ours to write over.
  const old = about && (await lookAgain(top, name, was));
  // Another name for the same file can be outside of this folder.
  const stays = "file" in from && old?.isFile() && old.nlink === 1;
  if (old && !stays) await unlink(place);
  /** The system's number for the file that has something of ours in it. None, if we made it and could not look at it. */
  let ours: { ino?: number } | undefined;
  try {
    if ("target" in from) return await symlink(from.target, place);
    if (stays && old && !(old.mode & 0o200)) await chmod(place, old.mode | 0o200);
    const version = await lstat(from.file);
    const mode = (rights | 0o600) & 0o666;
    // Opened once for all of this, so that nobody can get in between.
    const file = await open(place, stays ? "r+" : "wx", version.mode & 0o100 ? running(mode) : mode);
    if (!stays) ours = {};
    try {
      const there = stays ? await lookAgain(top, name, was) : await look(place);
      if (!stays) ours = { ino: there?.ino };
      // Before the rest, so that the last thing that happens to the content is a write. The person can save it right after that.
      if (stays && old && old.size > version.size) {
        await file.truncate(version.size);
        ours = { ino: there?.ino };
      }
      const into = file.createWriteStream();
      await pipeline(createReadStream(from.file), into).finally(() => into.bytesWritten > 0 && (ours = { ino: there?.ino }));
      await file.close();
    } finally {
      await file.close().catch(() => {});
    }
  } catch (error) {
    // Many programs save a new file, and give it the name of the old one. Then ours is not in this place any more.
    const there = ours && (await look(place).catch(() => undefined));
    if (there && (ours!.ino === undefined ? there.size === 0 : there.ino === ours!.ino)) left(factsOf(there));
    else if (old && !stays) left(undefined);
    throw error;
  }
  if (!about?.isFile) return;
  const wanted = isProgram === undefined ? about.mode : isProgram ? running(about.mode) : about.mode & ~0o111;
  // Some drives don't know rights.
  await chmod(place, wanted & 0o7777).catch(() => {});
}

/** Removes folders that hold nothing but such folders. */
async function removeEmpty(folder: string): Promise<void> {
  if (!(await look(folder))?.isDirectory()) return;
  for (const name of await readdir(folder)) await removeEmpty(join(folder, name));
  await rmdir(folder);
}

/** Removes the folders around a file that is gone, if nothing else is in them and nothing else needs them. Returns which. */
async function removeEmptied(top: string, name: string, needed: Set<string>): Promise<string[]> {
  const removed: string[] = [];
  for (const folder of foldersAround(name)) {
    if (needed.has(folder) || !(await rmdir(join(top, folder)).then(() => true, () => false))) break;
    removed.push(folder);
  }
  return removed;
}
