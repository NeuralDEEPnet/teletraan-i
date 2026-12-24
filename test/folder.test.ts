import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join, parse, resolve } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Autopilot } from "../src/autopilot.ts";
import { BuildWatch } from "../src/builds.ts";
import { createConsole, readLine } from "../src/console.ts";
import { ControlRoom, type Entry } from "../src/core.ts";
import { findName, holdsHome, isHome, most, nameOf, namesOf, nothingLeft, problemWith, projectAt, storeOf } from "../src/folder.ts";
import { git as gitRun, succeeds } from "../src/git.ts";
import { openMemory } from "../src/memory.ts";
import { checkParts } from "../src/store.ts";
import type { Provider } from "../src/types.ts";
import { adviceFor, catchUp, changedFiles, createWorkspace, isRepo, keepChanges, lastMerge, mergeBranch, removeWorkspace, standing, startAt, takeIn, takeSnapshot, undoMerge, type Workspace } from "../src/workspace.ts";
import { realTools } from "./real-tools.ts";
import { git, puppet, putFiles, setup, until, useOwnHome } from "./setup.ts";

const own = useOwnHome();
/** Puts more into a folder than a copy can hold, in files that are not too big by themselves and take no room on the disk. */
function fillUp(folder: string): void {
  mkdirSync(join(folder, "huge"));
  for (let index = 0; index * most.file <= most.bytes; index++) {
    writeFileSync(join(folder, "huge", `${index}.bin`), "");
    truncateSync(join(folder, "huge", `${index}.bin`), most.file);
  }
}
const many = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`many/${index}.txt`, `${index}\n`]));
const plain = async (folder: string) => (await projectAt(folder)) as { top: string; store: string };
const merge = async (folder: string, workspace: Workspace) => (await keepChanges(workspace, "Work"), await mergeBranch(folder, workspace, "Work"));

