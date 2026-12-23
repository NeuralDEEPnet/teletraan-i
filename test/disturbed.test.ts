import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { alone, allDone } from "../src/store.ts";
import { createWorkspace, keepChanges, lastMerge, mendFolder, mergeBranch, newsOf, standing, undoMerge, type Workspace } from "../src/workspace.ts";
import { git, putFiles, setup, until, useOwnHome } from "./setup.ts";

useOwnHome();
const isWindows = process.platform === "win32";

/** What else happens when Teletraan I opens a file to write in it, reads it, or has just taken it away. By the file's path. */
const [whenOpened, whenRead, whenGone] = [new Map<string, (open: () => Promise<FileHandle>) => Promise<FileHandle>>(), new Map<string, () => void>(), new Map<string, () => void>()];
const real = { ...fs };
fs.open = (path, flags, mode) => {
  const go = () => real.open(path, flags, mode);
  return (flags === "r+" && whenOpened.get(String(path))?.(go)) || go();
};
fs.readFile = (async (path, options) => {
  whenRead.get(String(path))?.();
  return real.readFile(path, options);
}) as typeof fs.readFile;
fs.unlink = async (path) => {
  await real.unlink(path);
  whenGone.get(String(path))?.();
};
syncBuiltinESMExports();
const inUse = () => Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
/** Has the second opening of a file stop after this many bytes. The first one is only a look at whether it can be written. */
const stopsAfter = (bytes: number, then = () => {}) => {
  let times = 0;
  return async (open: () => Promise<FileHandle>) => {
    const file = await open();
    if (++times !== 2) return file;
    const write = file.write.bind(file) as (part: Uint8Array) => Promise<{ bytesWritten: number; buffer: Uint8Array }>;
    let left = bytes;
    file.write = (async (chunk: Uint8Array) => {
      if (left === 0) {
        then();
        throw inUse();
      }
      const { bytesWritten } = await write(chunk.subarray(0, left));
      left -= bytesWritten;
      return { bytesWritten, buffer: chunk };
    }) as typeof file.write;
    return file;
  };
};
/** Saves as many programs do: a new file that gets the name of the old one. */
const saveAsNew = (place: string, text: string) => {
  writeFileSync(`${place}~`, text);
  renameSync(`${place}~`, place);
};

