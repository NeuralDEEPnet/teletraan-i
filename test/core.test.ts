import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ControlRoom, type Entry, type RoomOptions } from "../src/core.ts";
import { claude } from "../src/providers/claude.ts";
import { codex } from "../src/providers/codex.ts";
import type { Provider } from "../src/types.ts";
import { findExecutable } from "../src/which.ts";
import { fakeAnthropic, fakeOpenAI } from "./fake-models.ts";
import { cleanEnv, puppet, putFiles, setup, until } from "./setup.ts";

const yes = { allow: true } as const;

describe("control room", { concurrency: 4, timeout: 60_000 }, () => {
  const open = (t: TestContext, options: Partial<RoomOptions> = {}) => {
    // Cleanup runs in the order it is asked for, and the agents must stop before their folder goes.
    t.after(() => room.stopAll());
    const { repo, worktrees, home } = setup(t, { "shared.txt": "start\n" });
    const { provider, runs } = puppet();
    const log: Entry[] = [];
    const room = new ControlRoom({ providers: { puppet: provider }, record: (entry) => log.push(entry), attended: true, worktrees, ...options });
    const launch = (task: string) => room.launch(task, { provider: "puppet", repo });
    // Copies are made at the same time, so agents can start in any order.
    const running = async (task: string) => {
      await until(() => runs.some((run) => run.options.prompt === task), `"${task}" to start`);
      return runs.find((run) => run.options.prompt === task)!;
    };
    return { room, runs, log, launch, running, repo, home };
  };

  test("agents work at the same time, and the rest wait in line", async (t) => {
    const { room, launch, running } = open(t, { maxAgents: 2 });
    ["one", "two", "three"].forEach(launch);
    assert.deepEqual(room.agents.map((agent) => agent.state), ["working", "working", "waiting"]);
    (await running("one")).finish();
    await running("three");
    assert.deepEqual(room.agents.map((agent) => agent.state), ["completed", "working", "working"]);
    await running("two");
    assert.equal(new Set(room.agents.map((agent) => agent.workspace!.path)).size, 3, "each agent needs its own copy");
  });

  test("requests share one queue, and each answer reaches the agent that asked", async (t) => {
    const { room, launch, running, log } = open(t);
    launch("one");
    launch("two");
    const [one, two] = [await running("one"), await running("two")];
    const first = one.ask("npm install", "I need the packages");
    const second = two.ask("ls /etc");
    assert.deepEqual(room.pending.map(({ number, request }) => [number, request.detail]), [[1, "npm install"], [2, "ls /etc"]]);
    assert.equal(room.answer(2, { allow: false, reason: "Not needed" }), "answered");
    assert.deepEqual(await second, { allow: false, reason: "Not needed" });
    assert.equal(room.answer(1, yes), "answered");
    assert.deepEqual(await first, yes);
    assert.equal(room.answer(1, yes), "gone", "an answer counts once");
    void one.ask("npm test");
    assert.equal(room.pending[0]!.number, 3, "a number is never used twice");
    const answers = log.filter((entry) => entry.type === "approval").map((entry) => [entry.name, entry.request.detail, entry.answer.allow]);
    assert.deepEqual(answers, [[room.agents[1]!.name, "ls /etc", false], [room.agents[0]!.name, "npm install", true]]);
  });

  test("a yes to something hard to undo takes a second step", async (t) => {
    const { room, runs, launch } = open(t);
    launch("one");
    await until(() => runs.length === 1);
    const push = runs[0]!.ask("git push --force origin main");
    assert.deepEqual(room.pending[0]!.risks, ["goes public", "deletes data"]);
    assert.equal(room.answer(1, yes), "not sure");
    assert.equal(room.pending.length, 1);
    assert.equal(room.answer(1, yes, true), "answered");
    assert.deepEqual(await push, yes);
    void runs[0]!.ask("git push");
    assert.equal(room.answer(2, { allow: false }), "answered", "a no never needs a second step");
  });

  test("with nobody there, every request is refused", async (t) => {
    const { room, runs, launch } = open(t, { attended: false });
    launch("one");
    await until(() => runs.length === 1);
    assert.equal((await runs[0]!.ask("ls")).allow, false);
    assert.equal(room.pending.length, 0);
  });

  test("stop all ends every agent, refuses what they asked, and starts nobody from the line", async (t) => {
    const { room, runs, launch } = open(t, { maxAgents: 1 });
    launch("one");
    launch("two");
    await until(() => runs.length === 1);
    const asked = runs[0]!.ask("ls");
    await room.stopAll();
    assert.equal((await asked).allow, false);
    await sleep(100);
    assert.deepEqual(room.agents.map((agent) => agent.state), ["stopped", "stopped"]);
    assert.equal(runs.length, 1);
  });

  test("an agent that works too long is stopped, but waiting for the person doesn't count", async (t) => {
    const { room, launch, running } = open(t, { maxMinutes: 1 / 60 });
    const [busy, asking] = [launch("one"), launch("two")];
    void (await running("two")).ask("ls");
    await until(() => busy.state === "stopped");
    await sleep(1500);
    assert.match(busy.message!, /limit/);
    assert.equal(asking.state, "working");
    assert.equal(room.pending.length, 1);
  });

  test("a message waits for the agent to finish, then carries on in the same session and copy", async (t) => {
    const { room, runs, launch } = open(t);
    const agent = launch("Fix the page");
    await until(() => runs.length === 1);
    room.tell(agent, "Also fix the title");
    assert.equal(runs.length, 1);
    runs[0]!.finish();
    await until(() => runs.length === 2);
    assert.equal(runs[0]!.options.prompt, "Fix the page");
    assert.equal(runs[1]!.options.prompt, "Also fix the title");
    assert.equal(runs[1]!.options.resume, "session-1");
    assert.equal(runs[1]!.options.cwd, runs[0]!.options.cwd);
    runs[1]!.finish();
    await until(() => agent.state === "completed");
    room.tell(agent, "One more thing");
    await until(() => runs.length === 3);
  });

  test("it points out a file that two agents both changed", async (t) => {
    const { room, runs, launch } = open(t);
    launch("one");
    launch("two");
    await until(() => runs.length === 2);
    runs.forEach(({ options }, index) => putFiles(options.cwd, { "shared.txt": `${index}\n`, [`own-${index}.txt`]: "mine\n" }));
    assert.deepEqual(await room.clashes(), [{ file: "shared.txt", names: room.agents.map((agent) => agent.name) }]);
  });

  test("what goes wrong is told, and the next agent still starts", async (t) => {
    const { room, runs, launch, home } = open(t, { maxAgents: 1 });
    const lost = room.launch("one", { provider: "puppet", repo: home });
    launch("two");
    await until(() => runs.length === 1);
    assert.equal(lost.state, "failed");
    assert.match(lost.message!, /not a git repository/i);
    assert.throws(() => room.launch("three", { provider: "nothing", repo: home }), /no tool called nothing/);
  });

  test("Claude Code and Codex work side by side, and one queue holds the requests of both", async (t) => {
    const { repo, home, worktrees } = setup(t);
    const [forClaude, forCodex] = [join(home, "claude.txt"), join(home, "codex.txt")];
    const write = (file: string) => ({ run: `echo hi > "${file}"`, leave: "I need to write there" });
    const [anthropic, openai] = [await fakeAnthropic(write(forClaude)), await fakeOpenAI(write(forCodex))];
    t.after(() => [anthropic, openai].forEach((model) => model.close()));
    putFiles(home, {
      ".codex/config.toml": `model = "gpt-6.1-sol"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${openai.url}/v1"\nwire_api = "responses"\n`,
    });
    const env = {
      ...cleanEnv(home), CODEX_HOME: join(home, ".codex"),
      ANTHROPIC_BASE_URL: anthropic.url, ANTHROPIC_API_KEY: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    const using = (provider: Provider, executable: string): Provider => ({ ...provider, start: (options) => provider.start({ ...options, env, executable }) });
    const room = new ControlRoom({
      providers: { claude: using(claude, findExecutable("claude")), codex: using(codex, findExecutable("codex", resolve("node_modules/.bin"))) },
      record() {}, attended: true, worktrees,
    });
    for (const provider of ["claude", "codex"]) room.launch("Write the file", { provider, repo });
    await until(() => room.pending.length === 2);
    for (const { number, agent } of room.pending) room.answer(number, { allow: agent.provider === "codex" }, true);
    await until(() => room.agents.every((agent) => agent.state === "completed"));
    assert.ok(!existsSync(forClaude), "Claude Code was refused");
    assert.ok(existsSync(forCodex), "Codex was approved");
  });
});
