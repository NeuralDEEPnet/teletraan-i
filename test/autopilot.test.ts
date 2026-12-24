import assert from "node:assert/strict";
import { describe, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Autopilot, type AutopilotOptions } from "../src/autopilot.ts";
import { ControlRoom, type Entry } from "../src/core.ts";
import { git, puppet, putFiles, setup, until } from "./setup.ts";

describe("autopilot", { concurrency: 4, timeout: 120_000 }, () => {
  const open = (t: TestContext, options: AutopilotOptions = {}) => {
    t.after(() => {
      autopilot.stop();
      return room.stopAll();
    });
    const { repo, worktrees } = setup(t, { "page.txt": "old\n" });
    const { provider, runs } = puppet();
    const log: Entry[] = [];
    const record = (entry: Entry) => {
      log.push(entry);
      autopilot.hear(entry);
    };
    // It must never go on with a tool that can only help.
    const others = [{ ...provider, id: "helper", name: "Helper", helperOnly: true as const }, { ...provider, id: "second", name: "Second" }, { ...provider, id: "free", name: "Free", isLast: true as const }];
    const room = new ControlRoom({ providers: [provider, ...others], record, attended: true, worktrees });
    const autopilot = new Autopilot(room, { pause: 0, ...options });
    const say = (text: string) => room.direct(text, { provider: "puppet", repo });
    const run = async (number: number) => {
      await until(() => runs.length >= number, `run ${number}`);
      const { options, finish, ask } = runs[number - 1]!;
      const suggest = (...ideas: string[]) => options.tools!.find(({ name }) => name === "suggest_next")!.run({ ideas });
      return { options, finish, ask, suggest };
    };
    const notices = () => log.flatMap((entry) => (entry.type === "notice" ? entry.text : []));
    return { room, autopilot, say, run, runs, log, notices };
  };

  test("it goes on with the first idea until its steps are used up, and commits each step", async (t) => {
    const { room, autopilot, say, run, runs, notices, log } = open(t);
    autopilot.start(1);
    const lead = say("Renew the page");
    const first = await run(1);
    putFiles(first.options.cwd, { "page.txt": "new\n" });
    await first.suggest("Add a title", "Add a footer");
    first.finish();
    const second = await run(2);
    assert.match(second.options.prompt, /^Add a title\n\nThe person turned on autopilot/);
    assert.deepEqual(log.filter(({ type }) => type === "told").map((entry) => "by" in entry && entry.by), ["Autopilot"]);
    assert.equal(git(second.options.cwd, "log", "-1", "--format=%s"), "Renew the page");
    assert.equal(lead.task, "Add a title");
    await second.suggest("Add a footer");
    second.finish();
    await until(() => !autopilot.isOn);
    assert.deepEqual(notices(), ["Autopilot is off. It took all of its steps."]);
    await sleep(100);
    assert.equal(runs.length, 2);
    assert.deepEqual(room.coordinator!.ideas, ["Add a footer"], "the rest is for the person");
    assert.equal(lead.state, "completed");
  });

  test("it waits for the coordinator's agents, and ends when there is nothing left to do", async (t) => {
    const { autopilot, say, run, runs, notices } = open(t);
    autopilot.start(5);
    say("Renew the page");
    const lead = await run(1);
    await lead.options.tools![0]!.run({ task: "Write the page" });
    const agent = await run(2);
    await lead.suggest("Too early");
    lead.finish();
    await sleep(100);
    assert.equal(runs.length, 2);
    agent.finish();
    (await run(3)).finish();
    await until(() => !autopilot.isOn);
    assert.deepEqual(notices(), ["Autopilot is off. Teletraan has no next step of its own."]);
  });

  test("a build that failed comes before its own ideas, and it waits for one that runs", async (t) => {
    let [isBroken, isRunning] = [false, true];
    const { room, autopilot, say, run, runs, notices } = open(t, {
      urgent: () => (isBroken ? { title: "Fix what failed: test", order: async () => ((isBroken = false), "The build failed. Its log is there.") } : undefined),
      isAwaiting: () => isRunning,
    });
    autopilot.start(5);
    const lead = say("Renew the page");
    (await run(1)).finish();
    await until(() => lead.state === "completed");
    await sleep(100);
    assert.deepEqual([autopilot.isOn, runs.length], [true, 1], "the build still runs");

    [isBroken, isRunning] = [true, false];
    autopilot.look();
    const second = await run(2);
    assert.match(second.options.prompt, /^The build failed\. Its log is there\.\n\nThe person turned on autopilot/);
    assert.equal(lead.task, "Fix what failed: test");
    await second.suggest("Add a title");
    isBroken = true;
    second.finish();
    const third = await run(3);
    assert.match(third.options.prompt, /^The build failed\./);
    third.finish();
    await until(() => !autopilot.isOn);
    assert.deepEqual(notices(), ["Autopilot is off. Teletraan has no next step of its own."]);
    assert.equal(room.pending.length, 0);
  });

  test("a request that nobody answers is refused after a while, and the work goes on", async (t) => {
    const { room, autopilot, say, run } = open(t, { patience: 0.002 });
    say("Renew the page");
    const { ask } = await run(1);
    const before = ask("npm install");
    await sleep(200);
    assert.equal(room.pending.length, 1, "without autopilot, it waits");
    room.answer(1, { allow: true });
    assert.deepEqual(await before, { allow: true });
    autopilot.start(1);
    assert.match(JSON.stringify(await ask("npm install")), /"allow":false,"reason":"The person is away/);
    const late = ask("npm install");
    autopilot.stop();
    await sleep(200);
    assert.equal(room.pending.length, 1, "it waits for the person again");
    room.answer(3, { allow: false });
    await late;
  });

  test("the person can take over at any time", async (t) => {
    const { room, autopilot, say, run, runs } = open(t, { pause: 0.5 });
    autopilot.start(5);
    say("Renew the page");
    const first = await run(1);
    await first.suggest("Add a title");
    first.finish();
    await until(() => autopilot.plan);
    assert.equal(autopilot.plan!.title, "Add a title");
    say("Add a footer");
    assert.equal(autopilot.plan, undefined);
    assert.equal((await run(2)).options.prompt, "Add a footer");
    await sleep(700);
    assert.equal(runs.length, 2);
    await room.stopAll();
    await until(() => !autopilot.isOn);
  });

  test("it goes on with another tool when a plan is used up, and waits when both are", async (t) => {
    const { autopilot, say, run, notices } = open(t);
    autopilot.start(5);
    const lead = say("Renew the page");
    const [soon, later] = [1, 2].map((hours) => new Date(Date.now() + hours * 3_600_000).toISOString()) as [string, string];
    const first = await run(1);
    first.options.onEvent({ type: "text", text: "The page is half done." });
    first.finish("failed", "You've hit your limit", { until: soon });
    const second = await run(2);
    assert.equal(lead.provider, "second");
    assert.match(second.options.prompt, /Teletraan: The page is half done\.\n\nAutopilot: Go on\./);
    second.finish("failed", "You've hit your limit", { until: later });
    await until(() => autopilot.plan);
    assert.deepEqual(autopilot.plan, { title: "Go on with Puppet", at: Date.parse(soon) + 60_000 });
    assert.equal(notices()[0], "Autopilot goes on with Second.");
    assert.match(notices()[1]!, /^Autopilot goes on with Puppet at .*\d.*, when there is something left in that plan\.$/);
  });

  test("when nobody knows when there is more, weaker tools take over last", async (t) => {
    const { autopilot, say, run, notices } = open(t);
    autopilot.start(5);
    const lead = say("Renew the page");
    for (const [index, tool] of ["puppet", "second", "free"].entries()) {
      const { finish } = await run(index + 1);
      assert.equal(lead.provider, tool);
      finish("failed", "You've hit your limit", {});
    }
    await until(() => !autopilot.isOn);
    assert.deepEqual(notices(), ["Autopilot goes on with Second.", "Autopilot goes on with Free.", "Autopilot is off. Teletraan is stuck."]);
  });

  test("it waits for a tool that is back at a known time, and doesn't give the work to a weaker one", async (t) => {
    const { autopilot, say, run, runs } = open(t);
    autopilot.start(5);
    say("Renew the page");
    const back = new Date(Date.now() + 3_600_000).toISOString();
    (await run(1)).finish("failed", "You've hit your limit", { until: back });
    (await run(2)).finish("failed", "You've hit your limit", {});
    await until(() => autopilot.plan);
    assert.deepEqual([autopilot.plan, runs.length], [{ title: "Go on with Puppet", at: Date.parse(back) + 60_000 }, 2]);
  });

  test("when something else goes wrong, it tries again, then tries another tool, and then leaves it to the person", async (t) => {
    const { autopilot, say, run, runs, notices } = open(t);
    autopilot.start(5);
    const lead = say("Renew the page");
    for (const [index, tool] of ["puppet", "puppet", "second"].entries()) {
      const { finish } = await run(index + 1);
      assert.equal(lead.provider, tool);
      finish("failed", "No connection");
    }
    await until(() => !autopilot.isOn);
    assert.deepEqual(notices(), ["Autopilot goes on with Second.", "Autopilot is off. Teletraan is stuck."]);
    assert.equal(runs.length, 3);
  });
});
