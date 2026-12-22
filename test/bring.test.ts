import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { projectAt } from "../src/folder.ts";
import { catchUp, changedFiles, commonDirsOf, createWorkspace, keepChanges, lastMerge, mergeBranch, standing, undoMerge, type Workspace } from "../src/workspace.ts";
import { git, putFiles, setup, useOwnHome } from "./setup.ts";

useOwnHome();
const isWindows = process.platform === "win32";
const isRoot = process.getuid?.() === 0;
const keep = (workspace: Workspace) => keepChanges(workspace, "Work");
const merge = async (folder: string, workspace: Workspace) => (await keep(workspace), await mergeBranch(folder, workspace, "Work"));

describe("work that goes into a plain folder", { concurrency: 4, timeout: 380_000 }, () => {
  const open = async (t: TestContext, files: Record<string, string>) => {
    const { home, worktrees } = setup(t);
    const folder = join(home, "my things");
    mkdirSync(folder);
    putFiles(folder, files);
    const text = (name: string) => readFileSync(join(folder, name), "utf8");
    /** Every file in there, and what it says. */
    const all = () => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map(({ parentPath, name }) => join(parentPath, name)).sort().map((path) => [path.slice(folder.length + 1).replaceAll("\\", "/"), readFileSync(path, "utf8")]));
    return { home, folder, worktrees, text, all, workspace: await createWorkspace(folder, "heron-1", worktrees) };
  };

  test("if it can't all get in, everything is as it was", async (t) => {
    const files = { "a.txt": "a\n", "b.txt": "b\n", "gone.txt": "gone\n", "old/deep/c.txt": "c\n", "turns": "file\n" };
    const { folder, all, workspace } = await open(t, files);
    const long = new Date("2020-01-02T03:04:05Z");
    utimesSync(join(folder, "a.txt"), long, long);
    const store = workspace.commonDir;
    rmSync(join(workspace.path, "gone.txt"));
    rmSync(join(workspace.path, "old"), { recursive: true });
    rmSync(join(workspace.path, "turns"));
    putFiles(workspace.path, { "a.txt": "new\n", "new/deep/d.txt": "d\n", "turns/into/a/folder.txt": "x\n" });
    // The very last step fails: all files are written by then.
    const lock = join(store, "refs/heads/folder.lock");
    writeFileSync(lock, "");
    await assert.rejects(merge(folder, workspace), /^Error: Nothing was changed, because not everything could be written\./);
    assert.deepEqual(all(), files);
    assert.deepEqual(readdirSync(folder).sort(), ["a.txt", "b.txt", "gone.txt", "old", "turns"], "no folder is left over");
    assert.equal(statSync(join(folder, "a.txt")).mtimeMs, long.getTime());
    assert.deepEqual([await lastMerge(folder), await standing(workspace, folder)], [undefined, "only here"]);
    assert.deepEqual(readdirSync(store).filter((name) => /^(work|index)-/.test(name)), [], "nothing of ours is left over");
    rmSync(lock);
    await mergeBranch(folder, workspace);
    assert.deepEqual(all(), { "a.txt": "new\n", "b.txt": "b\n", "new/deep/d.txt": "d\n", "turns/into/a/folder.txt": "x\n" });
    await undoMerge(folder);
    assert.deepEqual(all(), files);
  });

  test("what moves stays as private as it was, and gets its rights back when that is taken back", { skip: isWindows && "Windows has no such rights" }, async (t) => {
    const { folder, text, workspace } = await open(t, { "private/pay.txt": "1\n", "private/scans/a.txt": "a\n", "diary.txt": "d\n", "old.txt": "o\n", "shared/b.txt": "b\n" });
    const rights = (...names: string[]) => names.map((name) => (statSync(join(folder, name)).mode & 0o777).toString(8)).join(" ");
    for (const [name, mode] of [["private", 0o700], ["private/pay.txt", 0o600], ["private/scans", 0o755], ["private/scans/a.txt", 0o644], ["diary.txt", 0o600], ["old.txt", 0o640], ["shared", 0o755], ["shared/b.txt", 0o644]] as const) chmodSync(join(folder, name), mode);
    const before = () => rights("private", "private/pay.txt", "private/scans", "private/scans/a.txt", "diary.txt", "old.txt", "shared", "shared/b.txt");
    const first = before();
    mkdirSync(join(workspace.path, "2024"));
    renameSync(join(workspace.path, "private"), join(workspace.path, "2024/private"));
    renameSync(join(workspace.path, "2024/private/scans/a.txt"), join(workspace.path, "shared/a.txt"));
    renameSync(join(workspace.path, "diary.txt"), join(workspace.path, "2024/diary.txt"));
    rmSync(join(workspace.path, "old.txt"));
    const lock = join(workspace.commonDir, "refs/heads/folder.lock");
    writeFileSync(lock, "");
    await assert.rejects(merge(folder, workspace), /Nothing was changed/);
    assert.equal(before(), first, "also if it doesn't work out");
    rmSync(lock);
    await merge(folder, workspace);
    // The scan is in an open folder now, so it has to be closed itself.
    assert.equal(rights("2024/private", "2024/private/pay.txt", "2024/diary.txt", "shared", "shared/a.txt"), "700 600 600 755 600");
    await undoMerge(folder);
    assert.deepEqual([before(), text("old.txt")], [first.replace(/^(700 600 755) 644/, "$1 600"), "o\n"]);
  });

  test("a closed folder stays closed when all in it is new, and a program stays one when it moves", { skip: isWindows && "Windows has no such rights" }, async (t) => {
    const diary = "a line of a long text\n".repeat(20);
    const { folder, workspace } = await open(t, { "private/a.txt": "a\n", "run.sh": "#!/bin/sh\n", "diary.txt": diary });
    const mode = (name: string) => (statSync(join(folder, name)).mode & 0o777).toString(8);
    chmodSync(join(folder, "private"), 0o700);
    chmodSync(join(folder, "run.sh"), 0o755);
    rmSync(join(workspace.path, "private/a.txt"));
    putFiles(workspace.path, { "private/b.txt": "all new\n" });
    await merge(folder, workspace);
    assert.deepEqual([mode("private"), readdirSync(join(folder, "private"))], ["700", ["b.txt"]]);
    await catchUp(workspace, folder);
    mkdirSync(join(workspace.path, "bin"));
    renameSync(join(workspace.path, "run.sh"), join(workspace.path, "bin/run.sh"));
    chmodSync(join(folder, "diary.txt"), 0o600);
    rmSync(join(workspace.path, "diary.txt"));
    putFiles(workspace.path, { "diary 2026.txt": `${diary}more\n` });
    await merge(folder, workspace);
    assert.deepEqual([mode("bin/run.sh"), mode("diary 2026.txt")], ["755", "600"]);
    await undoMerge(folder);
    assert.deepEqual([mode("run.sh"), mode("diary.txt")], ["755", "600"]);
  });

  test("a name that the system has for another place gets nothing in", { skip: !isWindows && "Only Windows gives short names" }, async (t) => {
    const { folder, workspace } = await open(t, { "a.txt": "a\n" });
    putFiles(workspace.path, { "ALONGN~1/c.txt": "c\n" });
    // The person has that place only now. In the copy, the name would lead there as well.
    putFiles(folder, { "a long name/b.txt": "b\n" });
    const isShort = existsSync(join(folder, "ALONGN~1"));
    const said = await merge(folder, workspace).then(() => "", ({ message }) => message);
    // An administrator can have switched them off for a drive.
    assert.match(said, isShort ? /or that leads somewhere else: ALONGN~1\/c\.txt\./ : /^$/);
    assert.equal(existsSync(join(folder, "a long name/c.txt")), false);
    if (process.env.CI) assert.ok(isShort, "GitHub's computers have them");
  });

  test("a file that is open elsewhere, or a folder that is closed, keeps all of it out", { skip: isRoot && "Nothing is closed to an administrator" }, async (t) => {
    const files = { "a.txt": "a\n", "b/c.txt": "c\n", "gone.txt": "gone\n" };
    const { folder, all, workspace } = await open(t, files);
    rmSync(join(workspace.path, "gone.txt"));
    putFiles(workspace.path, { "a.txt": "new\n", "b/c.txt": "new\n", "b/new.txt": "new\n" });
    await keep(workspace);
    let free = () => chmodSync(join(folder, "b"), 0o700);
    if (isWindows) {
      // As Word does it.
      const word = spawn("powershell.exe", ["-NoProfile", "-Command", `$file = [IO.File]::Open('${join(folder, "b", "c.txt")}', 'Open', 'ReadWrite', 'None'); 'open'; [Console]::In.ReadLine(); $file.Close()`]);
      await new Promise((resolve) => word.stdout.once("data", resolve));
      const ended = new Promise((resolve) => word.once("exit", resolve));
      await assert.rejects(mergeBranch(folder, workspace), /Another program may have a file open/);
      free = () => void word.stdin.end("\n");
      free();
      await ended;
    } else {
      chmodSync(join(folder, "b"), 0o500);
      await assert.rejects(mergeBranch(folder, workspace), /or it is not yours to change/).finally(free);
    }
    assert.deepEqual(all(), files);
    await mergeBranch(folder, workspace);
    assert.deepEqual(all(), { "a.txt": "new\n", "b/c.txt": "new\n", "b/new.txt": "new\n" });
  });

  test("two presses put it in once, and it can be taken back", async (t) => {
    const { folder, text, worktrees, workspace } = await open(t, { "a.txt": "a\n" });
    const other = await createWorkspace(folder, "swift-1", worktrees);
    putFiles(workspace.path, { "a.txt": "new\n" });
    putFiles(other.path, { "b.txt": "b\n" });
    await Promise.all([keep(workspace), keep(workspace), keep(other)]);
    const did = await Promise.all([mergeBranch(folder, workspace), mergeBranch(folder, workspace), mergeBranch(folder, other)]);
    assert.deepEqual(did, [true, false, true]);
    await undoMerge(folder);
    await undoMerge(folder);
    assert.deepEqual([text("a.txt"), readdirSync(folder)], ["a\n", ["a.txt"]]);
    await assert.rejects(undoMerge(folder), /left to take back/);
  });

  test("files that nobody saw are not lost to a folder of that name, or the other way round", async (t) => {
    const { folder, all, workspace, home } = await open(t, { ".gitignore": "results\ndata\n", "results": "mine\n", "data/x.csv": "mine\n", "a.txt": "a\n" });
    const files = all();
    assert.deepEqual(workspace.left!.ignored, ["data", "results"]);
    putFiles(workspace.path, { ".gitignore": "", "results/plot.py": "x\n", "a.txt": "new\n" });
    await assert.rejects(merge(folder, workspace), /already has a file there that the agents did not see: results$/);
    rmSync(join(workspace.path, "results"), { recursive: true });
    putFiles(workspace.path, { "data": "x\n" });
    await assert.rejects(merge(folder, workspace), /did not see: data\/x\.csv$/);
    assert.deepEqual(all(), files);
    if (isWindows) return;
    // Behind a link is another place.
    rmSync(join(folder, "data"), { recursive: true });
    putFiles(home, { "disk/x.csv": "far\n" });
    symlinkSync(join(home, "disk"), join(folder, "data"));
    rmSync(join(workspace.path, "data"));
    putFiles(workspace.path, { "data/x.csv": "new\n" });
    await assert.rejects(merge(folder, workspace), /did not see: data$/);
    assert.deepEqual([readFileSync(join(home, "disk/x.csv"), "utf8"), lstatSync(join(folder, "data")).isSymbolicLink()], ["far\n", true]);
  });

  test("an undo doesn't bring back what the person deleted before the merge", async (t) => {
    const { folder, all, worktrees, workspace } = await open(t, { "a.txt": "a\n" });
    const other = await createWorkspace(folder, "swift-1", worktrees);
    putFiles(workspace.path, { "x/b.txt": "b\n", "y": "y\n" });
    await merge(folder, workspace);
    for (const name of ["x", "y"]) rmSync(join(folder, name), { recursive: true });
    putFiles(other.path, { "x": "a file now\n", "y/c.txt": "in a folder now\n" });
    await merge(folder, other);
    assert.deepEqual(all(), { "a.txt": "a\n", "x": "a file now\n", "y/c.txt": "in a folder now\n" });
    await undoMerge(folder);
    assert.deepEqual(all(), { "a.txt": "a\n" });
  });

  test("all work of an agent that was taken back can come back in", async (t) => {
    const { folder, all, workspace } = await open(t, { "a.txt": "a\n" });
    putFiles(workspace.path, { "one.txt": "1\n" });
    await merge(folder, workspace);
    putFiles(workspace.path, { "two.txt": "2\n", "one.txt": "1\n1\n" });
    await merge(folder, workspace);
    await undoMerge(folder);
    await undoMerge(folder);
    assert.deepEqual(all(), { "a.txt": "a\n" });
    assert.equal(await standing(workspace, folder), "taken back");

    // Also once the agent moved on.
    const { moved, takenBack } = await catchUp(workspace, folder);
    assert.deepEqual([moved, takenBack.length, readdirSync(workspace.path).sort()], [true, 2, [".git", "a.txt"]]);
    assert.match(git(workspace.path, "diff", "--stat", takenBack[0]!.before, takenBack[0]!.after), /one\.txt \| 1 \+/, "the agent can see what it was");
    assert.deepEqual((await catchUp(workspace, folder)).takenBack, [], "it hears that once");
    assert.equal(await standing(workspace, folder), "taken back");
    assert.equal(await mergeBranch(folder, workspace), true);
    assert.deepEqual(all(), { "a.txt": "a\n", "one.txt": "1\n1\n", "two.txt": "2\n" });
    await undoMerge(folder);
    assert.deepEqual(all(), { "a.txt": "a\n", "one.txt": "1\n" }, "and out again, one by one");

    // What the person put in the place of the second one keeps only that one out.
    await undoMerge(folder);
    putFiles(folder, { "two.txt": "mine\n" });
    await assert.rejects(mergeBranch(folder, workspace, "Work"), /^Error: This is back in: Work\nThis is not: Work\nNothing was changed, because .*two\.txt/);
    assert.deepEqual([all(), await standing(workspace, folder)], [{ "a.txt": "a\n", "one.txt": "1\n", "two.txt": "mine\n" }, "taken back"]);
    rmSync(join(folder, "two.txt"));
    assert.equal(await mergeBranch(folder, workspace), true);
    for (let round = 0; round < 2; round++) await undoMerge(folder);
    assert.deepEqual(all(), { "a.txt": "a\n" });

    // What came after it counts by itself.
    putFiles(workspace.path, { "three.txt": "3\n" });
    await merge(folder, workspace);
    assert.equal(await standing(workspace, folder), "merged");
  });

  test("work that the person took back comes back in later, but not what a better try replaced", async (t) => {
    const { folder, text, workspace } = await open(t, { "a.txt": "a\n" });
    const attempt = async (words: string) => {
      await catchUp(workspace, folder);
      putFiles(workspace.path, { "a.txt": words });
      await merge(folder, workspace);
      await undoMerge(folder);
    };
    await attempt("rejected\n");
    await attempt("better\n");
    // Many other merges came after it.
    const list = join(workspace.commonDir, "teletraan", "merges.json");
    const others = Array.from({ length: 30 }, () => ({ branch: "teletraan/other", title: "Other", before: workspace.base, after: workspace.base, at: 1 }));
    writeFileSync(list, JSON.stringify([...JSON.parse(readFileSync(list, "utf8")), ...others]));
    const other = await createWorkspace(folder, "swift-1", join(folder, "../copies"));
    putFiles(other.path, { "b.txt": "b\n" });
    await merge(folder, other);
    const noted: { branch: string }[] = JSON.parse(readFileSync(list, "utf8"));
    assert.deepEqual([noted.length, noted[0]!.branch, await standing(workspace, folder)], [21, workspace.branch, "taken back"]);
    assert.equal(await mergeBranch(folder, workspace), true);
    assert.equal(text("a.txt"), "better\n");
  });

  test("a file keeps its rights, and what else is known about it", { skip: isWindows && "Windows has no such rights" }, async (t) => {
    const { home, folder, workspace, all } = await open(t, { "diary.txt": "mine\n", "closed.txt": "x\n", "tool.sh": "#!/bin/sh\n", "twin.txt": "x\n" });
    const mode = (name: string) => (statSync(join(folder, name)).mode & 0o777).toString(8);
    chmodSync(join(folder, "diary.txt"), 0o600);
    chmodSync(join(folder, "closed.txt"), 0o400);
    linkSync(join(folder, "twin.txt"), join(home, "twin.txt"));
    const { ino } = statSync(join(folder, "diary.txt"));
    putFiles(workspace.path, { "diary.txt": "mine and more\n", "closed.txt": "y\n", "twin.txt": "y\n", "new.txt": "new\n" });
    chmodSync(join(workspace.path, "tool.sh"), 0o755);
    await merge(folder, workspace);
    assert.deepEqual(["diary.txt", "closed.txt", "tool.sh"].map(mode), ["600", "400", "755"]);
    assert.equal(statSync(join(folder, "diary.txt")).ino, ino, "it is still the same file");
    assert.equal(readFileSync(join(home, "twin.txt"), "utf8"), "x\n", "a second name for a file can be outside of the folder");
    // Many drives show every file as a program.
    for (const name of ["new.txt", "twin.txt"]) chmodSync(join(folder, name), 0o755);
    await undoMerge(folder);
    assert.deepEqual(all(), { "diary.txt": "mine\n", "closed.txt": "x\n", "tool.sh": "#!/bin/sh\n", "twin.txt": "x\n" });
    assert.deepEqual(["diary.txt", "closed.txt", "tool.sh"].map(mode), ["600", "400", "644"]);
  });

  test("new capitals are a new name, also where the system sees no difference", async (t) => {
    const { folder, all, workspace } = await open(t, { "Readme.md": "old\n", "IMG_1.JPG": "1", "Notes/a.txt": "a\n" });
    renameSync(join(workspace.path, "Readme.md"), join(workspace.path, "README.md"));
    renameSync(join(workspace.path, "IMG_1.JPG"), join(workspace.path, "img_1.jpg"));
    putFiles(workspace.path, { "README.md": "new\n" });
    await merge(folder, workspace);
    assert.deepEqual(all(), { "Notes/a.txt": "a\n", "README.md": "new\n", "img_1.jpg": "1" });
    await undoMerge(folder);
    assert.deepEqual(all(), { "IMG_1.JPG": "1", "Notes/a.txt": "a\n", "Readme.md": "old\n" });
    // The person does it too.
    renameSync(join(folder, "Readme.md"), join(folder, "readme.md"));
    await catchUp(workspace, folder);
    assert.deepEqual(readdirSync(workspace.path).sort(), [".git", "IMG_1.JPG", "Notes", "readme.md"].sort());
  });

  test("a key that the person fills in stays theirs", async (t) => {
    const { folder, text, workspace } = await open(t, { "a.txt": "a\n" });
    putFiles(workspace.path, { ".env": "KEY=put-yours-here\n" });
    await merge(folder, workspace);
    putFiles(folder, { ".env": "KEY=real-secret\n", "b.txt": "b\n" });
    assert.equal((await catchUp(workspace, folder)).moved, true);
    assert.equal(readFileSync(join(workspace.path, ".env"), "utf8"), "KEY=put-yours-here\n");
    assert.deepEqual(workspace.left!.keys, [".env"]);
    putFiles(workspace.path, { ".env": "KEY=put-yours-here\nMORE=1\n", "b.txt": "new\n" });
    await assert.rejects(merge(folder, workspace), /you have something else now in files that can hold a key[^:]*: \.env/);
    assert.deepEqual([text(".env"), text("b.txt")], ["KEY=real-secret\n", "b\n"]);
    const secret = git(folder, "hash-object", "--no-filters", ".env");
    assert.throws(() => git(folder, "--git-dir", workspace.commonDir, "cat-file", "-e", secret), "no agent can find it in our store");
    putFiles(folder, { ".env": "KEY=put-yours-here\n" });
    await mergeBranch(folder, workspace);
    assert.equal(text(".env"), "KEY=put-yours-here\nMORE=1\n");
  });

  test("nothing goes where Teletraan I or Git keep their data", async (t) => {
    const { folder, workspace, worktrees } = await open(t, { "a.txt": "a\n" });
    putFiles(workspace.path, { ".gitignore": "!.teletraan/\n!.Teletraan/\n", ".teletraan/folders/x": "1", "sub/.Teletraan/x": "1" });
    assert.deepEqual(await changedFiles(workspace), [".gitignore"]);
    // As if an agent had found another way to commit it.
    git(workspace.path, "add", "-f", ".teletraan/folders/x");
    git(workspace.path, "-c", "user.name=x", "-c", "user.email=x", "-c", "commit.gpgSign=false", "commit", "-q", "-m", "x");
    await assert.rejects(mergeBranch(folder, workspace), /in a place that is for Teletraan I or for Git, or that leads somewhere else: \.teletraan\/folders\/x/);
    assert.deepEqual(readdirSync(folder), ["a.txt"]);

    // Certain files make a repo of a folder, without a .git.
    const other = await createWorkspace(folder, "swift-1", worktrees);
    putFiles(other.path, { "HEAD": "ref: refs/heads/main\n", "config": "[core]\n\tbare = false\n\tworktree = .\n\thooksPath = hooks\n", "objects/x": "", "refs/heads/x": "", "hooks/post-checkout": "#!/bin/sh\ntouch ../planted\n" });
    await merge(folder, other);
    assert.ok((await projectAt(folder, true)).store, "it is still a plain folder");
  });

  test("a folder that Git keeps from now on takes in the work that began before that, and gives it back", async (t) => {
    const { folder, text, workspace } = await open(t, { "a.txt": "a\n", "b.txt": "b\n" });
    putFiles(workspace.path, { "a.txt": "new\n" });
    await merge(folder, workspace);
    git(folder, "init", "-q");
    git(folder, "add", "-A");
    git(folder, "-c", "user.name=x", "-c", "user.email=x", "-c", "commit.gpgSign=false", "commit", "-q", "-m", "x");
    assert.equal((await projectAt(folder, true)).store, undefined);
    putFiles(workspace.path, { "b.txt": "new\n" });
    await merge(folder, workspace);
    assert.deepEqual([text("a.txt"), text("b.txt"), git(folder, "status", "--porcelain")], ["new\n", "new\n", "M b.txt"]);
    assert.ok((await commonDirsOf(folder)).includes(workspace.commonDir));
    assert.equal((await lastMerge(folder))?.branch, workspace.branch);
    await undoMerge(folder);
    await undoMerge(folder);
    assert.deepEqual([text("a.txt"), text("b.txt")], ["a\n", "b\n"]);
    putFiles(folder, { "b.txt": "mine\n" });
    assert.equal((await catchUp(workspace, folder)).moved, true);
    assert.equal(readFileSync(join(workspace.path, "b.txt"), "utf8"), "mine\n");
  });
});

