import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { nameOf, placeOf, push, PushProblem, targetOf, unsentOf } from "../src/remote.ts";
import { FakeGitHub, putOnGitHub } from "./fake-github.ts";
import { git, putFiles, setup } from "./setup.ts";

describe("where the person's branch goes", { concurrency: 4, timeout: 120_000 }, () => {
  const open = (t: TestContext) => {
    const { home, repo } = setup(t, { "page.txt": "old\n" });
    return { home, repo, bare: putOnGitHub(home, repo) };
  };
  const commit = (repo: string, title: string, files: Record<string, string> = {}) => {
    putFiles(repo, files);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "--allow-empty", "-m", title);
  };

  test("the address of a remote says which website it is on", () => {
    const project = "someone/lantern";
    for (const address of ["https://github.com/someone/lantern.git", "https://token@github.com/someone/lantern", "git@github.com:someone/lantern.git", "ssh://git@github.com/someone/lantern.git", "ssh://git@ssh.github.com:443/someone/lantern.git", "github.com:someone/lantern/"]) {
      assert.deepEqual(placeOf(address), { host: "github.com", project }, address);
    }
    assert.deepEqual(placeOf("https://gitlab.com/group/part/lantern.git"), { host: "gitlab.com", project: "group/part/lantern" });
    for (const address of ["/srv/git/lantern.git", "../lantern", "C:\\code\\lantern", "C:/code/lantern", "file:///srv/git/lantern.git"]) assert.equal(placeOf(address), undefined, address);
  });

  test("only new commits go out, and those that change what GitHub runs are pointed out", async (t) => {
    const { repo, bare } = open(t);
    const target = (await targetOf(repo))!;
    assert.deepEqual([target.branch, target.remote, target.name, target.isNew, nameOf(target)], ["main", "origin", "main", false, "GitHub"]);
    assert.equal((await unsentOf(repo, target)).count, 0);

    commit(repo, "Renew the page", { "page.txt": "new\n" });
    commit(repo, "Test each push", { ".github/workflows/ci.yml": "on: push\n", ".github/notes.md": "none\n" });
    assert.deepEqual(await unsentOf(repo, target), { count: 2, titles: ["Test each push", "Renew the page"], workflows: [".github/workflows/ci.yml"] });
    await push(repo, target);
    assert.equal(git(repo, "--git-dir", bare, "rev-parse", "main"), git(repo, "rev-parse", "HEAD"));
    assert.equal((await unsentOf(repo, target)).count, 0);
  });

  test("a new branch gets a place of its own there, and one with another name keeps it", async (t) => {
    const { repo, bare } = open(t);
    git(repo, "switch", "-q", "-c", "ideas");
    commit(repo, "An idea");
    const target = (await targetOf(repo))!;
    assert.deepEqual([target.name, target.isNew], ["ideas", true]);
    assert.deepEqual(await unsentOf(repo, target), { count: 1, titles: ["An idea"], workflows: [] });
    await push(repo, target);
    assert.equal(git(repo, "--git-dir", bare, "log", "-1", "--format=%s", "ideas"), "An idea");
    assert.equal((await targetOf(repo))!.isNew, false);

    git(repo, "switch", "-q", "-c", "work", "--track", "origin/ideas");
    git(repo, "config", "push.default", "upstream");
    assert.equal((await targetOf(repo))!.name, "ideas");

    git(repo, "switch", "-q", "--detach");
    assert.equal(await targetOf(repo), undefined);
    git(repo, "switch", "-q", "main");
    git(repo, "remote", "remove", "origin");
    assert.equal(await targetOf(repo), undefined);
  });

  test("a push that can't work says what to do", async (t) => {
    const { home, repo, bare } = open(t);
    const other = join(home, "other");
    git(repo, "clone", "-q", bare, other);
    git(other, "-c", "user.name=Other", "-c", "user.email=other@example.com", "commit", "-q", "--allow-empty", "-m", "From elsewhere");
    git(other, "push", "-q");
    commit(repo, "From here");
    const target = (await targetOf(repo))!;
    await assert.rejects(push(repo, target), /^Error: GitHub has commits on main that you don't have yet\. Get them first, such as with git pull/);

    // The person's own hooks have a say, as always.
    putFiles(repo, { ".git/hooks/pre-push": "#!/bin/sh\necho 'The tests fail' >&2\nexit 1\n" });
    chmodSync(join(repo, ".git/hooks/pre-push"), 0o755);
    await assert.rejects(push(repo, target), /The tests fail/);

    putFiles(home, { "ssh.js": "console.error('git@github.com: Permission denied (publickey).'); process.exit(255);" });
    await assert.rejects(push(repo, target), (error) => error instanceof PushProblem && error.needsTerminal && /could not sign in to GitHub/.test(error.message));
  });

  test("where Git has no login, that of GitHub's own program does", async (t) => {
    const { home, repo, bare } = open(t);
    const github = new FakeGitHub(home, { isSignedIn: false });
    const { PATH } = process.env;
    Object.assign(process.env, { PATH: [github.folder, PATH].join(delimiter), GH_HOST: "github.test" });
    git(repo, "--git-dir", bare, "config", "http.receivepack", "true");
    // Git asks this server for github.test, as if it was a proxy. Behind it is what Git itself brings along for a website.
    const server = createServer((request, response) => {
      const { pathname, search } = new URL(request.url!, "http://github.test");
      if (request.headers.authorization !== `Basic ${Buffer.from("someone:from-gh").toString("base64")}`) return void response.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' }).end();
      const env = { ...process.env, GIT_PROJECT_ROOT: home, GIT_HTTP_EXPORT_ALL: "1", REMOTE_USER: "someone", PATH_INFO: pathname.replace(/^\/someone\/lantern\.git/, "/remote.git"), QUERY_STRING: search.slice(1), REQUEST_METHOD: request.method!, CONTENT_TYPE: request.headers["content-type"] ?? "", HTTP_CONTENT_ENCODING: String(request.headers["content-encoding"] ?? "") };
      const backend = spawn("git", ["http-backend"], { env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      request.pipe(backend.stdin);
      const chunks: Buffer[] = [];
      backend.stdout.on("data", (chunk) => chunks.push(chunk)).on("end", () => {
        const answer = Buffer.concat(chunks);
        const end = answer.indexOf("\r\n\r\n");
        const headers = Object.fromEntries(answer.subarray(0, end).toString().split("\r\n").map((line) => line.split(": ")));
        response.writeHead(Number.parseInt(headers.Status ?? "200"), headers).end(answer.subarray(end + 4));
      });
    }).listen(0, "127.0.0.1");
    t.after(() => server.close());
    await new Promise((resolve) => server.once("listening", resolve));
    git(repo, "remote", "set-url", "origin", "http://github.test/someone/lantern.git");
    git(repo, "config", "http.proxy", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    git(repo, "config", "credential.helper", "");

    commit(repo, "Renew the page");
    const target = (await targetOf(repo))!;
    await assert.rejects(push(repo, target), (error) => error instanceof PushProblem && error.needsTerminal);
    github.signIn();
    await push(repo, target);
    assert.equal(git(repo, "--git-dir", bare, "rev-parse", "main"), git(repo, "rev-parse", "HEAD"));
    assert.ok(!existsSync(join(home, ".git-credentials")) && !/from-gh/.test(git(repo, "config", "--list")), "the login is written nowhere");
  });
});
