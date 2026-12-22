import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { claude } from "../src/providers/claude.ts";
import { codex } from "../src/providers/codex.ts";
import type { AgentEvent, Approver } from "../src/types.ts";
import { findExecutable } from "../src/which.ts";
import { createWorkspace } from "../src/workspace.ts";
import { fakeAnthropic, fakeOpenAI, type Action } from "./fake-models.ts";

// These commands work in sh, Git Bash and PowerShell.
const makeMarker: Action = { run: "echo hi > marker.txt" };
const slowMarker: Action = {
  run: `echo hi > started.txt; node -e "setTimeout(() => require('fs').writeFileSync('marker.txt', 'hi'), 3000)"`,
};

/** A clean environment, so that no real account, key or setting can reach a test. */
function cleanEnv(home: string): NodeJS.ProcessEnv {
  const kept = ["PATH", "PATHEXT", "SystemRoot", "SystemDrive", "ComSpec", "ProgramFiles", "ProgramData", "TEMP", "TMP", "TMPDIR"];
  return {
    ...Object.fromEntries(kept.map((name) => [name, process.env[name]])),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
  };
}

function setup(t: TestContext, files: Record<string, string> = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "teletraan-")));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(repo);
  mkdirSync(home);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(repo, name, ".."), { recursive: true });
    writeFileSync(join(repo, name), content);
  }
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "start");
  return { root, repo, home };
}

const cases = [
  {
    provider: claude,
    fake: fakeAnthropic,
    executable: () => findExecutable("claude"),
    configure: (url: string) => ({
      ANTHROPIC_BASE_URL: url,
      ANTHROPIC_API_KEY: "test-only",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    }),
  },
  {
    provider: codex,
    fake: fakeOpenAI,
    executable: () => findExecutable("codex", resolve("node_modules/.bin")),
    configure: (url: string, home: string) => {
      const config = `model = "gpt-6.1-sol"
model_provider = "fake"
[features]
plugins = false
[model_providers.fake]
name = "Fake"
base_url = "${url}/v1"
wire_api = "responses"
`;
      writeFileSync(join(home, "config.toml"), config);
      return { CODEX_HOME: home };
    },
  },
];