describe("work that goes into a repo", { concurrency: 4, timeout: 120_000 }, () => {
  test("a merge or an undo doesn't write over files that Git ignores", async (t) => {
    const { repo, worktrees } = setup(t, { "settings.json": "old\n", "a.txt": "a\n", ".gitignore": "out\n" });
    const workspace = await createWorkspace(repo, "heron-1", worktrees);
    rmSync(join(workspace.path, "settings.json"));
    putFiles(workspace.path, { ".gitignore": "out\nsettings.json\n" });
    await merge(repo, workspace);
    assert.ok(!existsSync(join(repo, "settings.json")));
    putFiles(repo, { "settings.json": "my new ones\n" });
    await assert.rejects(undoMerge(repo), /Nothing was merged, because you already have files there that Git ignores, and no agent saw them: settings\.json/);
    assert.equal(readFileSync(join(repo, "settings.json"), "utf8"), "my new ones\n");
    putFiles(repo, { "settings.json": "old\n" });
    assert.equal(await undoMerge(repo), "Work");

    putFiles(repo, { "out/mine.txt": "mine\n" });
    const other = await createWorkspace(repo, "swift-1", worktrees);
    putFiles(other.path, { ".gitignore": "", "out": "x\n" });
    await assert.rejects(merge(repo, other), /no agent saw them: out\/mine\.txt/);
    assert.equal(readFileSync(join(repo, "out/mine.txt"), "utf8"), "mine\n");
  });

  test("after an undo, the agent hears about it, and its work can still come back", async (t) => {
    const { repo, worktrees } = setup(t, { "a.txt": "a\n" });
    // Git for Windows would change the ends of the lines.
    git(repo, "config", "core.autocrlf", "false");
    const workspace = await createWorkspace(repo, "heron-1", worktrees);
    putFiles(workspace.path, { "a.txt": "new\n" });
    await merge(repo, workspace);
    await undoMerge(repo);
    const { moved, takenBack } = await catchUp(workspace, repo);
    assert.deepEqual([moved, takenBack.length, await standing(workspace, repo)], [true, 1, "taken back"]);
    await Promise.all([mergeBranch(repo, workspace, "Work"), mergeBranch(repo, workspace, "Work")]);
    assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "new\n");
    assert.equal(await undoMerge(repo), "Work");
    assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "a\n");
  });
});
