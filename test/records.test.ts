import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { Autopilot } from "../src/autopilot.ts";
import { BuildWatch } from "../src/builds.ts";
import { createConsole, describeSteps, readLine } from "../src/console.ts";
import { ControlRoom } from "../src/core.ts";
import { openMemory } from "../src/memory.ts";
import { isOpen, readRecords, saveRecord } from "../src/records.ts";
import { commonDirsOf } from "../src/workspace.ts";
import { git, puppet, putFiles, setup, until } from "./setup.ts";

describe("work from an earlier run", { concurrency: 4, timeout: 120_000 }, () => {
  const place = (t: TestContext) => {
    const rooms: ControlRoom[] = [];
    t.after(() => Promise.all(rooms.map((room) => room.stopAll())));
    const { repo, worktrees, home } = setup(t, { "page.txt": "old\n" });
    /** Opens Teletraan I in the same repo, as if in a new terminal. */
    const open = (id: string) => {
      const { provider, runs } = puppet();
      const room = new ControlRoom({ providers: [provider], record() {}, attended: true, worktrees, save: (saved) => saveRecord(id, saved) });
      rooms.push(room);
      const earlier = async () => readRecords(worktrees, await commonDirsOf(repo)).filter((room) => room.id !== id);
      const desk = createConsole(room, { repo, logFile: join(home, "log.jsonl"), autopilot: new Autopilot(room), builds: new BuildWatch(repo), memory: openMemory(join(home, "memory"), repo), earlier });
      const type = (line: string) => {
        const typed = readLine(line);
        return "message" in typed ? desk.say(typed.message) : desk.run(typed.command);
      };
      const run = async (number: number) => {
        await until(() => runs.length >= number, `run ${number}`);
        return runs[number - 1]!;
      };
      return { room, runs, run, type, desk };
    };
    return { open, repo, worktrees };
  };

  test("it goes on in the same session and copy, and the coordinator knows what was cut off", async (t) => {
    const { open } = place(t);
    const first = open("one");
    await first.type("Renew the page");
    const lead = await first.run(1);
    await lead.options.tools![0]!.run({ task: "Write the page" });
    const agent = await first.run(2);
    lead.finish();
    await until(() => first.room.coordinator!.state === "completed");
    putFiles(lead.options.cwd, { "plan.txt": "the plan\n" });
    // The computer goes off here, so nothing is stopped or told.

    const second = open("two");
    assert.match(describeSteps(await second.desk.next()), /1 {2}Carry on with: Renew the page +\/resume/);
    assert.match(await second.type("/resume"), /Teletraan +stopped[^]*Heron +stopped/);
    assert.match(describeSteps(await second.desk.next()), /1 {2}Go on where it stopped/);
    assert.equal(second.runs.length, 0, "nothing starts by itself");
    await second.type("Go on");
    const again = await second.run(1);
    assert.deepEqual([again.options.resume, again.options.cwd], ["session-1", lead.options.cwd]);
    assert.match(again.options.prompt, /closed while these agents were working: Heron\.[^]*Go on$/);
    await again.options.tools![1]!.run({ name: "Heron", message: "Carry on" });
    const agentAgain = await second.run(2);
    assert.deepEqual([agentAgain.options.resume, agentAgain.options.cwd], ["session-2", agent.options.cwd]);
    await again.options.tools![0]!.run({ task: "Something else" });
    assert.equal(second.room.agents.at(-1)!.name, "Swift", "a new agent gets a name that is free");
    await second.room.stopAll();
    assert.deepEqual(await open("three").type("/resume"), await second.type("/status"));
  });

  test("closing names the goal next time, as long as something was left to do", async (t) => {
    const { open } = place(t);
    const first = open("one");
    await first.type("Renew the page");
    const lead = await first.run(1);
    await lead.options.tools![0]!.run({ task: "Write the page" });
    await first.run(2);
    lead.finish();
    await until(() => first.room.coordinator!.state === "completed");
    await first.room.close();
    assert.equal(await open("two").desk.lastTime(), "Renew the page");

    const third = open("three");
    await third.type("/resume");
    await third.type("Never mind");
    (await third.run(1)).finish();
    await until(() => third.room.coordinator!.state === "completed");
    assert.equal(await open("four").desk.lastTime(), "Renew the page", "its agent is still not finished");
  });

  test("a new goal starts from the person's last commit once the earlier work is merged", async (t) => {
    const { open, repo } = place(t);
    const { type, run, room } = open("one");
    await type("Renew the page");
    const first = await run(1);
    putFiles(first.options.cwd, { "page.txt": "new\n" });
    first.finish();
    await until(() => room.coordinator!.state === "completed");
    putFiles(repo, { "own.txt": "mine\n" });
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "my own work");

    await type("Now the title");
    const second = await run(2);
    assert.ok(!existsSync(join(second.options.cwd, "own.txt")), "not while its own work is not merged");
    second.finish();
    await until(() => room.coordinator!.state === "completed");
    assert.match(await type("/merge"), /^Merged /);

    await type("Now the footer");
    const third = await run(3);
    assert.ok(existsSync(join(third.options.cwd, "own.txt")));
    assert.match(third.options.prompt, /^Now the footer\n\nYour copy now holds the person's last commit/);
    third.finish();
    await until(() => room.coordinator!.state === "completed");
    assert.match(await type("/changes"), /has not changed anything/);
  });

  test("clean deletes the copies whose changes are kept, and names the others", async (t) => {
    const { open, repo, worktrees } = place(t);
    const first = open("one");
    for (const task of ["kept", "merged", "forgotten", "nothing"]) await first.type(`/launch ${task}`);
    for (let number = 1; number <= 4; number++) {
      const { options, finish } = await first.run(number);
      if (options.prompt !== "nothing") putFiles(options.cwd, { [`${options.prompt}.txt`]: "work\n" });
      finish();
    }
    await until(() => first.room.agents.every((agent) => agent.state === "completed"));
    const agents = Object.fromEntries(first.room.agents.map((agent) => [agent.task, agent]));
    for (const task of ["kept", "merged"]) await first.type(`/keep ${agents[task]!.name}`);
    git(repo, "merge", "-q", agents.merged!.workspace!.branch);
    assert.equal(await first.type("/clean"), "Deleted 0 old copies.", "its own copies are in use");

    const second = open("two");
    const said = await second.type("/clean");
    assert.match(said, /^Deleted 3 old copies\. These hold changes that you never kept[^]*\/clean --yes\n {2}\w+: forgotten\n/);
    assert.deepEqual(first.room.agents.map((agent) => existsSync(agent.workspace!.path)), first.room.agents.map((agent) => agent.task === "forgotten"));
    const branches = git(repo, "branch", "--format=%(refname:short)").split("\n").sort();
    assert.deepEqual(branches, ["main", agents.kept!.workspace!.branch, agents.forgotten!.workspace!.branch].sort());
    assert.equal(await second.type("/clean --yes"), "Deleted 1 old copy.");
    assert.deepEqual(readRecords(worktrees, await commonDirsOf(repo)), []);
  });

  test("clean keeps the work of a helper that the coordinator has not heard about", async (t) => {
    const { open } = place(t);
    const first = open("one");
    await first.type("Write a book");
    const lead = await first.run(1);
    await lead.options.tools![0]!.run({ task: "Write a chapter" });
    const helper = await first.run(2);
    lead.finish();
    await until(() => first.room.coordinator!.state === "completed");
    // The program ends here. Next time, the person only has the helper go on.
    const second = open("two");
    await second.type("/resume");
    await second.type("/tell heron Go on where you stopped");
    const again = await second.run(1);
    putFiles(helper.options.cwd, { "chapter.txt": "work of a day\n" });
    again.finish();
    await until(() => second.room.agents.find(({ name }) => name === "Heron")!.state === "completed");
    assert.match(await open("three").type("/clean"), /These hold changes that you never kept[^]*Heron: Write a chapter/);
    assert.ok(existsSync(join(helper.options.cwd, "chapter.txt")));
  });

  test("a run counts as open for exactly as long as its program runs", async (t) => {
    const { home } = setup(t);
    const folder = join(home, ".teletraan");
    const code = `import { markOpen } from ${JSON.stringify(pathToFileURL(resolve("src/records.ts")).href)}; markOpen(${JSON.stringify(folder)}, "one"); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ["--input-type=module-typescript", "--eval", code], { stdio: "ignore" });
    t.after(() => child.kill("SIGKILL"));
    assert.equal(await isOpen(folder, "two"), false);
    let open = false;
    const look = setInterval(async () => (open = await isOpen(folder, "one")), 50);
    t.after(() => clearInterval(look));
    await until(() => open, "it to open");
    child.kill("SIGKILL");
    await until(() => !open, "it to close");
  });
});
