import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { ControlRoom, type Entry, type RoomOptions } from "../src/core.ts";
import type { Fault, Race } from "../src/race.ts";
import type { UsedUp } from "../src/types.ts";
import { puppet, putFiles, setup, until } from "./setup.ts";

/** How a system's own shell runs a line. On Windows, agents use PowerShell. */
const shell = process.platform === "win32" ? "powershell.exe" : undefined;

describe("race", { concurrency: 4, timeout: 120_000 }, () => {
  const open = (t: TestContext, options: Partial<RoomOptions> = {}, tools = ["one", "two"]) => {
    t.after(() => room.stopAll());
    const { repo, worktrees } = setup(t, { "page.txt": "old\n" });
    const puppets = tools.map((id) => ({ id, ...puppet() }));
    const log: Entry[] = [];
    const over: Race[] = [];
    const room = new ControlRoom({
      providers: puppets.map(({ id, provider }) => ({ ...provider, id })), record: (entry) => log.push(entry), attended: true, worktrees, onRace: (race) => over.push(race), ...options,
    });
    /** The first run that nobody asked for yet and that began with something like this. */
    const taken = new Set<unknown>();
    const next = async (prompt: RegExp, tool?: string) => {
      const find = () => puppets.flatMap(({ id, runs }) => (tool && id !== tool ? [] : runs.map((run) => ({ tool: id, ...run })))).find(({ options }) => !taken.has(options) && prompt.test(options.prompt));
      await until(find, `an agent that hears ${prompt}`);
      const { options, ...run } = find()!;
      taken.add(options);
      const use = async (name: string, input: object) => options.tools!.find((tool) => tool.name === name)!.run(input);
      const says = (text: string) => options.onEvent({ type: "text", text });
      const nameOf = () => room.agents.find(({ workspace }) => workspace?.path === options.cwd)!;
      return { ...run, prompt: options.prompt, cwd: options.cwd, tools: options.tools?.map(({ name }) => name), use, says, agent: nameOf() };
    };
    const say = (text: string) => room.direct(text, { provider: tools[0]!, repo });
    const news = () => log.flatMap((entry) => (entry.type === "race" ? [entry.text] : []));
    return { room, log, over, next, say, news, repo };
  };
  const fault: Fault = { what: "An empty page breaks it", proof: "printf '' > page.txt; cat page.txt\nIt showed nothing, and should say so." };

  test("two agents do the same task, each result is tested on the other tool and mended, and the coordinator chooses", async (t) => {
    const { room, over, next, say, news } = open(t);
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
    const takeOver = [...judge.prompt.matchAll(/^To take it into your copy: (.*)$/gm)].map(([, command]) => command!);
    assert.equal(takeOver.length, 2);
    assert.deepEqual(await judge.ask(takeOver[0]!), { allow: true, as: "our own" });
    const isTwo = (command: string) => execSync(command.split(/ --output=\S+| \||;/)[0]!, { cwd: judge.cwd }).includes("from two");
    execSync(takeOver.find(isTwo)!, { cwd: judge.cwd, shell });
    assert.equal(readFileSync(join(judge.cwd, "page.test.txt"), "utf8"), "Grün\n", "every letter and line end stays as it was");
    await assert.rejects(judge.use("name_winner", { name: "Nobody", why: "?" }), /There is no Nobody in this race/);
    assert.equal(over.length, 0);
    await judge.use("name_winner", { name: two.agent.name.toLowerCase(), why: "It also has\na test." });
    judge.finish();
    const race = room.race!;
    assert.deepEqual([race.phase, race.winner, race.why, over.length], ["over", two.agent, "It also has a test.", 1]);
    assert.deepEqual(news().slice(-2), [`${ofTwo.agent.name} found no fault in what ${two.agent.name} did.`, `${two.agent.name} wins the race. It also has a test.`].toSorted((a, b) => news().indexOf(a) - news().indexOf(b)));
    assert.equal(race.lanes.find(({ racer }) => racer === one.agent)!.faults!.length, 1);

    // The person wants the other one. From now on, those who raced are like any other agent.
    say("Take the other one");
    const again = await next(/^Take the other one$/);
    await again.use("name_winner", { name: one.agent.name, why: "You like it better." });
    assert.equal(room.race!.winner, one.agent);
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
    const { room, next, say, over } = open(t);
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

    await nothing.use("start_race", { task: "Renew it once more" });
    nothing.finish();
    const [three] = [await next(/^Renew it once more/, "one"), await next(/^Renew it once more/, "two")];
    await until(() => coordinator.state === "completed");
    // One stop ends all of it, and nothing starts by itself after that.
    putFiles(three.cwd, { "page.txt": "new\n" });
    await room.stop(coordinator);
    assert.equal(room.busyTeam.length, 0);
    assert.notEqual(room.race!.phase, "running");
    assert.equal(over.length, 2);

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
