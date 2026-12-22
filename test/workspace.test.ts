import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { adviceOn, beginProject, changeCounts, changedFiles, changesTo, changeSummary, createWorkspace, keepChanges, mergeBranch, placeForPackages, problemWith, removeWorkspace } from "../src/workspace.ts";
import { git, putFiles, setup } from "./setup.ts";

describe("an agent's copy", { concurrency: 4, timeout: 60_000 }, () => {
  const open = async (t: TestContext, files: Record<string, string>) => {
    const place = setup(t, files);
    return { ...place, workspace: await createWorkspace(place.repo, "heron-1", place.worktrees) };
  };
  const commitAll = (repo: string) => {
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "my own work");
  };

  test("any folder of a single project can be made ready, and keys stay out of it", async (t) => {
    const { home, repo } = setup(t);
    const folder = join(home, "ideas", "shop");
    putFiles(folder, { "index.html": "<h1>Shop</h1>\n", ".env": "KEY=secret\n", "node_modules/a/index.js": "1\n" });
    assert.match((await problemWith(folder))!, /not a Git repository/);
    await beginProject(folder);
    assert.equal(await problemWith(folder), undefined);
    assert.deepEqual(git(folder, "ls-files").split("\n"), [".gitignore", "index.html"]);
    assert.equal(git(folder, "status", "--porcelain"), "");
    await createWorkspace(folder, "first", join(home, "copies"));

    // A repo without a commit keeps its own list.
    const started = join(home, "ideas", "started");
    putFiles(started, { ".gitignore": "*.log\n", "a.log": "", "a.txt": "a\n" });
    git(started, "init", "-q");
    assert.match((await problemWith(started))!, /no commit yet/);
    await beginProject(started);
    assert.deepEqual(git(started, "ls-files").split("\n"), [".gitignore", "a.txt"]);
    assert.equal(readFileSync(join(started, ".gitignore"), "utf8"), "*.log\n");

    for (const tooMuch of [homedir(), dirname(homedir())]) await assert.rejects(beginProject(tooMuch), /more than one project/);
    assert.equal(await problemWith(repo), undefined);
  });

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

  test("changes that bring in packages, or that others run, are pointed out", () => {
    assert.equal(adviceOn(["src/a.ts", "docs/requirements.md", "go.modest"]), undefined);
    assert.match(adviceOn(["a.ts", "package.json", "package-lock.json"])!, /^Look at package\.json and package-lock\.json before you merge\./);
    assert.match(adviceOn(["api/pyproject.toml"])!, /^Look at api\/pyproject\.toml before/);
    assert.match(adviceOn(["a/go.mod", "b/go.mod", "c/go.mod", "d/go.mod"])!, /^Look at a\/go\.mod, b\/go\.mod, and 2 more like that before/);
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
    const code = `import { git } from ${JSON.stringify(new URL("../src/workspace.ts", import.meta.url))}; console.log(await git(["--version"]));`;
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
