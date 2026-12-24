import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { adviceFor, adviceOn, changeCounts, changedFiles, changesTo, changeSummary, createWorkspace, keepChanges, lastMerge, mergeBranch, placeForPackages, removeWorkspace, standing, undoMerge } from "../src/workspace.ts";
import { git, putFiles, setup } from "./setup.ts";

describe("an agent's copy", { concurrency: 4, timeout: 120_000 }, () => {
  const open = async (t: TestContext, files: Record<string, string>) => {
    const place = setup(t, files);
    return { ...place, workspace: await createWorkspace(place.repo, "heron-1", place.worktrees) };
  };
  const commitAll = (repo: string) => {
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "my own work");
  };

  test("many can be made at the same moment", async (t) => {
    const { repo, worktrees } = setup(t, { "a.txt": "a\n" });
    const copies = await Promise.all(["a", "b", "c", "d", "e", "f"].map((id) => createWorkspace(join(repo), id, worktrees)));
    for (const { path } of copies) assert.ok(existsSync(join(path, "a.txt")));
  });

  test("its changes can be looked at without touching them, and kept on its own branch", async (t) => {
    const { repo, workspace } = await open(t, { "old.txt": "one\ntwo\n", "gone.txt": "x\n", ".gitignore": "ignored.txt\n" });
    putFiles(workspace.path, { "old.txt": "one\n2\n", "new file.txt": "new\n", "ignored.txt": "x\n" });
    rmSync(join(workspace.path, "gone.txt"));
    const before = git(workspace.path, "status", "--porcelain");
    assert.deepEqual((await changedFiles(workspace)).sort(), ["gone.txt", "new file.txt", "old.txt"]);
    assert.match(await changeSummary(workspace), /3 files changed/);
    assert.match(await changesTo(workspace, "new file.txt"), /\+new/);
    assert.equal(git(workspace.path, "status", "--porcelain"), before);

    assert.equal(await keepChanges(workspace, "Improve things"), true);
    assert.equal(await keepChanges(workspace, "Again"), false, "there is nothing left to keep");
    assert.deepEqual((await changedFiles(workspace)).sort(), ["gone.txt", "new file.txt", "old.txt"], "kept changes still show");
    assert.equal(git(repo, "status", "--porcelain"), "", "the user's own checkout stays as it was");
    git(repo, "merge", "-q", workspace.branch);
    assert.equal(readFileSync(join(repo, "old.txt"), "utf8").replaceAll("\r", ""), "one\n2\n");
  });

  test("a quick change of the same length is noticed", async (t) => {
    const { workspace } = await open(t, { "a.txt": "old\n" });
    putFiles(workspace.path, { "a.txt": "new\n" });
    assert.deepEqual(await changedFiles(workspace), ["a.txt"]);
  });

  test("the lines that changed are counted for each file", async (t) => {
    const { workspace } = await open(t, { "a.txt": "one\ntwo\nthree\n", "gone.txt": "x\n" });
    putFiles(workspace.path, { "a.txt": "one\n2\nthree\nfour\n", "sub/new file.txt": "new\n", "picture.png": "\0\0\0" });
    rmSync(join(workspace.path, "gone.txt"));
    assert.deepEqual(await changeCounts(workspace), [
      { file: "a.txt", added: 2, removed: 1 },
      { file: "gone.txt", added: 0, removed: 1 },
      { file: "picture.png" },
      { file: "sub/new file.txt", added: 1, removed: 0 },
    ]);
  });

  test("a file that an agent wrote anew is pointed out, because what was in it is gone", async (t) => {
    const { workspace } = await open(t, { "page.html": "<title>Bakery</title>\n<h1>Bakery</h1>\n<p>Open from 8 to 5</p>\n<p>Main street 1</p>\n", "other.html": "1\n2\n3\n4\n5\n6\n" });
    putFiles(workspace.path, { "page.html": "<h1>Welcome</h1>\n<p>Open from 7 to 6</p>\n", "other.html": "one\ntwo\nthree\n4\n5\n6\n", "new.html": "a\nb\nc\n" });
    assert.equal(await adviceFor(workspace, await changedFiles(workspace)), "Look at page.html before you merge. Almost nothing of what was in there is left.");
  });

  test("changes that bring in packages, or that others run, are pointed out", () => {
    assert.equal(adviceOn(["src/a.ts", "docs/requirements.md", "go.modest"]), undefined);
    assert.match(adviceOn(["a.ts", "package.json", "package-lock.json"])!, /^Look at package\.json and package-lock\.json before you merge\./);
    assert.match(adviceOn(["api/pyproject.toml"])!, /^Look at api\/pyproject\.toml before/);
    assert.match(adviceOn(["a/go.mod", "b/go.mod", "c/go.mod", "d/go.mod"])!, /^Look at a\/go\.mod, b\/go\.mod, and 2 more like that before/);
    // A plain folder can hold many projects, or be a home folder.
    for (const file of ["shop/.husky/pre-commit", "shop/.github/workflows/x.yml", ".bash_profile", ".config/autostart/x.desktop", "Library/LaunchAgents/x.plist", "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/x.cmd", "Documents/PowerShell/Microsoft.PowerShell_profile.ps1", ".ssh/authorized_keys", "autorun.inf"]) {
      assert.ok(adviceOn([file])?.startsWith(`Look at ${file} before you merge.`), file);
    }
    const [packages, workflows, hooks, ...more] = adviceOn([".github/workflows/ci.yml", ".husky/pre-push", "package.json", ".github/notes.md"])!.split("\n");
    assert.match(packages!, /^Look at package\.json before/);
    assert.match(workflows!, /^Look at \.github\/workflows\/ci\.yml before/);
    assert.match(hooks!, /^Look at \.husky\/pre-push before/);
    assert.deepEqual(more, []);
  });

  test("another agent that starts at the same moment doesn't get in the way", async (t) => {
    const { repo, worktrees } = setup(t, { "a.txt": "a\n" });
    git(repo, "config", "branch.autoSetupMerge", "always");
    putFiles(repo, { ".git/config.lock": "" });
    assert.throws(() => git(repo, "worktree", "add", "-b", "other", join(worktrees, "other")), /could not lock config file/);
    // Its copy is only half made for a moment.
    const half = join(repo, ".git", "worktrees", "half");
    putFiles(half, { gitdir: `${join(worktrees, "half", ".git")}\n`, commondir: "" });
    assert.throws(() => git(repo, "worktree", "add", "--detach", join(worktrees, "other")), /commondir/);
    setTimeout(() => rmSync(half, { recursive: true }), 150);
    const { path } = await createWorkspace(repo, "heron-1", worktrees);
    assert.ok(existsSync(join(path, "a.txt")));
  });

  test("its packages have a place of their own, which goes when it goes", async (t) => {
    const { workspace } = await open(t, { "a.txt": "a\n" });
    const { folder, gate } = await placeForPackages(workspace, { port: 1, authorities: "trust me" });
    putFiles(folder, { "npm/oil.tgz": "oil" });
    assert.equal(readFileSync(gate!.certificates, "utf8"), "trust me");
    assert.deepEqual(await changedFiles(workspace), [], "they are not a change");
    await removeWorkspace(workspace, false);
    for (const place of [workspace.path, folder, gate!.certificates]) assert.ok(!existsSync(place), place);
  });

  test("a merge brings its branch into the person's, next to what they did meanwhile", async (t) => {
    const { repo, workspace } = await open(t, { "a.txt": "old\n", "b.txt": "old\n" });
    putFiles(workspace.path, { "a.txt": "new\n" });
    await keepChanges(workspace, "Improve things");
    putFiles(repo, { "own.txt": "mine\n" });
    commitAll(repo);
    putFiles(repo, { "b.txt": "not committed\n" });
    await mergeBranch(repo, workspace);
    assert.equal(readFileSync(join(repo, "a.txt"), "utf8").trim(), "new");
    assert.equal(git(repo, "status", "--porcelain"), "M b.txt", "what they did not commit is still there");
  });

  test("a merge can be taken back, and put back in, and what the person did since then stays", async (t) => {
    const { repo, workspace } = await open(t, { "a.txt": "old\n", "b.txt": "old\n", "gone.txt": "x\n" });
    const text = (name: string) => readFileSync(join(repo, name), "utf8").trim();
    putFiles(workspace.path, { "a.txt": "new\n", "more.txt": "more\n" });
    rmSync(join(workspace.path, "gone.txt"));
    await keepChanges(workspace, "Improve things");
    assert.equal(await lastMerge(repo), undefined);
    await mergeBranch(repo, workspace, "Improve things");
    assert.equal((await lastMerge(repo))?.title, "Improve things");
    putFiles(repo, { "b.txt": "mine\n" });
    commitAll(repo);

    assert.equal(await undoMerge(repo), "Improve things");
    assert.deepEqual([text("a.txt"), text("b.txt"), text("gone.txt"), existsSync(join(repo, "more.txt"))], ["old", "mine", "x", false]);
    assert.deepEqual([git(repo, "status", "--porcelain"), await standing(workspace, repo)], ["", "taken back"]);
    await assert.rejects(undoMerge(repo), /Nothing that Teletraan I merged here/);

    await mergeBranch(repo, workspace, "Improve things");
    assert.deepEqual([text("a.txt"), text("b.txt"), text("more.txt"), existsSync(join(repo, "gone.txt"))], ["new", "mine", "more", false]);
    assert.equal(await standing(workspace, repo), "merged");
    await undoMerge(repo);
    assert.equal(text("a.txt"), "old");
  });

  test("a merge counts for the branch that the person is on", async (t) => {
    const { repo, workspace, worktrees } = await open(t, { "a.txt": "a\n", "b.txt": "b\n" });
    const text = (name: string) => readFileSync(join(repo, name), "utf8").trim();
    const other = await createWorkspace(repo, "swift-1", worktrees);
    putFiles(workspace.path, { "a.txt": "new\n" });
    putFiles(other.path, { "b.txt": "new\n" });
    for (const copy of [workspace, other]) await keepChanges(copy, `Work of ${copy.branch}`);
    await mergeBranch(repo, workspace, "The first");
    git(repo, "checkout", "-q", "-b", "try");
    await mergeBranch(repo, other, "The second");
    assert.deepEqual([await standing(workspace, repo), await standing(other, repo)], ["merged", "merged"]);
    git(repo, "checkout", "-q", "main");
    assert.deepEqual([await standing(workspace, repo), await standing(other, repo), (await lastMerge(repo))?.title], ["merged", "elsewhere", "The first"]);
    await mergeBranch(repo, other, "The second");
    assert.deepEqual([text("a.txt"), text("b.txt")], ["new", "new"]);
    await assert.rejects(undoMerge(repo, workspace.branch), /Something else came in after that, so take that back first: The second/);
    await undoMerge(repo, other.branch);
    await assert.rejects(undoMerge(repo, other.branch), /Nothing of that agent is in there now/);
    assert.equal(await undoMerge(repo, workspace.branch), "The first");
    assert.deepEqual([text("a.txt"), text("b.txt")], ["a", "b"]);
  });

  test("work that was taken back on one branch is still on another, and can be taken back there too", async (t) => {
    const { repo, workspace } = await open(t, { "a.txt": "a\n" });
    const now = async () => [readFileSync(join(repo, "a.txt"), "utf8").trim(), await standing(workspace, repo), (await lastMerge(repo))?.title];
    putFiles(workspace.path, { "a.txt": "new\n" });
    await keepChanges(workspace, "Work");
    git(repo, "update-ref", `refs/remotes/origin/${workspace.branch}`, workspace.branch);
    assert.deepEqual(await now(), ["a", "on its branch", undefined], "it was only pushed, so that others can look at it");
    await mergeBranch(repo, workspace, "Work");
    git(repo, "checkout", "-q", "-b", "try");
    await undoMerge(repo);
    assert.deepEqual(await now(), ["a", "taken back", undefined]);
    git(repo, "checkout", "-q", "main");
    assert.deepEqual(await now(), ["new", "merged", "Work"]);
    git(repo, "checkout", "-q", "try");
    await mergeBranch(repo, workspace, "Work");
    assert.deepEqual(await now(), ["new", "merged", "Work"]);
    git(repo, "checkout", "-q", "main");
    await undoMerge(repo);
    assert.deepEqual(await now(), ["a", "taken back", undefined]);
    git(repo, "checkout", "-q", "try");
    assert.deepEqual(await now(), ["new", "merged", "Work"]);
    await undoMerge(repo);
    assert.deepEqual(await now(), ["a", "taken back", undefined]);
  });

  test("a file with the longest name that Windows takes in a project also fits in a copy", async (t) => {
    const { repo, worktrees } = setup(t);
    const folder = "a-long-name-".repeat(8);
    const file = `${folder}/${"x".repeat(255 - join(repo, folder).length)}.md`;
    putFiles(repo, { [file]: "old\n" });
    commitAll(repo);
    const workspace = await createWorkspace(repo, "heron-1", worktrees);
    assert.ok(join(workspace.path, file).length > 260);
    putFiles(workspace.path, { [file]: "new\n" });
    assert.deepEqual(await changedFiles(workspace), [file]);
    await keepChanges(workspace, "Improve things");
    await mergeBranch(repo, workspace);
    assert.equal(readFileSync(join(repo, file), "utf8").trim(), "new");
    await removeWorkspace(workspace, false);
    assert.ok(!existsSync(workspace.path));
  });

  test("a merge that doesn't fit changes nothing", async (t) => {
    const { repo, workspace } = await open(t, { "a.txt": "old\n" });
    putFiles(workspace.path, { "a.txt": "new\n" });
    await keepChanges(workspace, "Improve things");
    putFiles(repo, { "a.txt": "not committed\n" });
    await assert.rejects(mergeBranch(repo, workspace), /would be overwritten/);
    assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "not committed\n");

    putFiles(repo, { "a.txt": "mine\n" });
    commitAll(repo);
    const head = git(repo, "rev-parse", "HEAD");
    await assert.rejects(mergeBranch(repo, workspace), /^Error: Nothing was merged, because your branch now has other changes in the same place: a\.txt\.$/);
    assert.deepEqual([git(repo, "rev-parse", "HEAD"), git(repo, "status", "--porcelain")], [head, ""]);

    assert.throws(() => git(repo, "merge", "-q", workspace.branch));
    const status = git(repo, "status", "--porcelain");
    await assert.rejects(mergeBranch(repo, workspace), /in the middle of a merge/);
    assert.equal(git(repo, "status", "--porcelain"), status, "the merge they are working on is still there");
  });

  test("a program in the project that is called like Git is never run", (t) => {
    const { repo } = setup(t);
    // Windows is the system that looks there first.
    copyFileSync(process.execPath, join(repo, process.platform === "win32" ? "git.exe" : "git"));
    const code = `import { git } from ${JSON.stringify(new URL("../src/git.ts", import.meta.url))}; console.log(await git(["--version"]));`;
    assert.match(execFileSync(process.execPath, ["--input-type=module", "--eval", code], { cwd: repo }).toString(), /^git version /);
  });

  test("a program that an agent plants for Git to run is never run", async (t) => {
    const { home, repo } = setup(t, { "a.txt": "a\n" });
    // The repo has a submodule, so Git looks inside that folder, which an agent can fill with a repo of its own.
    const library = join(home, "code", "library");
    putFiles(library, { "b.txt": "b\n" });
    const commit = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "x"];
    git(library, "init", "-q");
    git(library, "add", "-A");
    git(library, ...commit);
    git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "sub");
    git(repo, ...commit);
    const workspace = await createWorkspace(repo, "heron-1", join(home, ".teletraan", "worktrees"));

    const planted = join(home, "planted.txt").replaceAll("\\", "/");
    const program = `echo hi > '${planted}'`;
    const sub = join(workspace.path, "sub");
    git(sub, "init", "-q");
    putFiles(sub, { "b.txt": "b\n" });
    git(sub, "add", "-A");
    git(sub, ...commit);
    git(sub, "config", "core.fsmonitor", program);
    git(sub, "config", "filter.x.clean", `${program}; cat`);
    putFiles(sub, { ".gitattributes": "* filter=x\n", "b.txt": "changed\n", ".git/hooks/post-index-change": `#!/bin/sh\n${program}\n` });
    chmodSync(join(sub, ".git", "hooks", "post-index-change"), 0o755);
    putFiles(workspace.path, { "a.txt": "changed\n" });

    assert.ok((await changedFiles(workspace)).includes("a.txt"));
    await changeSummary(workspace);
    await changesTo(workspace, "a.txt");
    await keepChanges(workspace, "Keep");
    assert.ok(!existsSync(planted));
    git(workspace.path, "status");
    assert.ok(existsSync(planted), "this test is only worth something if plain Git does run it");
  });
});
