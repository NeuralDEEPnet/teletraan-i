import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { changedFiles, changesTo, changeSummary, createWorkspace, keepChanges } from "../src/workspace.ts";
import { git, putFiles, setup } from "./setup.ts";

describe("an agent's copy", { concurrency: 4, timeout: 60_000 }, () => {
  const open = async (t: TestContext, files: Record<string, string>) => {
    const place = setup(t, files);
    return { ...place, workspace: await createWorkspace(place.repo, "heron-1", place.worktrees) };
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
