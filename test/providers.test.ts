import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { claude } from "../src/providers/claude.ts";
import { codex } from "../src/providers/codex.ts";
import type { AgentEvent, Approver, RunOptions } from "../src/types.ts";
import { createWorkspace } from "../src/workspace.ts";
import { findExecutable } from "../src/which.ts";
import { fakeAnthropic, fakeOpenAI } from "./fake-models.ts";

// Works in sh, Git Bash and PowerShell.
const command = "echo hi > marker.txt";
// A clean environment: no real account settings or keys can leak into a test.
const pathOnly = Object.fromEntries(
  ["PATH", "SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP", "LANG"].map((name) => [name, process.env[name]]),
);

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "teletraan-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(repo);
  mkdirSync(home);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "start");
  return { root, repo, home };
}

const cases = [
  {
    provider: claude,
    fake: fakeAnthropic,
    executable: () => findExecutable("claude"),
    env: (url: string, home: string) => ({
      ...pathOnly, HOME: home, USERPROFILE: home, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "test-only",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    }),
  },
  {
    provider: codex,
    fake: fakeOpenAI,
    executable: () => findExecutable("codex", resolve("node_modules/.bin")),
    env: (url: string, home: string) => {
      writeFileSync(
        join(home, "config.toml"),
        `model = "test-model"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${url}/v1"\nwire_api = "responses"\n`,
      );
      return { ...pathOnly, HOME: home, USERPROFILE: home, CODEX_HOME: home };
    },
  },
];

for (const { provider, fake, executable, env } of cases) {
  const begin = async (t: TestContext, approve: Approver, hang = false) => {
    const { root, repo, home } = setup(t);
    const model = await fake(command, hang);
    t.after(() => model.close());
    const workspace = await createWorkspace(repo, provider.id, join(root, "worktrees"));
    const events: AgentEvent[] = [];
    const options: RunOptions = {
      prompt: "Create the marker file.", cwd: workspace.path, approve, executable: executable(),
      env: env(model.url, home), onEvent: (event) => events.push(event),
    };
    return { run: provider.start(options), events, workspace, repo, model };
  };

  test(`${provider.id}: an approved command runs only in the agent's own copy`, { timeout: 60_000 }, async (t) => {
    const asked: string[] = [];
    const { run, events, workspace, repo } = await begin(t, async (request) => {
      asked.push(request.detail);
      return "allow";
    });
    assert.equal(await run.done, "completed", JSON.stringify(events));
    assert.equal(asked.length, 1, JSON.stringify(events));
    assert.match(asked[0]!, /echo hi > marker\.txt/);
    assert.ok(existsSync(join(workspace.path, "marker.txt")));
    assert.ok(!existsSync(join(repo, "marker.txt")));
    assert.ok(events.some((event) => event.type === "text" && event.text === "All done."));
  });

  test(`${provider.id}: a denied command does not run`, { timeout: 60_000 }, async (t) => {
    const { run, events, workspace } = await begin(t, async () => "deny");
    await run.done;
    assert.ok(events.some((event) => event.type === "approval" && event.decision === "deny"), JSON.stringify(events));
    assert.ok(!existsSync(join(workspace.path, "marker.txt")));
  });

  test(`${provider.id}: a broken approver counts as a denial`, { timeout: 60_000 }, async (t) => {
    const { run, events, workspace } = await begin(t, async () => {
      throw new Error("approver crashed");
    });
    await run.done;
    assert.ok(events.some((event) => event.type === "approval" && event.decision === "deny"), JSON.stringify(events));
    assert.ok(!existsSync(join(workspace.path, "marker.txt")));
  });

  test(`${provider.id}: stop ends a run that is waiting on the model`, { timeout: 60_000 }, async (t) => {
    const { run, events, model } = await begin(t, async () => "deny", true);
    await model.called;
    const from = Date.now();
    await run.stop();
    assert.equal(await run.done, "stopped", JSON.stringify(events));
    t.diagnostic(`stopped in ${Date.now() - from} ms`);
  });

  test(`${provider.id}: stop during an approval prompt leaves the command unrun`, { timeout: 60_000 }, async (t) => {
    let markAsked!: () => void;
    const asked = new Promise<void>((resolve) => (markAsked = resolve));
    const { run, workspace } = await begin(t, (_request, signal) => {
      markAsked();
      return new Promise((resolve) => signal.addEventListener("abort", () => resolve("allow"), { once: true }));
    });
    await asked;
    await run.stop();
    assert.equal(await run.done, "stopped");
    assert.ok(!existsSync(join(workspace.path, "marker.txt")));
  });
}

test("codex: a signed-out Codex fails straight away and says how to sign in", { timeout: 60_000 }, async (t) => {
  const { repo, home } = setup(t);
  const events: AgentEvent[] = [];
  const run = codex.start({
    prompt: "Hello", cwd: repo, approve: async () => "deny", onEvent: (event) => events.push(event),
    executable: findExecutable("codex", resolve("node_modules/.bin")),
    env: { ...pathOnly, HOME: home, USERPROFILE: home, CODEX_HOME: home },
  });
  assert.equal(await run.done, "failed");
  assert.match(JSON.stringify(events), /codex login/);
});