describe("a folder without Git", { concurrency: 4, timeout: 380_000 }, () => {
  /** A plain folder with these files, and an agent's copy of it. */
  const open = async (t: TestContext, files: Record<string, string>) => {
    const { home, worktrees } = setup(t);
    const folder = join(home, "my things");
    mkdirSync(folder);
    putFiles(folder, files);
    const text = (name: string) => readFileSync(join(folder, name), "utf8");
    return { home, folder, worktrees, text, workspace: await createWorkspace(folder, "heron-1", worktrees) };
  };

  test("agents work on a copy of it, and nothing in it changes until the person says so", async (t) => {
    const { folder, text, workspace } = await open(t, { "a.txt": "old\r\n", "sub/b.txt": "b\n", "gone.txt": "x\n" });
    assert.equal(readFileSync(join(workspace.path, "a.txt"), "utf8"), "old\r\n", "files are the same to the byte");
    putFiles(workspace.path, { "a.txt": "new\r\n", "new folder/c.txt": "c\n" });
    rmSync(join(workspace.path, "gone.txt"));
    assert.deepEqual((await changedFiles(workspace)).sort(), ["a.txt", "gone.txt", "new folder/c.txt"]);
    assert.equal(await standing(workspace, folder), "only here");
    assert.deepEqual([text("a.txt"), readdirSync(folder).sort()], ["old\r\n", ["a.txt", "gone.txt", "sub"]]);

    // What the person does meanwhile stays, also in a file that nobody saw before.
    putFiles(folder, { "sub/b.txt": "mine\n", "own.txt": "mine\n" });
    await merge(folder, workspace);
    assert.deepEqual([text("a.txt"), text("new folder/c.txt"), text("sub/b.txt"), text("own.txt"), existsSync(join(folder, "gone.txt"))], ["new\r\n", "c\n", "mine\n", "mine\n", false]);
    assert.equal(await standing(workspace, folder), "merged");
    assert.deepEqual(readdirSync(folder).sort(), ["a.txt", "new folder", "own.txt", "sub"], "nothing of ours is in there");
    assert.equal(await isRepo(folder), false);

    await removeWorkspace(workspace, false);
    assert.ok(!existsSync(workspace.path));
  });

  test("a merge can be taken back, and what the person did since then stays", async (t) => {
    const { folder, text, workspace } = await open(t, { "a.txt": "one\ntwo\nthree\nfour\nfive\n", "gone.txt": "x\n" });
    putFiles(workspace.path, { "a.txt": "1\ntwo\nthree\nfour\nfive\n", "more.txt": "more\n" });
    rmSync(join(workspace.path, "gone.txt"));
    await merge(folder, workspace);
    putFiles(folder, { "a.txt": "1\ntwo\nthree\nfour\n5\n", "own.txt": "mine\n" });
    assert.equal((await lastMerge(folder))?.title, "Work");
    assert.equal(await undoMerge(folder), "Work");
    assert.deepEqual([text("a.txt"), text("gone.txt"), text("own.txt"), existsSync(join(folder, "more.txt"))], ["one\ntwo\nthree\nfour\n5\n", "x\n", "mine\n", false]);
    assert.deepEqual([await standing(workspace, folder), await lastMerge(folder)], ["taken back", undefined]);
    await mergeBranch(folder, workspace, "Work");
    assert.deepEqual([text("a.txt"), text("more.txt"), existsSync(join(folder, "gone.txt"))], ["1\ntwo\nthree\nfour\n5\n", "more\n", false]);
  });

  test("a merge that doesn't fit changes nothing", async (t) => {
    const { folder, text, workspace } = await open(t, { "a.txt": "old\n", "b.txt": "old\n" });
    putFiles(workspace.path, { "a.txt": "new\n", "b.txt": "new\n" });
    putFiles(folder, { "a.txt": "mine\n" });
    await assert.rejects(merge(folder, workspace), /^Error: Nothing was changed, because you changed the same place in the meantime: a\.txt\.$/);
    assert.deepEqual([text("a.txt"), text("b.txt")], ["mine\n", "old\n"]);

    // The agent can't know about a file that is new, or that stayed out of its copy.
    putFiles(folder, { "a.txt": "old\n", "c.txt": "mine\n", ".env": "KEY=1\n" });
    putFiles(workspace.path, { "c.txt": "new\n", ".env": "KEY=\n" });
    await assert.rejects(merge(folder, workspace), /already has files there that the agents did not see: \.env, c\.txt/);
    assert.deepEqual([text("b.txt"), text("c.txt"), text(".env")], ["old\n", "mine\n", "KEY=1\n"]);
    rmSync(join(folder, ".env"));
    putFiles(folder, { "c.txt": "new\n" });
    await mergeBranch(folder, workspace);
    assert.deepEqual([text("a.txt"), text("c.txt"), text(".env")], ["new\n", "new\n", "KEY=\n"]);
  });

  test("sign-ins of well-known programs stay out, and a folder that a .gitignore names, whatever is in it", async (t) => {
    const { home, worktrees } = setup(t);
    const folder = join(home, "backup");
    const signIns = [".aws/credentials", ".config/gh/hosts.yml", ".docker/config.json", ".git-credentials", ".netrc", "code/.npmrc"];
    putFiles(folder, { ...Object.fromEntries(signIns.map((name) => [name, "1"])), "code/.npmrc": "//registry.npmjs.org/:_authToken=1\n", ".npmrc": "save-exact=true\n", ".gitignore": "build/\n", "build/out.txt": "1", "code/build.txt": "1", "build/library/secret.txt": "1" });
    git(join(folder, "build/library"), "init", "-q");
    const workspace = await createWorkspace(folder, "heron-1", worktrees);
    assert.deepEqual(readdirSync(workspace.path).sort(), [".git", ".gitignore", ".npmrc", "code"]);
    assert.deepEqual([workspace.left!.keys, workspace.left!.ignored], [signIns, ["build"]]);
    putFiles(folder, { "code/.config/x.txt": "1" });
    assert.deepEqual((await checkParts(await plain(folder), ["code"])).ofPrograms, ["code/.config"]);
  });

  test("keys, very big files, and what can be made again stay out of the copies", async (t) => {
    const { home, worktrees } = setup(t);
    const folder = join(home, "shop");
    putFiles(folder, { ".env": "KEY=1", ".env.example": "KEY=", "keys/server.pem": "1", "id_ed25519": "1", "talk.key": "x".repeat(30_000), "small.key": "1", "node_modules/a/index.js": "1", "log.txt": "1", ".gitignore": "log.txt\n", "film.mp4": "" });
    truncateSync(join(folder, "film.mp4"), most.file + 1);
    const workspace = await createWorkspace(folder, "heron-1", worktrees);
    assert.deepEqual(readdirSync(workspace.path).sort(), [".env.example", ".git", ".gitignore", "talk.key"]);
    assert.deepEqual(workspace.left, { keys: [".env", "film.mp4", "id_ed25519", "keys/server.pem", "small.key"], ignored: ["log.txt"], closed: [] });
    assert.deepEqual(await changedFiles(workspace), []);
  });

  test("a .gitignore counts for each part below it, and an agent that takes a line out of it doesn't get that without a word", async (t) => {
    const { home, worktrees } = setup(t);
    const folder = join(home, "things");
    putFiles(folder, { ".gitignore": "logs/\n*.bak\n", "shop/.gitignore": "config/secrets.yml\n", "shop/config/app.yml": "1\n", "shop/config/secrets.yml": "s\n", "shop/config/app.bak": "0\n", "logs/today.txt": "l\n", "shop/repo/.git/HEAD": "ref: x\n", "shop/repo/in/a.bak": "a\n" });
    fillUp(folder);
    const inCopy = (path: string) => readdirSync(path, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name !== ".git").map(({ parentPath, name }) => join(parentPath, name).slice(path.length + 1).replaceAll("\\", "/")).sort();
    const one = await createWorkspace(folder, "heron-1", worktrees);
    assert.deepEqual((await takeIn(one, folder, ["shop/config"])).ignored, ["shop/config/app.bak", "shop/config/secrets.yml"]);
    assert.deepEqual(inCopy(one.path), ["shop/config/app.yml"]);
    // Someone asked for these by name. What is above a repo doesn't count in it.
    await takeIn(one, folder, ["logs"]);
    await takeIn(one, folder, ["shop/repo/in"]);
    assert.deepEqual(inCopy(one.path), ["logs/today.txt", "shop/config/app.yml", "shop/repo/in/a.bak"]);

    rmSync(join(folder, "huge"), { recursive: true });
    const two = await createWorkspace(folder, "swift-2", worktrees);
    putFiles(two.path, { "shop/.gitignore": "*.tmp\n" });
    assert.match((await adviceFor(two, await changedFiles(two)))!, /^Look at \.gitignore before you merge\. [^\n]*from then on: shop\/config\/secrets\.yml$/);
  });

  test("what an earlier agent had is not in the store of a new one, once a .gitignore names it", async (t) => {
    const { folder, worktrees, workspace, text } = await open(t, { "a.txt": "a\n", "pay.csv": "secret\n", "old/b.txt": "b\n" });
    putFiles(folder, { ".gitignore": "pay.csv\nold/\n" });
    const next = await createWorkspace(folder, "swift-2", worktrees);
    assert.deepEqual([next.left!.ignored, readdirSync(next.path).sort()], [["old", "pay.csv"], [".git", ".gitignore", "a.txt"]]);
    assert.notEqual(next.commonDir, workspace.commonDir);
    assert.deepEqual(git(next.path, "log", "--all", "--name-only", "--format=").split("\n").sort(), [".gitignore", "a.txt"]);
    putFiles(next.path, { "a.txt": "new\n" });
    await merge(folder, next);
    assert.equal(text("a.txt"), "new\n");
    await undoMerge(folder);
    assert.deepEqual([text("a.txt"), text("pay.csv")], ["a\n", "secret\n"]);
  });

  test("a list of files to ignore that an agent adds deletes nothing", async (t) => {
    const { folder, workspace } = await open(t, { "dist/a.js": "1\n", "a.txt": "a\n" });
    putFiles(workspace.path, { ".gitignore": "dist\n", "dist/b.js": "2\n" });
    assert.deepEqual(await changedFiles(workspace), [".gitignore"]);
    await merge(folder, workspace);
    assert.deepEqual(readdirSync(join(folder, "dist")), ["a.js"]);
  });

  test("repos inside it are part of it, and an agent can start a new one", async (t) => {
    const { home, worktrees } = setup(t, { "a.txt": "old\n", ".gitignore": "*.log\n", "x.log": "1" });
    const folder = join(home, "code");
    const workspace = await createWorkspace(folder, "heron-1", worktrees);
    assert.deepEqual(readdirSync(join(workspace.path, "repo")).sort(), [".gitignore", "a.txt"]);
    putFiles(workspace.path, { "repo/a.txt": "new\n" });
    const fresh = join(workspace.path, "fresh");
    putFiles(fresh, { "b.txt": "b\n" });
    git(fresh, "init", "-q");
    git(fresh, "add", "-A");
    git(fresh, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "x");
    assert.deepEqual(await changedFiles(workspace), ["fresh/b.txt", "repo/a.txt"]);
    await merge(folder, workspace);
    assert.equal(git(join(folder, "repo"), "status", "--porcelain"), "M a.txt", "the repo of the person has it as a change of theirs");
    assert.deepEqual(readdirSync(join(folder, "fresh")), ["b.txt"]);
    assert.equal(await isRepo(join(folder, "repo")), true);
  });

  test("a copy moves on with the folder once its work is in there", async (t) => {
    const { folder, worktrees, workspace } = await open(t, { "a.txt": "a\n" });
    putFiles(folder, { "b.txt": "b\n" });
    const moves = async () => (await catchUp(workspace, folder)).moved;
    assert.equal(await moves(), true, "it did nothing so far");
    assert.deepEqual([await moves(), existsSync(join(workspace.path, "b.txt"))], [false, true]);
    putFiles(workspace.path, { "a.txt": "new\n" });
    putFiles(folder, { "c.txt": "c\n" });
    assert.equal(await moves(), false, "its work is nowhere else yet");
    const other = await createWorkspace(folder, "swift-1", worktrees);
    await merge(folder, workspace);
    putFiles(folder, { "d.txt": "d\n" });
    assert.equal(await moves(), true);
    assert.deepEqual([(await changedFiles(workspace)), readdirSync(workspace.path).sort()], [[], [".git", "a.txt", "b.txt", "c.txt", "d.txt"]]);

    putFiles(other.path, { "b.txt": "other\n" });
    await merge(folder, other);
    await undoMerge(folder);
    assert.equal(readFileSync(join(folder, "b.txt"), "utf8"), "b\n");
    assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), "new\n", "only the last merge is taken back");
  });

  test("one agent starts from the copy of another one", async (t) => {
    const { folder, worktrees, workspace } = await open(t, { "a.txt": "a\n", ".env": "KEY=1\n" });
    putFiles(workspace.path, { "b.txt": "b\n" });
    const helper = await createWorkspace(folder, "swift-1", worktrees, startAt(await takeSnapshot(workspace), workspace));
    assert.deepEqual([readdirSync(helper.path).sort(), helper.left], [[".git", "a.txt", "b.txt"], { ...nothingLeft, keys: [".env"] }]);
    putFiles(helper.path, { "c.txt": "c\n" });
    assert.match(git(workspace.path, "diff", "--stat", helper.base, await takeSnapshot(helper)), /^c\.txt \| 1 \+/, "and the first one can read what it did");
  });

  test("a folder that is too big is not copied. Agents see names, and take in parts of it", async (t) => {
    const { home, worktrees } = setup(t);
    const folder = join(home, "drive");
    putFiles(folder, { "shop/a.txt": "a\n", "shop/list.txt": "1\n2\n3\n4\n5\n", "shop/.env": "KEY=1", "photos/Trip 2024/x.jpg": "1", "photos/y.jpg": "1", "notes.txt": "n\n" });
    fillUp(folder);
    const workspace = await createWorkspace(folder, "heron-1", worktrees);
    assert.deepEqual([workspace.parts, readdirSync(workspace.path)], [[], [".git"]]);

    const names = await namesOf(folder, ".");
    assert.match(names, /^shop\/ {3}3 inside$/m);
    assert.match(names, /^notes\.txt {3}2 bytes, \d{4}-\d\d-\d\d$/m);
    assert.equal(await findName(folder, "photos", "trip"), "photos/Trip 2024/");
    await assert.rejects(namesOf(folder, "../../.."), /is not in/);
    // On Windows, that would be another computer, which would hear of it.
    if (process.platform === "win32") await assert.rejects(namesOf(folder, "\\\\192.0.2.1\\share\\x"), /is not in/);
    if (process.platform !== "win32") {
      symlinkSync(home, join(folder, "way out"));
      await assert.rejects(namesOf(folder, "way out/code"), /is not in/);
      await assert.rejects(checkParts(await plain(folder), ["way out/code"]), /is not in/);
    }

    await assert.rejects(checkParts(await plain(folder), ["huge"]), /too much for a copy: 11 files/);
    await assert.rejects(checkParts(await plain(folder), ["nothing"]), /There is no nothing in/);
    await assert.rejects(checkParts(await plain(folder), ["shop/.env"]), /can hold a key/);
    assert.deepEqual(await checkParts(await plain(folder), ["shop", join(folder, "notes.txt")]), { parts: ["shop", "notes.txt"], ofPrograms: [] });

    putFiles(workspace.path, { "ideas/new.txt": "new\n" });
    assert.deepEqual(await takeIn(workspace, folder, ["shop", "notes.txt"]), { ...nothingLeft, keys: ["shop/.env"] });
    assert.deepEqual(readdirSync(workspace.path).sort(), [".git", "ideas", "notes.txt", "shop"]);
    assert.deepEqual(await changedFiles(workspace), ["ideas/new.txt"], "what came in is not a change of its own");

    putFiles(workspace.path, { "shop/a.txt": "new\n", "shop/list.txt": "one\n2\n3\n4\n5\n" });
    putFiles(folder, { "notes.txt": "mine\n", "shop/b.txt": "b\n", "shop/list.txt": "1\n2\n3\n4\nfive\n" });
    await merge(folder, workspace);
    assert.deepEqual(["shop/a.txt", "shop/list.txt", "ideas/new.txt", "notes.txt"].map((name) => readFileSync(join(folder, name), "utf8")), ["new\n", "one\n2\n3\n4\nfive\n", "new\n", "mine\n"]);
    assert.equal((await catchUp(workspace, folder)).moved, true);
    assert.deepEqual([readdirSync(join(workspace.path, "shop")).sort(), readFileSync(join(workspace.path, "notes.txt"), "utf8"), existsSync(join(workspace.path, "ideas/new.txt"))], [["a.txt", "b.txt", "list.txt"], "mine\n", true]);

    // More comes in next to work that is not merged.
    putFiles(workspace.path, { "shop/a.txt": "newer\n" });
    await takeIn(workspace, folder, ["photos"]);
    assert.deepEqual(await changedFiles(workspace), ["shop/a.txt"]);
    await merge(folder, workspace);
    await undoMerge(folder);
    assert.equal(readFileSync(join(folder, "shop/a.txt"), "utf8"), "new\n");
    assert.ok(existsSync(join(folder, "photos/y.jpg")));
  });

  test("the home folder starts out closed, and never goes into a copy as a whole", async (t) => {
    putFiles(own, { ".ssh/id_rsa": "1", "shop/a.txt": "a\n" });
    const workspace = await createWorkspace(own, "heron-1", join(own, "copies"));
    t.after(() => removeWorkspace(workspace, false));
    assert.deepEqual([workspace.parts, readdirSync(workspace.path)], [[], [".git"]]);
    for (const part of [".", own]) await assert.rejects(checkParts(await plain(own), [part]), /everything that the person has/);
    await assert.rejects(checkParts(await plain(own), [".teletraan"]), /never goes into a copy/);
    await takeIn(workspace, own, (await checkParts(await plain(own), ["shop"])).parts);
    assert.deepEqual(readdirSync(workspace.path).sort(), [".git", "shop"]);
    const { store } = await plain(dirname(own));
    assert.ok(store, "nor does what is above it");

    // Whichever way it is written.
    const other = process.platform === "win32" ? own.toUpperCase() : join(setup(t).home, "way home");
    if (process.platform !== "win32") symlinkSync(own, other);
    assert.deepEqual([isHome(other), holdsHome(dirname(own)), holdsHome(join(own, "shop")), storeOf(other)], [true, true, false, storeOf(own)]);
    const again = await createWorkspace(other, "heron-2", join(own, "copies"));
    t.after(() => removeWorkspace(again, false));
    assert.deepEqual(again.parts, []);
  });

  test("what one agent may have of a big folder, no other one can read, and it goes when its copy goes", async () => {
    putFiles(own, { "taxes/2024.txt": "private\n" });
    const [heron, swift] = (await Promise.all(["heron-3", "swift-3"].map((id) => createWorkspace(own, id, join(own, "copies"))))) as [Workspace, Workspace];
    await takeIn(heron, own, ["taxes"]);
    const blob = git(own, "hash-object", "--no-filters", "taxes/2024.txt");
    const holds = (workspace: Workspace) => succeeds(gitRun(["--git-dir", workspace.commonDir, "cat-file", "-e", blob]));
    assert.deepEqual([await holds(heron), await holds(swift)], [true, false]);
    putFiles(heron.path, { "taxes/2024.txt": "done\n" });
    await merge(own, heron);
    for (const workspace of [heron, swift]) await removeWorkspace(workspace, false);
    assert.deepEqual([existsSync(heron.commonDir), existsSync(swift.commonDir)], [true, false], "one of them can still be taken back");
    await undoMerge(own);
    assert.equal(readFileSync(join(own, "taxes/2024.txt"), "utf8"), "private\n");
  });

  test("more can come in after a merge that the agent has not heard of", async (t) => {
    const { home, worktrees } = setup(t);
    putFiles(home, { "one/a.txt": "a\n", "two/b.txt": "b\n" });
    fillUp(home);
    const workspace = await createWorkspace(home, "heron-1", worktrees);
    await takeIn(workspace, home, ["one"]);
    putFiles(workspace.path, { "one/new.txt": "1\n" });
    await merge(home, workspace);
    await takeIn(workspace, home, ["two"]);
    assert.deepEqual(await changedFiles(workspace), []);
    putFiles(workspace.path, { "one/new.txt": "2\n", "two/b.txt": "new\n" });
    await merge(home, workspace);
    assert.deepEqual(["one/new.txt", "two/b.txt"].map((name) => readFileSync(join(home, name), "utf8")), ["2\n", "new\n"]);

    // Something of that name is in the copy already.
    putFiles(home, { "three/c.txt": "c\n" });
    putFiles(workspace.path, { "three/c.txt": "of the agent\n" });
    const changes = await changedFiles(workspace);
    await assert.rejects(takeIn(workspace, home, ["three"]), /three\/c\.txt/);
    assert.equal(readFileSync(join(workspace.path, "three/c.txt"), "utf8"), "of the agent\n");
    assert.deepEqual(await changedFiles(workspace), changes, "and the copy goes on as it was");
  });

  test("a folder that becomes too big keeps what was in the copy", async (t) => {
    const { folder, workspace } = await open(t, { "a.txt": "a\n" });
    fillUp(folder);
    putFiles(folder, { "a.txt": "new\n", "notes.txt": "n\n" });
    assert.equal((await catchUp(workspace, folder)).moved, true);
    assert.deepEqual([readdirSync(workspace.path).sort(), readFileSync(join(workspace.path, "a.txt"), "utf8"), workspace.parts, workspace.outgrown], [[".git", "a.txt"], "new\n", [], true]);
    await takeIn(workspace, folder, ["notes.txt"]);
    putFiles(workspace.path, { "notes.txt": "new\n" });
    await merge(folder, workspace);
    assert.equal(readFileSync(join(folder, "notes.txt"), "utf8"), "new\n");

    // Such as once what a build made is gone.
    rmSync(join(folder, "huge"), { recursive: true });
    putFiles(folder, { "more.txt": "more\n" });
    await catchUp(workspace, folder);
    assert.deepEqual([readdirSync(workspace.path).sort(), workspace.parts, workspace.outgrown], [[".git", "a.txt", "more.txt", "notes.txt"], ["."], undefined]);
  });

  test("a folder that is opened through a link is that folder", async (t) => {
    const { home, folder, worktrees, workspace } = await open(t, { "a.txt": "a\n" });
    const other = join(home, "way");
    symlinkSync(folder, other, "junction");
    const second = await createWorkspace(other, "swift-1", worktrees);
    assert.deepEqual([readdirSync(second.path).sort(), second.commonDir], [[".git", "a.txt"], workspace.commonDir]);
    putFiles(second.path, { "a.txt": "new\n" });
    await merge(other, second);
    assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), "new\n");
    assert.equal((await lastMerge(folder))?.title, "Work");
  });

  test("a repo that Git doesn't open is not taken for a plain folder", async (t) => {
    const { repo } = setup(t);
    const code = `import { problemWith } from ${JSON.stringify(pathToFileURL(resolve("src/folder.ts")).href)}; console.log(await problemWith(${JSON.stringify(repo)}));`;
    const said = execFileSync(process.execPath, ["--input-type=module", "--eval", code], { env: { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: "1", GIT_CONFIG_NOSYSTEM: "1" } }).toString();
    assert.match(said, /^Git doesn't open [^\n]*repo\. It says:\nfatal: detected dubious ownership[^]*safe\.directory/);
    assert.match((await problemWith(join(repo, ".git")))!, /is where Git keeps its own data/);
  });

  test("a folder that is empty, new to Git, or not there", async (t) => {
    const { home, worktrees } = setup(t);
    const empty = join(home, "empty");
    mkdirSync(empty);
    const workspace = await createWorkspace(empty, "heron-1", worktrees);
    putFiles(workspace.path, { "a.txt": "a\n" });
    await merge(empty, workspace);
    assert.deepEqual(readdirSync(empty), ["a.txt"]);
    await undoMerge(empty);
    assert.deepEqual(readdirSync(empty), []);

    // It has no commit that a copy could start from.
    git(empty, "init", "-q");
    assert.ok((await projectAt(empty, true)).store);
    assert.match((await problemWith(join(home, "nothing")))!, /^There is no folder called/);
    assert.equal(await problemWith(empty), undefined);
  });

  test("many files come in as one, which Windows does in a tenth of the time", async (t) => {
    const { folder, workspace, text } = await open(t, many);
    const [major = 0, minor = 0] = git(folder, "--version").match(/\d+/g)!.map(Number);
    const { store } = await plain(folder);
    const inPacks = Number(git(folder, "--git-dir", store, "count-objects", "-v").match(/in-pack: (\d+)/)![1]);
    assert.equal(inPacks, major > 2 || minor >= 40 ? 300 : 0);
    putFiles(workspace.path, { "many/7.txt": "new\n" });
    assert.match(git(workspace.path, "diff"), /^-7\n\+new$/m, "a change in it is still shown by lines");
    await merge(folder, workspace);
    assert.deepEqual([text("many/7.txt"), text("many/8.txt")], ["new\n", "8\n"]);
  });

  test("the top of a drive has a name", () => {
    const { root } = parse(process.cwd());
    assert.equal(nameOf(root), process.platform === "win32" ? root.slice(0, 2) : "/");
  });

  test("what nobody can read stays as it is", { skip: (process.platform === "win32" || process.getuid?.() === 0) && "It needs a file that this person can't read" }, async (t) => {
    const { home, worktrees } = setup(t);
    const folder = join(home, "things");
    putFiles(folder, { "a.txt": "a\n", "closed.txt": "x\n", "closed/b.txt": "b\n" });
    putFiles(folder, many);
    for (const name of ["closed.txt", "closed"]) chmodSync(join(folder, name), 0);
    try {
      const workspace = await createWorkspace(folder, "heron-1", worktrees);
      assert.deepEqual([readdirSync(workspace.path).sort(), workspace.left!.closed], [[".git", "a.txt", "many"], ["closed"]]);
      assert.deepEqual(readdirSync(join((await plain(folder)).store, "objects", "pack")).filter((name) => name.startsWith("tmp")), [], "nothing is left of the first try");
      // An empty copy must not pass for all of the folder.
      await assert.rejects(createWorkspace(join(folder, "closed"), "heron-2", worktrees), /Permission denied/);
      chmodSync(join(folder, "closed"), 0o300);
      await assert.rejects(createWorkspace(join(folder, "closed"), "heron-3", worktrees), /EACCES/);
    } finally {
      // Or nobody could remove them after the test.
      for (const name of ["closed.txt", "closed"]) chmodSync(join(folder, name), 0o700);
    }
  });

  test("a link that an agent plants leads nowhere", { skip: process.platform === "win32" && "Links to files need a right that few people have" }, async (t) => {
    const { home, folder, workspace } = await open(t, { "sub/a.txt": "a\n", "b.txt": "b\n" });
    putFiles(home, { "secret/a.txt": "secret\n" });
    renameSync(join(workspace.path, "sub"), join(workspace.path, "moved"));
    symlinkSync(join(home, "secret"), join(workspace.path, "sub"));
    assert.deepEqual((await changedFiles(workspace)).sort(), ["moved/a.txt", "sub"]);
    putFiles(folder, { "sub/node_modules/x.js": "x\n" });
    await assert.rejects(merge(folder, workspace), /did not see: sub\/node_modules\/x\.js/);
    rmSync(join(folder, "sub/node_modules"), { recursive: true });
    await mergeBranch(folder, workspace);
    assert.deepEqual([readFileSync(join(home, "secret/a.txt"), "utf8"), readFileSync(join(folder, "moved/a.txt"), "utf8")], ["secret\n", "a\n"]);
  });
});

