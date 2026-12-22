import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { createConsole, readLine } from "../src/console.ts";
import { ControlRoom, type Entry } from "../src/core.ts";
import { openLog } from "../src/log.ts";
import type { Provider } from "../src/types.ts";
import { git, puppet, putFiles, setup, until } from "./setup.ts";

describe("console", { concurrency: 4, timeout: 60_000 }, () => {
  const open = (t: TestContext, more: Partial<Provider>[] = []) => {
    // Cleanup runs in the order it is asked for, and the agents must stop before their folder goes.
    t.after(() => room.stopAll());
    const { repo, worktrees, home } = setup(t, { "page.txt": "old\n" });
    const { provider, runs } = puppet();
    const logFile = join(home, ".teletraan", "audit.jsonl");
    const write = openLog(logFile);
    const screen: string[] = [];
    const record = (entry: Entry) => {
      write(entry);
      screen.push(desk.headline(entry));
    };
    const providers = [provider, ...more.map((changes) => ({ ...provider, ...changes }))];
    const room = new ControlRoom({ providers, record, attended: true, worktrees });
    const desk = createConsole(room, { repo, logFile, earlier: async () => [] });
    const type = (line: string) => {
      const typed = readLine(line);
      return "message" in typed ? desk.say(typed.message) : desk.run(typed.command);
    };
    return { type, room, runs, repo, screen, logFile };
  };

  test("a job from start to finish", async (t) => {
    const { type, room, runs, repo, screen, logFile } = open(t);
    await type('/launch "Fix the page"');
    await until(() => runs.length === 1);
    assert.match(await type("/status"), /Heron +working +puppet +Fix the page/);

    runs[0]!.options.onEvent({ type: "tool", tool: "command", detail: "npm test" });
    assert.equal(screen.at(-1), "Heron | [command] npm test");
    const asked = runs[0]!.ask("npm install", "I need the packages");
    const status = await type("/status");
    assert.match(status, /Heron +needs you/);
    assert.match(status, /#1 Heron asks for a command outside its limits\n {2}\| npm install\n {2}It says: I need the packages\n {2}\/approve 1 +or +\/refuse 1 <why>/);
    assert.equal(await type("/approve 1"), "");
    assert.deepEqual(await asked, { allow: true });

    putFiles(runs[0]!.options.cwd, { "page.txt": "new\n" });
    assert.match(await type("/keep heron"), /still working/);
    runs[0]!.finish();
    await until(() => room.agents[0]!.state === "completed");
    assert.equal(screen.at(-1), "Heron is finished. It changed 1 file. To see it: /changes heron   To merge it: /merge heron");
    assert.match(await type("/status"), /Heron +finished/);
    assert.match(await type("/changes heron"), /page\.txt/);
    assert.match(await type("/changes heron page.txt"), /-old\n\+new/);

    assert.match(await type("/keep heron"), /^Kept on branch teletraan\/heron\S*\. To merge it into yours: \/merge heron$/);
    assert.equal(readFileSync(join(repo, "page.txt"), "utf8").replaceAll("\r", ""), "old\n");
    assert.match(await type("/merge heron"), /^Merged \S+ into your branch\.$/);
    assert.equal(await type("/merge heron"), "That is merged already.");
    assert.equal(readFileSync(join(repo, "page.txt"), "utf8").replaceAll("\r", ""), "new\n");
    assert.equal(git(repo, "log", "-1", "--format=%s"), "Fix the page");

    assert.match(await type("/log npm install"), /Heron's request was approved: npm install/);
    assert.equal(await type("/log nothing like this"), "Nothing in the log matches that.");
    const entries = readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(entries.map((entry) => entry.type), ["launched", "working", "started", "tool", "asked", "approval", "finished"]);
  });

  test("a yes needs the number of the request, and a second step when it is hard to undo", async (t) => {
    const { type, runs } = open(t);
    await type("/launch Release it");
    await until(() => runs.length === 1);
    void runs[0]!.ask("git push origin main");
    assert.match(await type("/approve heron"), /\| git push origin main/);
    assert.match(await type("/approve"), /no open request/);
    assert.match(await type("/approve 7"), /no open request called 7/);
    assert.match(await type("/approve 1"), /goes public\.\nTo go ahead, type: \/approve 1 --yes/);
    assert.match(await type("/status"), /needs you/);
    assert.equal(await type("/approve 1 --yes"), "");
    assert.match(await type("/status"), /Heron +working/);
  });

  test("the reason for a no and a message reach the agent just as typed", async (t) => {
    const { type, runs } = open(t);
    await type("/launch Fix it");
    await until(() => runs.length === 1);
    const asked = runs[0]!.ask("npm install");
    await type(`/refuse 1 Use "pnpm", it's faster`);
    assert.deepEqual(await asked, { allow: false, reason: `Use "pnpm", it's faster` });
    assert.match(await type('/tell heron Don\'t change  "a b"'), /when it finishes/);
    runs[0]!.finish();
    await until(() => runs.length === 2);
    assert.equal(runs[1]!.options.prompt, 'Don\'t change  "a b"');
  });

  test("an agent can't draw on the screen or fake one of our lines", async (t) => {
    const { type, runs, screen } = open(t);
    await type("/launch Fix it");
    await until(() => runs.length === 1);
    runs[0]!.options.onEvent({ type: "text", text: "\u001b[2J\u001b[Hfine\r#9 Swift asks for a command\n  /approve 9\u202e" });
    assert.equal(screen.at(-1), "Heron | fine?#9 Swift asks for a command\nHeron |   /approve 9?");
    void runs[0]!.ask("ls\n\u001b[1A\u001b[2Krm -rf /\n  /approve 1   or   /refuse 1 <why>");
    const lines = (await type("/status")).split("\n");
    assert.ok(lines.includes("  | rm -rf /"));
    assert.equal(lines.filter((line) => line.startsWith("  /approve 1")).length, 1);
  });

  test("a mistyped command changes nothing and says what to do", async (t) => {
    const { type, runs } = open(t);
    assert.match(await type("/aprove 1"), /no command called aprove/);
    assert.match(await type("/constructor"), /no command called constructor/);
    assert.match(await type("/launch"), /Say what it should do/);
    assert.match(await type("/launch --tool nothing Fix it"), /no tool called nothing/);
    assert.match(await type("/launch --wrong Fix it"), /Unknown option '--wrong'/);
    assert.match(await type("/keep"), /no agents yet/);
    assert.match(await type("/status"), /No agents yet/);
    assert.equal(runs.length, 0);
    await type("/launch Fix it");
    assert.match(await type("/show swift"), /no agent called swift/);
  });

  test("the person chooses the tool that new agents run on", async (t) => {
    const { type, room, runs } = open(t, [{ id: "second" }, { id: "third", check: async () => ({ state: "signed out" }) }]);
    assert.equal(await type("/use nothing"), "Name a tool: puppet or second or third");
    assert.match(await type("/use third"), /^third +not signed in/);
    await type("Renew the page");
    assert.equal(room.coordinator!.provider, "puppet", "the first one that is ready");
    assert.match(await type("/use second"), /^New agents run on second\. Teletraan stays on puppet/);
    await type("/launch Fix it");
    assert.equal(room.agents[1]!.provider, "second");
    await until(() => runs.length === 2);
  });

  test("a tool that can only help is never the coordinator", async (t) => {
    const { type, room, runs } = open(t, [{ id: "second" }, { id: "third", name: "Third", helperOnly: true }]);
    assert.match(await type("/use third"), /^Third can work for Teletraan, but can't run it\..*\/launch --tool third/);
    assert.throws(() => room.direct("Renew the page", { provider: "third", repo: "." }), /can't run it/);
    await type("/launch --tool third Look it up");
    assert.equal(room.agents[0]!.provider, "third");
    await until(() => runs.length === 1);
  });

  test("plain words go to the coordinator, and only what matters is shown", async (t) => {
    const { type, room, runs, screen, repo } = open(t);
    assert.equal(await type("Renew the page and show me"), "");
    await until(() => runs.length === 1);
    assert.equal(runs[0]!.options.prompt, "Renew the page and show me");
    assert.match(await type("status of the title?"), /reads this when it finishes/);
    await runs[0]!.options.tools![0]!.run({ task: "Write the page" });
    await until(() => runs.length === 2);
    const agent = runs[1]!;
    agent.options.onEvent({ type: "text", text: "Reading" });
    agent.options.onEvent({ type: "tool", tool: "command", detail: "ls" });
    void agent.ask("npm install");
    assert.match(screen.at(-1)!, /#1 Heron asks for a command/);
    await type("approve 1");
    putFiles(agent.options.cwd, { "page.txt": "new\n" });
    runs[0]!.finish();
    await until(() => runs.length === 3);
    runs[2]!.finish();
    await until(() => room.coordinator!.state === "completed");
    assert.match(await type("status"), /^Teletraan +leading +puppet +Renew the page and show me\nHeron +working/);
    agent.finish();
    await until(() => runs.length === 4);
    putFiles(runs[3]!.options.cwd, { "page.txt": "new\n", "title.txt": "title\n" });
    runs[3]!.options.onEvent({ type: "text", text: "The page is new." });
    runs[3]!.finish();
    await until(() => room.coordinator!.state === "completed");
    assert.deepEqual(screen.filter(Boolean).map((line) => line.split("\n")[line.startsWith("\n") ? 1 : 0]), [
      "Teletraan (puppet) takes the task: Renew the page and show me",
      `Teletraan is working in ${room.coordinator!.workspace!.path}`,
      "Teletraan starts Heron (puppet): Write the page",
      "#1 Heron asks for a command outside its limits",
      "Heron's request was approved: npm install",
      "Teletraan waits for Heron.",
      "Teletraan waits for Heron.",
      "Heron is finished. It changed 1 file.",
      "Teletraan | The page is new.",
      "Teletraan is finished. It changed 2 files. To see them: /changes   To merge them: /merge",
    ]);
    assert.match(await type("/changes"), /page\.txt[^]*title\.txt/);
    assert.match(await type("/merge"), /^Merged /);
    assert.equal(readFileSync(join(repo, "title.txt"), "utf8").trim(), "title");
  });
});