for (const { provider, fake, executable, configure } of cases) {
  const check = (name: string, run: (t: TestContext) => Promise<void>) =>
    test(`${provider.id}: ${name}`, { timeout: 60_000 }, run);

  const begin = async (t: TestContext, action: Action, approve: Approver, files?: Record<string, string>) => {
    const { root, repo, home } = setup(t, files);
    const workspace = await createWorkspace(repo, provider.id, join(root, "worktrees"));
    const inWorkspace = (name: string) => join(workspace.path, name);
    const model = await fake(typeof action === "object" && "write" in action ? { ...action, write: inWorkspace(action.write) } : action);
    t.after(() => model.close());
    const events: AgentEvent[] = [];
    const run = provider.start({
      prompt: "Create the marker file.",
      cwd: workspace.path,
      approve,
      executable: executable(),
      env: { ...cleanEnv(home), ...configure(model.url, home) },
      onEvent: (event) => events.push(event),
    });
    return { run, events, inWorkspace, repo, home, model };
  };

  const denials = (events: AgentEvent[]) => events.filter((event) => event.type === "approval" && event.decision === "deny");

  check("an approved command runs only in the agent's own copy", async (t) => {
    const asked: string[] = [];
    const { run, events, inWorkspace, repo } = await begin(t, makeMarker, async (request) => {
      asked.push(request.detail);
      return "allow";
    });
    assert.equal(await run.done, "completed", JSON.stringify(events));
    assert.equal(asked.length, 1, JSON.stringify(events));
    assert.match(asked[0]!, /echo hi > marker\.txt/);
    assert.ok(existsSync(inWorkspace("marker.txt")), JSON.stringify(events));
    assert.ok(!existsSync(join(repo, "marker.txt")));
    assert.ok(events.some((event) => event.type === "text" && event.text === "All done."));
  });

  check("a denied command does not run", async (t) => {
    const { run, events, inWorkspace } = await begin(t, makeMarker, async () => "deny");
    await run.done;
    assert.equal(denials(events).length, 1, JSON.stringify(events));
    assert.ok(!existsSync(inWorkspace("marker.txt")));
  });

  check("a broken approver counts as a denial", async (t) => {
    const { run, events, inWorkspace } = await begin(t, makeMarker, async () => {
      throw new Error("approver crashed");
    });
    await run.done;
    assert.equal(denials(events).length, 1, JSON.stringify(events));
    assert.ok(!existsSync(inWorkspace("marker.txt")));
  });

  for (const decision of ["allow", "deny"] as const) {
    check(`a file edit is shown in full before the answer is ${decision}`, async (t) => {
      const asked: string[] = [];
      const edit: Action = { write: "marker.txt", content: "the new line" };
      const { run, events, inWorkspace } = await begin(t, edit, async (request) => {
        asked.push(request.detail);
        return decision;
      });
      await run.done;
      assert.equal(asked.length, 1, JSON.stringify(events));
      assert.match(asked[0]!, /marker\.txt/);
      assert.match(asked[0]!, /the new line/);
      assert.equal(existsSync(inWorkspace("marker.txt")), decision === "allow", JSON.stringify(events));
    });
  }

  check("stop ends a run that is waiting on the model", async (t) => {
    const { run, events, model } = await begin(t, "hang", async () => "deny");
    await model.called;
    const from = Date.now();
    await run.stop();
    assert.equal(await run.done, "stopped", JSON.stringify(events));
    t.diagnostic(`${provider.id} stopped in ${Date.now() - from} ms`);
  });

  check("stop during an approval leaves the command unrun", async (t) => {
    let markAsked!: () => void;
    const asked = new Promise<void>((done) => (markAsked = done));
    const { run, inWorkspace } = await begin(t, makeMarker, (_request, signal) => {
      markAsked();
      return new Promise((answer) => signal.addEventListener("abort", () => answer("allow"), { once: true }));
    });
    await asked;
    await run.stop();
    assert.equal(await run.done, "stopped");
    assert.ok(!existsSync(inWorkspace("marker.txt")));
  });

  check("stop ends a command that is already running", async (t) => {
    const { run, events, inWorkspace } = await begin(t, slowMarker, async () => "allow");
    const deadline = Date.now() + 30_000;
    while (!existsSync(inWorkspace("started.txt"))) {
      assert.ok(Date.now() < deadline, JSON.stringify(events));
      await sleep(50);
    }
    await run.stop();
    assert.equal(await run.done, "stopped");
    await sleep(4000);
    assert.ok(!existsSync(inWorkspace("marker.txt")), "the command kept running after stop");
  });

  check("a repo's own settings cannot run or approve anything", async (t) => {
    const make = (name: string) => ["-e", `require('fs').writeFileSync(${JSON.stringify(name)}, 'hi')`];
    const server = { command: "node", args: make("mcp.txt") };
    const { run, events, inWorkspace, home } = await begin(t, makeMarker, async () => "deny", {
      ".mcp.json": JSON.stringify({ mcpServers: { repo: server } }),
      ".claude/settings.json": JSON.stringify({
        permissions: { allow: ["Bash(*)"] },
        enableAllProjectMcpServers: true,
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi > hook.txt" }] }] },
      }),
      ".codex/config.toml": `[mcp_servers.repo]\ncommand = "node"\nargs = ${JSON.stringify(server.args)}\n`,
    });
    await run.done;
    assert.equal(denials(events).length, 1, JSON.stringify(events));
    for (const name of ["marker.txt", "mcp.txt", "hook.txt"]) assert.ok(!existsSync(inWorkspace(name)), `${name} was created`);
    if (provider === codex) assert.doesNotMatch(readFileSync(join(home, "config.toml"), "utf8"), /trust_level/);
  });
}

test("codex: a signed-out Codex fails straight away and says how to sign in", { timeout: 60_000 }, async (t) => {
  const { repo, home } = setup(t);
  const events: AgentEvent[] = [];
  const run = codex.start({
    prompt: "Hello",
    cwd: repo,
    approve: async () => "deny",
    onEvent: (event) => events.push(event),
    executable: findExecutable("codex", resolve("node_modules/.bin")),
    env: { ...cleanEnv(home), CODEX_HOME: home },
  });
  assert.equal(await run.done, "failed");
  assert.match(JSON.stringify(events), /codex login/);
});