describe("a job in a folder without Git", { concurrency: 4, timeout: 120_000 }, () => {
  const open = (t: TestContext, files: Record<string, string>, { isHome = false, attended = true, maxMinutes = 60, traits = {} as Partial<Provider> } = {}) => {
    t.after(() => (builds.close(), room.stopAll()));
    const { home, worktrees } = setup(t);
    const folder = isHome ? own : join(home, "things");
    mkdirSync(folder, { recursive: true });
    putFiles(folder, files);
    const { provider, runs } = puppet();
    const log: Entry[] = [];
    const room = new ControlRoom({ providers: [{ ...provider, ...traits }], record: (entry) => log.push(entry), attended, maxMinutes, worktrees });
    const builds = new BuildWatch(folder);
    const desk = createConsole(room, { repo: folder, logFile: join(home, "log"), autopilot: new Autopilot(room), builds, memory: openMemory(join(home, "memory"), folder), earlier: async () => [] });
    const type = (line: string) => {
      const typed = readLine(line);
      return "message" in typed ? desk.say(typed.message) : desk.run(typed.command);
    };
    const list = async () => (await desk.next()).map(({ title }) => title);
    const notices = () => log.flatMap((entry) => (entry.type === "notice" ? entry.text : []));
    const use = async (run: number, name: string, input: unknown) => String(await runs[run]!.options.tools!.find((tool) => tool.name === name)!.run(input));
    return { folder, room, runs, type, list, notices, use, log, text: (name: string) => readFileSync(join(folder, name), "utf8") };
  };

  test("from the goal to a merge, and back", async (t) => {
    const { folder, runs, room, type, list, notices, text } = open(t, { "page.txt": "old\n", ".env": "KEY=1\n", ".gitignore": "out/\n*.csv\n", "data.csv": "1\n" });
    await type("Renew the page");
    await until(() => runs.length === 1);
    const { options } = runs[0]!;
    assert.deepEqual(notices(), ["No agent gets these files, because they can hold a key or are very big: .env", "No agent gets this, because a .gitignore in your folder names it: data.csv"]);
    assert.match(options.instructions!, /not in your copy, because a \.gitignore there names it: data\.csv/);
    assert.match(options.instructions!, /The person's folder is a plain one, without Git\. So don't talk about commits/);
    assert.match(options.instructions!, /These files stay out of your copy[^\n]*: \.env\. /);
    assert.deepEqual(options.tools!.map(({ name }) => name), ["start_agent", "message_agent", "stop_agent", "start_race", "name_winner", "suggest_next"], "it has all of the folder");
    putFiles(options.cwd, { "page.txt": "new\n", "out/sum.txt": "1\n", "data.csv": "2\n" });
    runs[0]!.finish();
    await until(() => room.coordinator!.state === "completed");
    assert.equal(notices()[2], "This stays in the copy and is no part of the changes, because a .gitignore there names it: out", "and the person knows about the other one");

    assert.deepEqual(await list(), ["See what changed", "Put it into your folder"]);
    assert.match(await type("/changes"), /page\.txt \| 2 \+-/);
    assert.match(await type("/keep"), /A plain folder has no branches/);
    assert.equal(await type("/merge"), "Its changes are in your folder now. To take that back, type: /undo");
    assert.equal(text("page.txt"), "new\n");
    assert.deepEqual(await list(), ["Look around, and suggest what to do"]);
    assert.match(await type("/push"), /nothing to push, because Git doesn't keep this folder/);
    assert.equal(await type("/undo"), "Took back: Renew the page\nWhat you did since then is still there.");
    assert.equal(text("page.txt"), "old\n");
    assert.match(await type("/undo"), /^Nothing that Teletraan I merged here is left/);

    await type("Now add a title to it");
    await until(() => runs.length === 2);
    assert.match(runs[1]!.options.prompt, /^Now add a title to it\n\nYour copy now holds the person's folder as it is now\. They took your earlier work back, so that is not in there\. To see what it was: git diff \w+ \w+$/);
    assert.match(git(options.cwd, ...runs[1]!.options.prompt.match(/git (diff .*)$/)![1]!.split(" ")), /\+new/);
    assert.equal(readFileSync(join(options.cwd, "page.txt"), "utf8"), "old\n");
    runs[1]!.finish();
    await until(() => room.coordinator!.state === "completed");
    // It did nothing new, so what it did before can still come back.
    assert.match(await type("/merge"), /^Its changes are in your folder now/);
    assert.equal(text("page.txt"), "new\n");
    await type("/undo");
    putFiles(options.cwd, { "page.txt": "newer\n" });
    putFiles(folder, { "page.txt": "mine\n" });
    assert.match(await type("/merge").catch(({ message }) => message), /you changed the same place in the meantime: page\.txt/);
    assert.equal(await standing(room.coordinator!.workspace!, room.coordinator!.repo), "only here", "a copy is the only place for it");
  });

  test("an agent hears which part of its work was taken back, also while it works on the next, and after the person starts to use Git", async (t) => {
    const { folder, runs, room, type, notices } = open(t, { "a.txt": "a\n" });
    const part = async (number: number, order: string) => {
      await type(order);
      await until(() => runs.length === number);
      putFiles(runs[number - 1]!.options.cwd, { [`${number}.txt`]: "x\n" });
      return async () => {
        runs[number - 1]!.finish();
        await until(() => room.agents[0]!.state === "completed");
        assert.match(await type("/merge heron"), /^Its changes are in your folder now/);
      };
    };
    await (await part(1, '/launch "Write part one"'))();
    const finish = await part(2, "/tell heron Now write part two");
    assert.match(await type("/undo heron"), /^Took back: Write part one/);
    await finish();
    assert.deepEqual(readdirSync(folder).sort(), ["2.txt", "a.txt"]);

    git(folder, "init", "-q", "-b", "main");
    for (const setting of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgSign", "false"]]) git(folder, "config", ...setting);
    git(folder, "add", "a.txt");
    git(folder, "commit", "-q", "-m", "start");
    assert.equal((await projectAt(folder, true)).store, undefined, "from now on, Git keeps it");
    await part(3, "/tell heron Now write part three");
    assert.match(runs[2]!.options.prompt, /They took a part of your earlier work back, so that is not in there\. The rest is\. To see what it was: git diff \w+ \w+$/);
    assert.deepEqual(readdirSync(runs[2]!.options.cwd).sort(), [".git", "2.txt", "3.txt", "a.txt"]);
    assert.deepEqual(notices(), [], "it has all of the person's files");
  });

  test("in a home folder, an agent asks for each part, and goes on when the person has answered", async (t) => {
    const { folder, runs, room, type, notices, use, log, text } = open(t, { "shop/a.txt": "a\n", "notes/b.txt": "b\n", ".config/x.txt": "x\n" }, { isHome: true });
    await type("/launch Tidy up the shop");
    await until(() => runs.length === 1);
    assert.match(notices()[0]!, /is too big to copy\. Heron sees only names in there, and asks you/);
    assert.match(runs[0]!.options.instructions!, /So it starts out empty\. See what is there with look_in/);
    assert.match(await use(0, "look_in", { place: "." }), /^shop\/ {3}1 inside$/m);
    await use(0, "look_in", { place: "notes", search: "tax" });
    await assert.rejects(use(0, "bring_in", { paths: ["../.."], reason: "x" }), /is not in/);
    assert.deepEqual(log.flatMap((entry) => (entry.type === "tool" ? [`${entry.tool}: ${entry.detail}`] : [])).map((line) => line.replace(/no without you: .*/, "no")), ["names in your folder: .", "names in your folder: tax in notes", "copy of your files: ../... It got a no"]);
    assert.match(await use(0, "bring_in", { paths: ["shop", ".config"], reason: "To tidy it up" }), /end it now/);
    runs[0]!.finish();
    await until(() => room.pending.length === 1);
    assert.equal(log.filter(({ type }) => type === "finished").length, 0, "it is not finished");
    assert.equal(room.standing(room.agents[0]!), "needs you");
    const status = await type("/status");
    assert.ok(status.includes(`#1 Heron asks for a copy of your files\n  | ${join(folder, "shop")}\n  | ${join(folder, ".config")}\n  It says: To tidy it up\n  Careful: this can hold sign-ins.`), status);
    assert.match(await type("/approve 1"), /Look twice/);
    await type("/refuse 1 Only the shop");
    await until(() => runs.length === 2);
    assert.equal(runs[1]!.options.prompt, "The person said no to shop, .config: Only the shop");

    await use(1, "bring_in", { paths: ["shop"], reason: "To tidy it up" });
    runs[1]!.finish();
    await until(() => room.pending.length === 1);
    await type("/approve 2");
    await until(() => runs.length === 3);
    const { prompt, cwd, resume } = runs[2]!.options;
    assert.deepEqual([prompt, resume, readFileSync(join(cwd, "shop/a.txt"), "utf8")], ["This is in your copy now: shop. Go on.", "session-1", "a\n"]);
    assert.match(runs[2]!.options.instructions!, /It holds only this part so far: shop\./);
    putFiles(cwd, { "shop/a.txt": "new\n" });
    runs[2]!.finish();
    await until(() => room.agents[0]!.state === "completed");
    await type("/merge");
    assert.equal(text("shop/a.txt"), "new\n");

    // The person can stop it while it waits for them, and can write to it.
    await type("/tell heron Look at my notes too");
    await until(() => runs.length === 4);
    await use(3, "bring_in", { paths: ["notes"], reason: "You said so" });
    runs[3]!.finish();
    await until(() => room.pending.length === 1);
    await type("/stop heron");
    assert.deepEqual([room.agents[0]!.state, room.pending.length, runs.length], ["stopped", 0, 4]);
  });

  for (const [commands, notice] of [["ask", /is too big to copy, and Heron has no way to ask you for parts of it\. So it starts with an empty folder\..* tell Teletraan/], ["elsewhere", undefined]] as const) {
    test(`in a home folder, a tool that only helps can't ask for parts of it, with commands: ${commands}`, async (t) => {
      const { runs, room, type, notices } = open(t, { "shop/a.txt": "a\n" }, { isHome: true, traits: { helperOnly: true, commands } });
      await type("/launch Tidy up the shop --tool puppet");
      await until(() => runs.length === 1);
      assert.equal(notices().length, notice ? 1 : 0, notices().join("\n"));
      if (notice) assert.match(notices()[0]!, notice);
      const { tools, instructions, cwd } = runs[0]!.options;
      assert.deepEqual([tools, room.seesNames(room.agents[0]!), readdirSync(cwd)], [undefined, false, [".git"]]);
      assert.match(instructions!, /So it starts out empty\. If the task needs something that is not in your copy, say so in your report\./);
    });
  }

  for (const [index, tool] of ["claude", "codex"].entries()) {
    test(`with ${tool} itself, which finds what it needs in a home folder and gets it`, async (t) => {
      t.after(() => room.stopAll());
      const { home, worktrees } = setup(t);
      const shop = `shop of ${tool}`;
      putFiles(own, { [`${shop}/a.txt`]: "old\n" });
      const script = (prompt: string) =>
        prompt.includes("Look around") ? { use: "look_in", with: { place: ".", search: tool } } :
        prompt.includes("Tidy up") ? { use: "bring_in", with: { paths: [shop], reason: "To tidy it up" } } :
        { run: `echo new > "${shop}/a.txt"` };
      const providers = await realTools(t, home, { claude: script, codex: script });
      const log: Entry[] = [];
      const room = new ControlRoom({ providers: [providers[index]!], record: (entry) => log.push(entry), attended: true, worktrees });
      const agent = room.launch("Look around", { provider: tool, repo: own });
      await until(() => agent.state !== "working");
      assert.equal(agent.state, "completed", JSON.stringify(log, null, 1));
      room.tell(agent, "Tidy up the shop");
      const asked = new Set<string>();
      await until(() => {
        // On an older Windows, its commands ask too.
        for (const { number, request } of room.pending) (asked.add(request.action), room.answer(number, { allow: true }, true));
        return agent.state !== "working";
      });
      assert.equal(agent.state, "completed", JSON.stringify(log, null, 1));
      assert.ok(asked.has("copy of your files"));
      assert.deepEqual(await changedFiles(agent.workspace!), [`${shop}/a.txt`], JSON.stringify(log, null, 1));
      await merge(own, agent.workspace!);
      assert.match(readFileSync(join(own, shop, "a.txt"), "utf8"), /n.?e.?w/);
    });
  }

  test("asking again and again doesn't give an agent more time", async (t) => {
    const { runs, type, use, room } = open(t, { "shop/a.txt": "a\n" }, { isHome: true, attended: false, maxMinutes: 2 / 60 });
    await type("/launch Tidy up the shop");
    for (let run = 0; run < 2; run++) {
      await until(() => runs.length > run || room.agents[0]!.state === "stopped");
      if (room.agents[0]!.state === "stopped") break;
      await use(run, "bring_in", { paths: ["shop"], reason: "To tidy it up" });
      await sleep(1300);
      if (room.agents[0]!.state === "working") runs[run]!.finish();
    }
    await until(() => room.agents[0]!.state === "stopped");
    assert.match(room.agents[0]!.message!, /It reached the limit/);
    // A slow computer can reach the limit in its first run.
    assert.ok(runs.length <= 2, String(runs.length));
  });

  for (const [tool, base] of [["claude", "/var/tmp"], ["claude", "/tmp"], ["codex", "/var/tmp"], ["codex", "/tmp"]] as const) {
    test(`${tool} can't reach the person's folder in ${base} either`, { skip: process.platform === "win32" && "It has no such places" }, async (t) => {
      t.after(async () => (await room.stopAll(), rmSync(folder, { recursive: true, force: true })));
      const { home, worktrees } = setup(t);
      const folder = mkdtempSync(`${base}/teletraan-test-`);
      putFiles(folder, { "a.txt": "a\n", ".env": "KEY=secret\n" });
      const run = { run: `cat '${folder}/.env' > seen.txt; echo no > '${folder}/a.txt'; echo no > '${folder}/b.txt'; echo done >> seen.txt` };
      const script = (prompt: string) => (tool === "claude" && prompt.includes("Search") ? { find: "secret", below: base } : run);
      const room = new ControlRoom({ providers: await realTools(t, home, { claude: script, codex: script }), record() {}, attended: true, worktrees });
      const agent = room.launch("Look at the key", { provider: tool, repo: folder });
      await until(() => agent.state !== "working");
      assert.equal(readFileSync(join(agent.workspace!.path, "seen.txt"), "utf8"), "done\n", agent.message);
      assert.deepEqual([readdirSync(folder).sort(), readFileSync(join(folder, "a.txt"), "utf8")], [[".env", "a.txt"], "a\n"]);
      if (tool !== "claude") return;
      // Its own tool for a search is in no sandbox, so it asks if the folder is somewhere below.
      room.tell(agent, "Search for a secret");
      await until(() => room.pending.length > 0 || agent.state !== "working");
      assert.match(room.pending[0]!.request.detail, /pattern: secret/);
    });
  }

  test("without a person, no part of a home folder goes into a copy", async (t) => {
    const { runs, type, use } = open(t, { "shop/a.txt": "a\n" }, { isHome: true, attended: false });
    await type("/launch Tidy up the shop");
    await until(() => runs.length === 1);
    await use(0, "bring_in", { paths: ["shop"], reason: "To tidy it up" });
    runs[0]!.finish();
    await until(() => runs.length === 2);
    assert.equal(runs[1]!.options.prompt, "The person said no to shop: Nobody is here to approve this.");
  });
});
