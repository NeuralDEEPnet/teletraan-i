import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { z } from "zod";
import { ControlRoom, type Entry, type RoomOptions } from "../src/core.ts";
import { scores, type Fault } from "../src/race.ts";
import type { UsedUp } from "../src/types.ts";
import { puppet, putFiles, setup, shell, until } from "./setup.ts";

describe("race", { concurrency: 4, timeout: 120_000 }, () => {
  const open = (t: TestContext, options: Partial<RoomOptions> = {}, tools = ["one", "two"]) => {
    t.after(() => room.stopAll());
    const { repo, worktrees } = setup(t, { "page.txt": "old\n" });
    const puppets = tools.map((id) => ({ id, ...puppet() }));
    const log: Entry[] = [];
    const room = new ControlRoom({
      providers: puppets.map(({ id, provider }) => ({ ...provider, id, ...(id === "helper" && { helperOnly: true }), ...(id === "free" && { isLast: true }) })), record: (entry) => log.push(entry), attended: true, worktrees, ...options,
    });
    /** The first run that nobody asked for yet and that began with something like this. */
    const taken = new Set<unknown>();
    const next = async (prompt: RegExp, tool?: string) => {
      const find = () => puppets.flatMap(({ id, runs }) => (tool && id !== tool ? [] : runs.map((run) => ({ tool: id, ...run })))).find(({ options }) => !taken.has(options) && prompt.test(options.prompt));
      await until(find, `an agent that hears ${prompt}`);
      const { options, ...run } = find()!;
      taken.add(options);
      const use = async (name: string, input: object) => String(await options.tools!.find((tool) => tool.name === name)!.run(input));
      const says = (text: string) => options.onEvent({ type: "text", text });
      const nameOf = () => room.agents.find(({ workspace }) => workspace?.path === options.cwd)!;
      return { ...run, options, prompt: options.prompt, cwd: options.cwd, tools: options.tools?.map(({ name }) => name), use, says, agent: nameOf() };
    };
    const say = (text: string) => room.direct(text, { provider: tools[0]!, repo });
    const news = () => log.flatMap((entry) => (entry.type === "race" ? [entry.text] : []));
    const results = () => log.flatMap((entry) => (entry.type === "race" ? (entry.result ?? []) : []));
    return { room, next, say, news, results, repo };
  };
  const fault: Fault = { what: "An empty page breaks it", proof: "printf '' > page.txt; cat page.txt\nIt showed nothing, and should say so." };

  test("two agents do the same task, each result is tested on the other tool and mended, and the coordinator chooses", async (t) => {
    const { room, next, say, news, results, repo } = open(t);
    const coordinator = say("Renew the page");
    const lead = await next(/^Renew the page$/);
    putFiles(lead.cwd, { "plan.txt": "the plan\n" });
    assert.match(await lead.use("start_race", { task: "Renew the page now", check: "cat page.txt" }), /do it now, each apart from the other/);
    await assert.rejects(lead.use("start_race", { task: "Another one" }), /A race is running already/);
    await assert.rejects(lead.use("name_winner", { name: "Heron", why: "It is quick" }), /The race is still running/);
    const [one, two] = [await next(/^Renew the page now/, "one"), await next(/^Renew the page now/, "two")];
    await assert.rejects(lead.use("message_agent", { name: one.agent.name, message: "Hurry" }), /is in the race/);
    lead.finish();
    await until(() => coordinator.state === "completed");
    assert.equal(room.standing(coordinator), "leading");
    for (const { prompt, cwd, tools } of [one, two]) {
      assert.match(prompt, /How it is checked: cat page\.txt[^]*Another agent does the same task right now/);
      assert.equal(readFileSync(join(cwd, "plan.txt"), "utf8").trim(), "the plan");
      assert.equal(tools, undefined);
    }

    putFiles(one.cwd, { "page.txt": "new from one\n" });
    one.says("I did it in one line.");
    one.finish();
    await until(() => one.agent.state === "completed");
    assert.equal(room.agents.length, 3, "a test waits until everybody is done");
    putFiles(two.cwd, { "page.txt": "new from two\n", "page.test.txt": "Grün\n" });
    two.finish();

    const [ofOne, ofTwo] = [await next(new RegExp(`^Test what ${one.agent.name} did`)), await next(new RegExp(`^Test what ${two.agent.name} did`))];
    assert.deepEqual([ofOne.tool, ofTwo.tool], ["two", "one"], "nobody tests what a model of its own kind made");
    assert.equal(readFileSync(join(ofOne.cwd, "page.txt"), "utf8").trim(), "new from one");
    const seen = [...ofOne.prompt.matchAll(/To see .*?: (git diff .*)/g)].map(([, command]) => execSync(command!, { cwd: ofOne.cwd }).toString());
    assert.match(seen[0]!, /new from one/);
    assert.match(seen[1]!, /page\.test\.txt/, "it can use the tests that the other one wrote");
    assert.deepEqual(ofOne.tools, ["report_faults"]);
    await ofOne.use("report_faults", { tried: "I showed the page.", faults: [fault] });
    ofOne.finish();
    await ofTwo.use("report_faults", { tried: "I showed the page too.", faults: [] });
    ofTwo.finish();

    const mending = await next(/saw this go wrong/);
    assert.equal(mending.agent, one.agent);
    assert.ok(mending.prompt.includes(`1. ${fault.what}\n   Seen like this: printf`));
    putFiles(mending.cwd, { "page.txt": "new from one, mended\n" });
    mending.says("It says so now.");
    mending.finish();

    const judge = await next(/^The race is run/);
    assert.equal(judge.agent, coordinator);
    assert.match(judge.prompt, new RegExp(`# ${one.agent.name}\n\nWhat it said last:\nIt says so now\\.[^]*${ofOne.agent.name} tested it, and saw this go wrong before ${one.agent.name} looked into it:\n1\\. An empty page breaks it`));
    assert.match(judge.prompt, new RegExp(`${ofTwo.agent.name} tested it, and saw nothing go wrong\\.\n\nWhat ${ofTwo.agent.name} says about the test:\nI showed the page too\\.`));
    assert.doesNotMatch(judge.prompt, /\b(on|with) (one|two)\b|puppet/i, "it doesn't say what each of them ran on");
    const [read, takeOver] = ["read that", "take it into your copy"].map((what) => [...judge.prompt.matchAll(new RegExp(`^To ${what}: (.*)$`, "gm"))].map(([, command]) => command!)) as [string[], string[]];
    assert.equal(takeOver.length, 2);
    assert.deepEqual(await judge.ask(takeOver[0]!), { allow: true, as: "our own" });
    execSync(takeOver[read.findIndex((command) => execSync(command, { cwd: judge.cwd }).includes("from two"))]!, { cwd: judge.cwd, shell });
    assert.equal(readFileSync(join(judge.cwd, "page.test.txt"), "utf8").trim(), "Grün", "every letter stays as it was");
    assert.equal(execSync("git status --short", { cwd: judge.cwd }).toString().trim().split("\n").length, 3, "nothing else is left behind");
    await assert.rejects(judge.use("name_winner", { name: "Nobody", why: "?" }), /There is no Nobody in this race/);
    assert.equal(results().length, 0);
    await judge.use("name_winner", { name: two.agent.name.toLowerCase(), why: "It also has\na test." });
    judge.finish();
    const race = room.race!;
    assert.deepEqual([race.phase, race.winner, race.why], ["over", two.agent, "It also has a test."]);
    assert.equal(news().at(-1), `${two.agent.name} wins the race. It also has a test.`);
    for (const text of [`${ofOne.agent.name} found 1 fault in what ${one.agent.name} did. ${one.agent.name} looks into that now.`, `${ofTwo.agent.name} found no fault in what ${two.agent.name} did.`]) assert.ok(news().includes(text), text);
    assert.equal(race.lanes.find(({ racer }) => racer === one.agent)!.faults!.length, 1);

    // The person wants the other one. From now on, those who raced are like any other agent.
    say("Take the other one");
    const again = await next(/^Take the other one$/);
    await again.use("name_winner", { name: one.agent.name, why: "You like it better." });
    assert.equal(room.race!.winner, one.agent);
    assert.deepEqual(results().map(({ winner }) => winner), ["two", "one"]);
    assert.deepEqual(scores(results()), [{ tool: "one", won: 1, ran: 1 }, { tool: "two", won: 0, ran: 1 }], "only the last word counts");
    assert.ok(results().every((result) => result.repo === repo));
    assert.match(await again.use("message_agent", { name: one.agent.name, message: "Add a title" }), /is working on it/);
    (await next(/^Add a title$/)).finish();
    again.finish();
    await next(new RegExp(`^${one.agent.name} is finished`));
  });

  test("it goes on without those who can't, and a test counts only if somebody finished it", async (t) => {
    const { room, next, say, news } = open(t);
    say("Renew the page");
    const lead = await next(/^Renew/);
    await lead.use("start_race", { task: "Renew the page now" });
    lead.finish();
    const [one, two] = [await next(/^Renew the page now/, "one"), await next(/^Renew the page now/, "two")];
    const usedUp: UsedUp = {};
    two.finish("failed", "Nothing is left of your plan.", usedUp);
    putFiles(one.cwd, { "page.txt": "new\n" });
    one.finish();
    // The other tool is the first choice, also if its racer had bad luck. When it can't, the same one has to do.
    const first = await next(/^Test what/);
    assert.equal(first.tool, "two");
    assert.doesNotMatch(first.prompt, /did the same task in another way/, "there is nothing to see of someone without a result");
    first.finish("failed", "Nothing is left of your plan.", usedUp);
    const second = await next(/^Test what/);
    assert.equal(second.tool, "one");
    second.says("I found nothing, and forgot to call the tool.");
    second.finish();
    const { prompt, finish } = await next(/^The race is run/);
    assert.match(prompt, new RegExp(`# ${two.agent.name}\n\nIt is out: Nothing is left of your plan\\.`));
    assert.match(prompt, new RegExp(`What ${second.agent.name} says about the test:\nI found nothing, and forgot`));
    assert.ok(news().includes(`${two.agent.name} is out of the race. Nothing is left of your plan.`));
    finish();
    await until(() => room.race!.phase === "over", "the race to be over, although nobody named a winner");
    assert.equal(room.race!.winner, undefined);
  });

  test("when nobody has a result, or when it is stopped, the coordinator hears that too", async (t) => {
    const { room, next, say, results } = open(t);
    const coordinator = say("Renew the page");
    const lead = await next(/^Renew/);
    await lead.use("start_race", { task: "Renew the page now" });
    lead.finish();
    const [one, two] = [await next(/^Renew the page now/, "one"), await next(/^Renew the page now/, "two")];
    one.finish();
    await room.stop(two.agent);
    const nothing = await next(/^The race is run/);
    assert.match(nothing.prompt, /It is out: It changed nothing\.[^]*Nobody has a result that counts\./);
    assert.match(nothing.prompt, /It is out: The person stopped it\./);
    assert.equal(room.race!.phase, "over");
    await assert.rejects(nothing.use("name_winner", { name: one.agent.name, why: "It was first." }), new RegExp(`${one.agent.name} is out of the race`));

    await nothing.use("start_race", { task: "Renew it once more" });
    nothing.finish();
    const [three] = [await next(/^Renew it once more/, "one"), await next(/^Renew it once more/, "two")];
    await until(() => coordinator.state === "completed");
    // One stop ends all of it, and nothing starts by itself after that.
    putFiles(three.cwd, { "page.txt": "new\n" });
    await room.stop(coordinator);
    assert.equal(room.busyTeam.length, 0);
    assert.notEqual(room.race!.phase, "running");
    assert.equal(results().length, 0);

    say("Try it again");
    const again = await next(/Try it again$/);
    await again.use("start_race", { task: "Renew it at last" });
    const [five, six] = [await next(/^Renew it at last/, "one"), await next(/^Renew it at last/, "two")];
    for (const { agent } of [five, six]) await again.use("stop_agent", { name: agent.name });
    assert.equal(room.race!.phase, "over");
    again.finish();
    await until(() => coordinator.state === "completed");
    assert.equal(room.standing(coordinator), "finished", "what it called off itself is no news to it");
  });

  test("a tool that only helps doesn't race, and free AIs only do if the coordinator names them", async (t) => {
    const { room, next, say } = open(t, {}, ["one", "helper", "free", "two"]);
    say("Renew the page");
    const lead = await next(/^Renew the page$/);
    const racers = (name: string) => lead.options.tools!.find((tool) => tool.name === name)!.input;
    assert.deepEqual([z.object(racers("start_race")).safeParse({ task: "x", tools: ["one", "helper"] }).success, z.object(racers("start_race")).safeParse({ task: "x", tools: ["one", "free"] }).success, z.object(racers("start_agent")).safeParse({ task: "x", tool: "helper" }).success], [false, true, true]);
    await lead.use("start_race", { task: "Renew the page now" });
    assert.deepEqual(room.race!.lanes.map(({ racer }) => racer.provider).sort(), ["one", "two"]);
  });

  test("with one tool, that one races against itself, and a race counts against the limit", async (t) => {
    const { room, next, say } = open(t, { maxSteps: 7 }, ["one"]);
    say("Renew the page");
    const lead = await next(/^Renew/);
    await lead.use("start_race", { task: "Renew the page now" });
    const racers = [await next(/^Renew the page now/), await next(/^Renew the page now/)];
    assert.notEqual(racers[0]!.agent, racers[1]!.agent);
    for (const { agent } of racers) await lead.use("stop_agent", { name: agent.name });
    await assert.rejects(lead.use("start_race", { task: "Once more" }), /You gave your agents 7 tasks/);
    assert.equal(room.agents.length, 3);
  });
});