describe("a merge that something gets into the way of", { concurrency: 4, timeout: 300_000 }, () => {
  const files = { "a.txt": "a\n", "b.txt": "b\n", "gone.txt": "gone\n", "old/deep/c.txt": "c\n", "turns": "file\n" };
  const work = { "a.txt": "new\n", "b.txt": "new\n", "new/deep/d.txt": "d\n", "new/e.txt": "e\n", "turns/into/a/folder.txt": "x\n" };
  /** A plain folder, and work that is ready to go into it. */
  const open = async (t: TestContext) => {
    const { home, worktrees } = setup(t);
    const folder = join(home, "my things");
    mkdirSync(folder);
    putFiles(folder, files);
    const workspace = await createWorkspace(folder, "heron-1", worktrees);
    for (const name of ["gone.txt", "old", "turns"]) rmSync(join(workspace.path, name), { recursive: true });
    putFiles(workspace.path, work);
    await keepChanges(workspace, "Work");
    const all = () => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map(({ parentPath, name }) => join(parentPath, name)).sort().map((path) => [path.slice(folder.length + 1).replaceAll("\\", "/"), readFileSync(path, "utf8")]));
    // Also what is in them: a new file is there, and empty, a moment before that.
    const isIn = () => Object.entries(work).every(([name, text]) => existsSync(join(folder, name)) && readFileSync(join(folder, name), "utf8") === text);
    /** Has Git try the last step of a merge for this long, and then fail. All files are written by then. */
    const hold = (seconds: number) => {
      git(workspace.commonDir, "config", "core.filesRefLockTimeout", String(seconds * 1000));
      const lock = join(workspace.commonDir, "refs/heads/folder.lock");
      writeFileSync(lock, "");
      return () => rmSync(lock, { force: true });
    };
    return { folder, worktrees, workspace, all, isIn, hold };
  };
  /** Merges in a program of its own, as another window would. */
  const elsewhere = (folder: string, workspace: Workspace) => {
    const code = `
      process.on("message", () => process.send("still", () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)));
      process.channel.unref();
      const { mergeBranch } = await import(${JSON.stringify(new URL("../src/workspace.ts", import.meta.url).href)});
      await mergeBranch(${JSON.stringify(folder)}, ${JSON.stringify(workspace)}, "Work");`;
    const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe", "ipc"], detached: !isWindows });
    let said = "";
    child.stderr!.on("data", (text) => (said += text));
    const ended = new Promise<string>((resolve) => child.once("close", () => resolve(said)));
    /** Ends it at once, with all that it started, as a power cut would. */
    const cut = async () => {
      // Windows ends its Git first. It must not have the time to notice that, and begin to put things back.
      child.send("Stand still");
      await once(child, "message");
      if (isWindows) spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)]);
      else process.kill(-child.pid!, "SIGKILL");
      await ended;
      // A Git that started while taskkill made its list is not on it. It would wait for its turn, and finish the merge after all.
      const itsGit = `Get-CimInstance Win32_Process -Filter "name='git.exe'" | Where-Object { $_.CommandLine -like '*${basename(dirname(folder))}*' }`;
      if (isWindows) spawnSync("powershell.exe", ["-NoProfile", "-Command", `while ($left = ${itsGit}) { $left | ForEach-Object { Stop-Process -Force -Id $_.ProcessId -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 50 }`], { timeout: 60_000 });
    };
    return { ended, cut };
  };

  /** Gives a folder another name. Windows refuses that until the Git that was cut off in there is really gone. */
  const rename = (from: string, to: string) => until(() => {
    try {
      renameSync(from, to);
      return true;
    } catch (error) {
      if (!isWindows) throw error;
    }
  }, `${from} to be free`);

  test("what the person saves in that moment stays, and the rest is put back", async (t) => {
    const { folder, workspace, all, isIn, hold } = await open(t);
    const free = hold(4);
    const merging = mergeBranch(folder, workspace, "Work");
    const failed = assert.rejects(merging, /^Error: Nothing was changed, because not everything could be written\. You saved these at the same moment, and they stay as you saved them: new\/e\.txt, b\.txt\. As they were before, they are in .*old\.\n/);
    await until(isIn);
    putFiles(folder, { "b.txt": "mine\n", "new/e.txt": "mine too\n", "own.txt": "own\n" });
    await failed;
    assert.deepEqual(all(), { ...files, "b.txt": "mine\n", "new/e.txt": "mine too\n", "own.txt": "own\n" });
    assert.deepEqual(readdirSync(join(folder, "new")), ["e.txt"], "a folder that nobody needs is gone");
    free();
    await assert.rejects(mergeBranch(folder, workspace), /new\/e\.txt/, "nobody asked for that one to go");
  });

  test("when the computer goes off in the middle, the folder is put back at the next start", async (t) => {
    const { folder, workspace, all, isIn, hold } = await open(t);
    const long = new Date("2020-01-02T03:04:05Z");
    utimesSync(join(folder, "a.txt"), long, long);
    const free = hold(60);
    const { cut } = elsewhere(folder, workspace);
    await until(isIn);
    await cut();
    free();
    assert.equal(all()["a.txt"], "new\n", "half done");
    // Another program that starts then doesn't wait long for one that is gone.
    assert.match((await mendFolder(folder))!, /^Teletraan I was ended in the middle of a merge into .*my things\. Your files are as they were before it, and the work is still in its copy\.$/);
    assert.deepEqual([all(), readdirSync(folder).sort()], [files, ["a.txt", "b.txt", "gone.txt", "old", "turns"]]);
    assert.equal(statSync(join(folder, "a.txt")).mtimeMs, long.getTime());
    assert.deepEqual([await mendFolder(folder), await lastMerge(folder), await standing(workspace, folder)], [undefined, undefined, "only here"]);

    // Once more, and this time the person goes on with a file before that.
    const again = hold(60);
    const second = elsewhere(folder, workspace);
    await until(isIn);
    await second.cut();
    again();
    await sleep(4500);
    putFiles(folder, { "b.txt": "mine\n" });
    const said = (await mendFolder(folder))!;
    assert.match(said, /These hold something else by now, so they stay as they are: b\.txt\. As they were before, they are in .*old\.$/);
    assert.deepEqual(all(), { ...files, "b.txt": "mine\n" });
    assert.equal(readFileSync(join(said.match(/they are in (.*)\.$/)![1]!, "b.txt"), "utf8"), "b\n");
    putFiles(folder, { "b.txt": "b\n" });
    await mergeBranch(folder, workspace, "Work");
    assert.deepEqual(all(), work);
    await undoMerge(folder);
    assert.deepEqual(all(), files);
  });

  test("after that, a file of the person's stays whatever its time is, and one that is half written doesn't", async (t) => {
    const { folder, workspace, all, isIn, hold } = await open(t);
    const [old, next] = ["old line\n", "new line, longer\n"].map((line) => line.repeat(300)) as [string, string];
    putFiles(folder, { "long.txt": old });
    const second = await createWorkspace(folder, "swift-1", join(folder, "../copies"));
    for (const name of ["gone.txt", "old", "turns"]) rmSync(join(second.path, name), { recursive: true });
    putFiles(second.path, { ...work, "long.txt": next });
    await keepChanges(second, "Work");
    const free = hold(60);
    const { cut } = elsewhere(folder, second);
    await until(() => isIn() && all()["long.txt"] === next);
    await cut();
    free();
    // It got as far as this, and then there are zeros where the system had not written yet.
    const half = Buffer.concat([Buffer.from(next.slice(0, 1024)), Buffer.from(old.slice(1024)), Buffer.alloc(100)]);
    writeFileSync(join(folder, "long.txt"), half);
    // A file that is moved into a folder brings its time along.
    const long = new Date("2020-01-02T03:04:05Z");
    putFiles(folder, { "a.txt": "a backup of mine\n", "new/e.txt": "the only one\n" });
    for (const name of ["a.txt", "new/e.txt"]) utimesSync(join(folder, name), long, long);
    // This puts the folder back first, and nobody looks at that right now. So the person hears it later, once.
    const third = await createWorkspace(folder, "plover-1", join(folder, "../copies"));
    const news = (await newsOf(folder))!;
    assert.match(news, /^Teletraan I was ended in the middle of a merge into .* These hold something else by now, so they stay as they are: (a\.txt, new\/e\.txt|new\/e\.txt, a\.txt)\. As they were before, they are in .* These were only half written: long\.txt\. If you shortened one of them yourself, that version is in .*half\.$/);
    assert.deepEqual(readFileSync(join(news.match(/that version is in (.*)\.$/)![1]!, "long.txt")), half);
    assert.equal(readFileSync(join(third.path, "long.txt"), "utf8"), old);
    assert.equal(await mendFolder(folder), undefined);
    assert.deepEqual(all(), { ...files, "long.txt": old, "a.txt": "a backup of mine\n", "new/e.txt": "the only one\n" });
    assert.equal(await standing(workspace, folder), "only here");
  });

  test("also a file that another program has for itself for a moment is put back", { skip: !isWindows && "Elsewhere, no program can have that" }, async (t) => {
    const { folder, workspace, all, isIn, hold } = await open(t);
    const free = hold(60);
    const { cut } = elsewhere(folder, workspace);
    await until(isIn);
    await cut();
    free();
    const scanner = spawn("powershell.exe", ["-NoProfile", "-Command", `$file = [IO.File]::Open('${join(folder, "a.txt")}', 'Open', 'ReadWrite', 'None'); 'open'; Start-Sleep 3; $file.Close()`]);
    await once(scanner.stdout, "data");
    assert.match((await mendFolder(folder))!, /Your files are as they were before it, and the work is still in its copy\.$/);
    assert.deepEqual(all(), files);
  });

  /** Tries a merge that something of the person's gets in the way of, and looks whether that stays. */
  const staysMine = async (t: TestContext, prepare: (place: string) => void, name = "a.txt") => {
    const { folder, workspace, all } = await open(t);
    prepare(join(folder, name));
    const said = await mergeBranch(folder, workspace, "Work").then(() => "", String);
    assert.match(said, new RegExp(`^Error: Nothing was changed, because not everything could be written\\..* You saved these at the same moment, and they stay as you saved them: ${name}\\. As they were before, they are in .*old\\.\n`));
    assert.deepEqual(all(), { ...files, [name]: "mine\n" });
    assert.equal(readFileSync(join(said.match(/they are in (.*)\.\n/)![1]!, name), "utf8"), files[name as keyof typeof files]);
  };

  test("what the person saves stays when their program has the file for itself right then", (t) => staysMine(t, (place) => {
    let times = 0;
    whenOpened.set(place, async (open) => {
      if (++times !== 2) return open();
      writeFileSync(place, "mine\n");
      throw inUse();
    });
  }));

  test("it stays also when our write got the file, and could not change anything", (t) => staysMine(t, (place) => whenOpened.set(place, stopsAfter(0, () => writeFileSync(place, "mine\n")))));

  test("it stays also when it takes the place of the file that we write into", { skip: isWindows && "Not every Windows lets a program do that" }, (t) =>
    staysMine(t, (place) => whenOpened.set(place, stopsAfter(2, () => saveAsNew(place, "mine\n")))));

  test("it stays also when it comes right after we took the old file away", (t) => staysMine(t, (place) => {
    // This has a second name, so its content can't just change.
    linkSync(place, join(dirname(place), "../second name"));
    whenGone.set(place, () => writeFileSync(place, "mine\n"));
  }));

  test("it stays also when it comes between the last look and the write", (t) => staysMine(t, (place) => {
    let times = 0;
    whenOpened.set(place, async (open) => {
      if (++times === 2) writeFileSync(place, "mine\n");
      return open();
    });
  }));

  test("a file that a write stopped in is put back, unless the person saves it before that", async (t) => {
    const { folder, workspace, all } = await open(t);
    const [first, second] = [join(folder, "a.txt"), join(folder, "b.txt")];
    whenOpened.set(second, stopsAfter(2));
    await assert.rejects(mergeBranch(folder, workspace, "Work"), /^Error: Nothing was changed, because not everything could be written\. Another program may have a file open, or it is not yours to change\.\n/);
    assert.deepEqual(all(), files);

    whenOpened.set(second, stopsAfter(2));
    let times = 0;
    whenOpened.set(first, (open) => {
      // This one is put back before the other one. The third time is for that.
      if (++times === 3) writeFileSync(second, "mine\n");
      if (times === 3) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      return open();
    });
    const said = await mergeBranch(folder, workspace, "Work").then(() => "", String);
    assert.match(said, /^Error: Something went wrong, and these files could not be put back: a\.txt\. You saved these at the same moment, and they stay as you saved them: b\.txt\. As they were before, they are in .*old\.\n/);
    assert.deepEqual(all(), { ...files, "a.txt": "new\n", "b.txt": "mine\n" });
    const kept = said.match(/they are in (.*)\.\n/)![1]!;
    assert.deepEqual(["a.txt", "b.txt"].map((name) => readFileSync(join(kept, name), "utf8")), ["a\n", "b\n"]);
  });

  test("what the person saves stays also while this waits for a file to be free", { skip: !isWindows && "Elsewhere, this doesn't wait" }, async (t) => {
    const { folder, workspace, all, isIn, hold } = await open(t);
    const free = hold(60);
    const { cut } = elsewhere(folder, workspace);
    await until(isIn);
    await cut();
    free();
    const place = join(folder, "a.txt");
    whenOpened.set(place, async () => {
      whenOpened.delete(place);
      // This looks as if a write of ours was cut off in it. And then a virus scanner has it for itself.
      writeFileSync(place, "ne");
      // The turn of this one hasn't come yet.
      writeFileSync(join(folder, "b.txt"), "n");
      whenRead.set(place, () => {
        whenRead.delete(place);
        throw inUse();
      });
      throw inUse();
    });
    assert.match((await mendFolder(folder))!, /These hold something else by now, so they stay as they are: a\.txt, b\.txt\./);
    assert.deepEqual([whenRead.has(place), all()], [false, { ...files, "a.txt": "ne", "b.txt": "n" }]);
  });

  test("it is put back in the folder that it was, and not in another one that is there now", async (t) => {
    const { folder, workspace, all, isIn, hold } = await open(t);
    const free = hold(60);
    const { cut } = elsewhere(folder, workspace);
    await until(isIn);
    await cut();
    free();
    // As with a second stick that has the same letter.
    const away = `${folder} away`;
    await rename(folder, away);
    putFiles(folder, { "a.txt": "another a\n", "new/e.txt": "another e\n" });
    assert.match((await mendFolder(folder))!, /There is another folder in that place now, so nothing was put back\./);
    assert.equal(await mendFolder(folder), undefined, "once is enough");
    assert.deepEqual(all(), { "a.txt": "another a\n", "new/e.txt": "another e\n" });
    // The first one is known by its new name, too.
    assert.match((await mendFolder(away))!, /Your files are as they were before it/);
    rmSync(folder, { recursive: true });
    await rename(away, folder);
    assert.deepEqual([all(), await mendFolder(folder)], [files, undefined]);
  });

  test("two windows wait for each other, and nobody leaves before a merge is done", async (t) => {
    const { folder, worktrees, workspace, all, isIn, hold } = await open(t);
    const free = hold(60);
    const { ended } = elsewhere(folder, workspace);
    await until(isIn);
    // An agent that starts here now would get half of it.
    const other = createWorkspace(folder, "swift-1", worktrees);
    assert.equal(await Promise.race([other.then(() => "began"), sleep(1000).then(() => "waits")]), "waits");
    free();
    assert.equal(await ended, "");
    assert.deepEqual([all(), readdirSync((await other).path).sort()], [work, [".git", "a.txt", "b.txt", "new", "turns"]]);
    assert.equal((await lastMerge(folder))?.title, "Work");

    let isBack = false;
    void undoMerge(folder).then(() => (isBack = true));
    await sleep(1);
    await allDone();
    assert.deepEqual([isBack, all()], [true, files]);
  });

  test("a sign that a program left behind doesn't keep others out, and one that is in use does", async (t) => {
    const lock = join(setup(t).home, "door.lock");
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    const { hostname } = await import("node:os");
    writeFileSync(lock, `abc ${pid} ${hostname()}`);
    const order: string[] = [];
    const visit = (name: string) => alone(lock, async () => {
      order.push(`${name} in`);
      await sleep(50);
      order.push(`${name} out`);
    });
    await Promise.all(["one", "two", "three"].map(visit));
    assert.equal(order.length, 6);
    for (const index of [0, 2, 4]) assert.equal(order[index]!.split(" ")[0], order[index + 1]!.split(" ")[0], order.join());
    assert.equal(existsSync(lock), false);
    await assert.rejects(alone(lock, async () => assert.fail("no")), /no/);
    assert.deepEqual(readdirSync(join(lock, "..")).filter((name) => name.startsWith("door")), [], "also after a mistake");
  });

  test("a program that is paused keeps its turn, and one that lost it can tell", async (t) => {
    const lock = join(setup(t).home, "door.lock");
    await alone(lock, async (isMine) => {
      assert.equal(await isMine(), true);
      writeFileSync(lock, "someone else");
      await sleep(1100);
      assert.equal(await isMine(), false);
    });
    assert.equal(readFileSync(lock, "utf8"), "someone else", "that mark is not ours to take away");
    rmSync(lock);
    if (isWindows) return;
    const code = `const { alone } = await import(${JSON.stringify(new URL("../src/store.ts", import.meta.url).href)}); await alone(${JSON.stringify(lock)}, () => new Promise((done) => process.stdin.once("data", done))); process.exit();`;
    const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { stdio: ["pipe", "ignore", "inherit"] });
    t.after(() => child.kill("SIGKILL"));
    // Not in the moment between the two, when the file is there and still empty.
    await until(() => existsSync(lock) && readFileSync(lock, "utf8"));
    child.kill("SIGSTOP");
    let isIn = false;
    const waiting = alone(lock, async () => void (isIn = true));
    await sleep(18_000);
    assert.equal(isIn, false);
    child.kill("SIGCONT");
    child.stdin.write("go on");
    await waiting;
  });

  test("a link stays a link, and what it leads to is left alone", { skip: isWindows && "Windows only lets some people make links" }, async (t) => {
    const { home, worktrees } = setup(t);
    const folder = join(home, "my things");
    putFiles(folder, { "a.txt": "a\n", "b.txt": "b\n" });
    symlinkSync("a.txt", join(folder, "link"));
    const long = new Date("2020-01-02T03:04:05Z");
    utimesSync(join(folder, "a.txt"), long, long);
    const workspace = await createWorkspace(folder, "heron-1", worktrees);
    // As Git for Windows is set.
    git(workspace.commonDir, "config", "core.symlinks", "false");
    rmSync(join(workspace.path, "link"));
    await keepChanges(workspace, "Work");
    const lock = join(workspace.commonDir, "refs/heads/folder.lock");
    writeFileSync(lock, "");
    const isRight = () => assert.deepEqual([lstatSync(join(folder, "link")).isSymbolicLink(), readFileSync(join(folder, "link"), "utf8"), statSync(join(folder, "a.txt")).mtimeMs], [true, "a\n", long.getTime()]);
    await assert.rejects(mergeBranch(folder, workspace), /Nothing was changed/);
    isRight();
    rmSync(lock);
    await mergeBranch(folder, workspace, "Work");
    assert.deepEqual(readdirSync(folder).sort(), ["a.txt", "b.txt"]);
    await undoMerge(folder);
    isRight();
  });
});
