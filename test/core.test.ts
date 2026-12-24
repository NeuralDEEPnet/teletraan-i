import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ControlRoom, type Entry, type RoomOptions } from "../src/core.ts";
import type { Action, Script } from "./fake-models.ts";
import { realTools } from "./real-tools.ts";
import { puppet, putFiles, setup, shell, until } from "./setup.ts";

const yes = { allow: true } as const;

describe("control room", { concurrency: 4, timeout: 120_000 }, () => {
  const open = (t: TestContext, options: Partial<RoomOptions> = {}) => {
    // Cleanup runs in the order it is asked for, and the agents must stop before their folder goes.
    t.after(() => room.stopAll());
    const { repo, worktrees, home } = setup(t, { "shared.txt": "start\n" });
    const { provider, runs } = puppet();
    const log: Entry[] = [];
    const room = new ControlRoom({ providers: [provider], record: (entry) => log.push(entry), attended: true, worktrees, ...options });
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
    void runs[0]!.ask("npm install re\u0430ct");
    assert.deepEqual(room.pending[0]!.risks, ["mixes letters that look alike"]);
  });

  test("where every command asks, an agent that has only commands can look at its copy without them", async (t) => {
    const { provider, runs } = puppet();
    const { room, log } = open(t, { providers: [
      { ...provider, id: "free", asksFirst: async () => false, looksWithCommands: true },
      { ...provider, id: "has its own", asksFirst: async () => true },
      { ...provider, id: "blind", asksFirst: async () => true, looksWithCommands: true },
    ] });
    const { repo } = setup(t, { "shared.txt": "start\n" });
    for (const tool of ["free", "has its own", "blind"]) room.launch(tool, { provider: tool, repo });
    await until(() => runs.length === 3);
    const toolsOf = (task: string) => runs.find(({ options }) => options.prompt === task)!.options.tools ?? [];
    assert.deepEqual([toolsOf("free"), toolsOf("has its own")], [[], []]);
    assert.deepEqual(toolsOf("blind").map(({ name }) => name), ["read_file", "list_files", "search_files"]);
    assert.match(String(await toolsOf("blind")[0]!.run({ path: "shared.txt", from: 1, lines: 10 })), /^start\r?\n$/);
    // The person sees what it looks at.
    assert.deepEqual(log.flatMap((entry) => (entry.type === "tool" ? [[entry.tool, entry.detail]] : [])), [["read", "shared.txt"]]);
  });

  test("a yes can count every time that the same command comes up", async (t) => {
    const { room, launch, running, repo } = open(t);
    launch("one");
    launch("two");
    const [one, two] = [await running("one"), await running("two")];
    const everyTime = { allow: true, as: "every time" } as const;
    const first = one.ask("npm start");
    assert.deepEqual([room.pending[0]!.canRepeat, room.pending[0]!.isRepeat], [true, undefined]);
    room.answer(1, yes);
    assert.deepEqual(await first, yes);

    const asked = [one.ask("npm start"), two.ask("npm start")];
    assert.ok(room.pending.every(({ isRepeat }) => isRepeat));
    room.answer(2, everyTime);
    assert.deepEqual(await Promise.all(asked), [everyTime, everyTime], "it also answers who asks the same right now");
    assert.deepEqual(await two.ask("npm start", "Once more"), everyTime);
    assert.deepEqual(room.everyTime, ["npm start"]);

    void one.ask("npm start -- --host");
    void one.ask("npm start", undefined, join(one.options.cwd, "server"));
    void one.ask("npm start", undefined, repo);
    assert.equal(room.pending.length, 3, "another command or another place is not the same");
    const push = two.ask("git push");
    assert.equal(room.pending[3]!.canRepeat, false);
    room.answer(room.pending[3]!.number, everyTime, true);
    assert.deepEqual(await push, yes);
    void two.ask("git push");
    assert.ok(!room.pending[3]!.isRepeat, "what goes public needs a look every time");

    room.askAgain();
    void two.ask("npm start");
    assert.deepEqual([room.everyTime, room.pending[4]!.isRepeat], [[], undefined]);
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

  test("a message that comes before the agent begins is part of its first order", async (t) => {
    const { room, launch, runs } = open(t);
    const agent = launch("one");
    room.tell(agent, "and two");
    await until(() => runs.length === 1);
    assert.equal(runs[0]!.options.prompt, "one\n\nand two");
    runs[0]!.finish();
    await until(() => agent.state === "completed", "the end");
    await sleep(100);
    assert.equal(runs.length, 1, "there is nothing left to say");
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
    const lost = room.launch("one", { provider: "puppet", repo: join(home, "nowhere") });
    launch("two");
    await until(() => runs.length === 1);
    assert.equal(lost.state, "failed");
    assert.match(lost.message!, /^There is no folder called/);
    assert.throws(() => room.launch("three", { provider: "nothing", repo: home }), /no tool called nothing/);
  });

  /** A room with the real programs, each on its own stand-in model. */
  const openReal = async (t: TestContext, scripts: { claude: Script; codex: Script }) => {
    t.after(() => room.stopAll());
    const { repo, home, worktrees } = setup(t);
    const log: Entry[] = [];
    const room = new ControlRoom({
      providers: await realTools(t, home, scripts),
      record: (entry) => log.push(entry), attended: true, worktrees,
    });
    return { room, log, repo, home };
  };

  test("Claude Code and Codex work side by side, and one queue holds the requests of both", async (t) => {
    const write = (name: string) => ({ run: `echo hi > "../../../../${name}"`, leave: "I need to write there" });
    const { room, repo, home } = await openReal(t, { claude: write("claude.txt"), codex: write("codex.txt") });
    for (const provider of ["claude", "codex"]) room.launch("Write the file", { provider, repo });
    await until(() => room.pending.length === 2);
    for (const { number, agent } of room.pending) room.answer(number, { allow: agent.provider === "codex" }, true);
    await until(() => room.agents.every((agent) => agent.state === "completed"));
    assert.ok(!existsSync(join(home, "claude.txt")), "Claude Code was refused");
    assert.ok(existsSync(join(home, "codex.txt")), "Codex was approved");
  });

  for (const [lead, helper] of [["claude", "codex"], ["codex", "claude"]] as const) {
    test(`${lead} coordinates: it starts an agent on ${helper}, and takes over what that wrote`, async (t) => {
      const script = (prompt: string): Action => {
        if (prompt.includes("Say hello")) return { use: "start_agent", with: { task: "Write the file", tool: helper } };
        if (prompt.includes("Write the file")) return { run: "echo hello > hello.txt" };
        return { run: prompt.match(/git diff --binary .*/)![0] };
      };
      const { room, log, repo } = await openReal(t, { claude: script, codex: script });
      const coordinator = room.direct("Say hello", { provider: lead, repo });
      const allDone = () => room.agents.length === 2 && room.agents.every((agent) => agent.state === "completed") && log.some((entry) => entry.type === "told");
      await until(() => {
        // On Windows, agents ask before every command.
        room.pending.forEach(({ number }) => room.answer(number, yes, true));
        return allDone();
      });
      assert.match(readFileSync(join(coordinator.workspace!.path, "hello.txt"), "utf8"), /hello/, JSON.stringify(log, null, 1));
      assert.equal(room.agents[1]!.provider, helper);
    });
  }
});

describe("coordinator", { concurrency: 4, timeout: 120_000 }, () => {
  const open = (t: TestContext, options: Partial<RoomOptions> = {}) => {
    t.after(() => room.stopAll());
    const { repo, worktrees } = setup(t, { "page.txt": "old\n" });
    const { provider, runs } = puppet();
    const log: Entry[] = [];
    const room = new ControlRoom({ providers: [provider, { ...provider, id: "other", check: async () => ({ state: "signed out" }) }], record: (entry) => log.push(entry), attended: true, worktrees, ...options });
    const say = (text: string) => room.direct(text, { provider: "puppet", repo });
    const run = async (number: number) => {
      await until(() => runs.length >= number, `run ${number}`);
      const { options, finish, ask } = runs[number - 1]!;
      const use = async (name: string, input: object) => options.tools!.find((tool) => tool.name === name)!.run(input);
      return { options, finish, ask, use };
    };
    return { room, log, runs, say, run, repo };
  };

  test("its agents start from its copy, and it takes over what they did", async (t) => {
    const { room, say, run, repo } = open(t);
    const coordinator = say("Renew the page");
    const first = await run(1);
    putFiles(first.options.cwd, { "plan.txt": "the plan\n" });
    assert.equal(await first.use("start_agent", { task: "Write the page" }), "Heron is working on it.");
    const agent = await run(2);
    assert.equal(agent.options.tools, undefined, "an agent has no team of its own");
    assert.equal(readFileSync(join(agent.options.cwd, "plan.txt"), "utf8").trim(), "the plan");
    first.finish();
    await until(() => coordinator.state === "completed");

    putFiles(agent.options.cwd, { "page.txt": "neü\n", "more.txt": "more\n" });
    agent.options.onEvent({ type: "text", text: "I renewed it." });
    agent.finish();
    const second = await run(3);
    assert.equal(second.options.resume, "session-1");
    assert.match(second.options.prompt, /^Heron is finished\.\n\nWhat it said last:\nI renewed it\.\n\nWhat it changed:\n[^]*page\.txt[^]*None of your agents is busy now\.$/);
    assert.ok(!second.options.prompt.includes("plan.txt"), "the plan was there before");
    const takeOver = second.options.prompt.match(/git diff --binary .*/)![0];
    execSync(takeOver, { cwd: second.options.cwd, shell });
    assert.equal(readFileSync(join(second.options.cwd, "page.txt"), "utf8").trim(), "neü", "every letter stays as it was");

    // Windows asks before every command, and this one was written by the core itself.
    assert.deepEqual(await second.ask(takeOver), { allow: true, as: "our own" });
    void second.ask(takeOver, undefined, repo);
    void second.ask(`${takeOver} --unsafe-paths`);
    assert.equal(room.pending.length, 2, "it holds in its own copy, word for word");

    // It can send the agent back to work, and hears what is new since then.
    assert.equal(await second.use("message_agent", { name: "heron", message: "Add a title" }), "Heron is working on it.");
    const again = await run(4);
    assert.deepEqual([again.options.prompt, again.options.cwd], ["Add a title", agent.options.cwd]);
    putFiles(again.options.cwd, { "title.txt": "title\n" });
    again.finish();
    second.finish();
    const third = await run(5);
    const newest = execSync(third.options.prompt.match(/since its last report: (git diff .*)/)![1]!, { cwd: third.options.cwd }).toString();
    assert.match(newest, /title\.txt/);
    assert.doesNotMatch(newest, /page\.txt/);
    assert.equal(room.agents.length, 2);
  });

  test("the person can always reach it, and it can't reach the person's own agents", async (t) => {
    const { room, say, run, repo } = open(t, { maxAgents: 1 });
    room.launch("My own task", { provider: "puppet", repo });
    await run(1);
    say("Renew the page");
    const { use, finish, options } = await run(2);
    assert.equal(options.prompt, "Renew the page");
    assert.equal(await use("start_agent", { task: "one" }), "Swift starts when another agent is finished.");
    await assert.rejects(use("message_agent", { name: "Heron", message: "Stop that" }), /no agent called Heron/);
    await assert.rejects(use("stop_agent", { name: "Teletraan" }), /no agent called Teletraan/);
    await assert.rejects(use("start_agent", { task: "two", tool: "other" }), /other can't be used now: signed out/);
    assert.equal(await use("stop_agent", { name: "Swift" }), "Swift was stopped.");
    finish();
    say("And the title");
    assert.equal((await run(3)).options.prompt, "And the title", "what it stopped itself is no news");
  });

  test("a stop from the person holds until they write again", async (t) => {
    const { room, say, run, runs } = open(t);
    const coordinator = say("Renew the page");
    const { use, finish } = await run(1);
    await use("start_agent", { task: "one" });
    await use("start_agent", { task: "two" });
    await run(3);
    finish();
    await until(() => coordinator.state === "completed");
    await room.stop(room.agents[1]!);
    const woken = await run(4);
    assert.match(woken.options.prompt, /The person stopped Heron[^]*Still busy: Swift/);
    await room.stop(coordinator);
    assert.deepEqual(room.agents.map((agent) => agent.state), ["stopped", "stopped", "stopped"]);
    await sleep(300);
    assert.equal(runs.length, 4);
    say("Go on");
    assert.match((await run(5)).options.prompt, /The person stopped Swift[^]*Go on$/);
  });

  test("it can't keep its agents busy for ever without the person", async (t) => {
    const { say, run } = open(t, { maxSteps: 2 });
    say("Renew the page");
    const { use, finish } = await run(1);
    await use("start_agent", { task: "one" });
    await use("message_agent", { name: "Heron", message: "more" });
    await assert.rejects(use("start_agent", { task: "two" }), /Tell the person what is done/);
    say("Go on");
    await use("start_agent", { task: "two" });
    finish();
  });
});
