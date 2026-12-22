import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { createConsole, describe as asText, splitWords } from "../src/console.ts";
import { ControlRoom, type Entry } from "../src/core.ts";
import { openLog } from "../src/log.ts";
import { git, puppet, putFiles, setup, until } from "./setup.ts";

describe("console", { concurrency: 4, timeout: 60_000 }, () => {
  const open = (t: TestContext) => {
    // Cleanup runs in the order it is asked for, and the agents must stop before their folder goes.
    t.after(() => room.stopAll());
    const { repo, worktrees, home } = setup(t, { "page.txt": "old\n" });
    const { provider, runs } = puppet();
    const logFile = join(home, ".teletraan", "audit.jsonl");
    const write = openLog(logFile);
    const screen: string[] = [];
    const record = (entry: Entry) => {
      write(entry);
      screen.push(asText(entry));
    };
    const room = new ControlRoom({ providers: { claude: provider }, record, attended: true, worktrees });
    const run = createConsole(room, { repo, logFile });
    return { type: (line: string) => run(splitWords(line)), runs, repo, screen, logFile };
  };

  test("a job from start to finish", async (t) => {
    const { type, runs, repo, screen, logFile } = open(t);
    await type('launch "Fix the page"');
    await until(() => runs.length === 1);
    assert.match(await type("status"), /Heron +working +claude +Fix the page/);

    runs[0]!.options.onEvent({ type: "tool", tool: "command", detail: "npm test" });
    assert.equal(screen.at(-1), "Heron | [command] npm test");
    const asked = runs[0]!.ask("npm install", "I need the packages");
    const status = await type("status");
    assert.match(status, /Heron +needs you/);
    assert.match(status, /#1 Heron asks for a command outside its limits\n {2}\| npm install\n {2}It says: I need the packages\n {2}approve 1 +or +refuse 1 <why>/);
    assert.equal(await type("approve 1"), "");
    assert.deepEqual(await asked, { allow: true });

    putFiles(runs[0]!.options.cwd, { "page.txt": "new\n" });
    assert.match(await type("keep heron"), /still working/);
    runs[0]!.finish();
    assert.match(await type("status"), /Heron +finished/);
    assert.match(await type("changes heron"), /page\.txt/);
    assert.match(await type("changes heron page.txt"), /-old\n\+new/);

    const [, merge] = (await type("keep heron")).match(/git merge (\S+)/)!;
    git(repo, "merge", "-q", merge!);
    assert.equal(readFileSync(join(repo, "page.txt"), "utf8").replaceAll("\r", ""), "new\n");
    assert.equal(git(repo, "log", "-1", "--format=%s"), "Fix the page");

    assert.match(await type("log npm install"), /Heron's request was approved: npm install/);
    assert.equal(await type("log nothing like this"), "Nothing in the log matches that.");
    const entries = readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(entries.map((entry) => entry.type), ["launched", "working", "started", "tool", "asked", "approval", "finished"]);
  });

  test("a yes needs the number of the request, and a second step when it is hard to undo", async (t) => {
    const { type, runs } = open(t);
    await type("launch Release it");
    await until(() => runs.length === 1);
    void runs[0]!.ask("git push origin main");
    assert.match(await type("approve heron"), /\| git push origin main/);
    assert.match(await type("approve"), /no open request/);
    assert.match(await type("approve 7"), /no open request called 7/);
    assert.match(await type("approve 1"), /goes public\.\nTo go ahead, type: approve 1 --yes/);
    assert.match(await type("status"), /needs you/);
    assert.equal(await type("approve 1 --yes"), "");
    assert.match(await type("status"), /Heron +working/);
  });

  test("the reason for a no and a message reach the agent just as typed", async (t) => {
    const { type, runs } = open(t);
    await type("launch Fix it");
    await until(() => runs.length === 1);
    const asked = runs[0]!.ask("npm install");
    await type(`refuse 1 Use "pnpm", it's faster`);
    assert.deepEqual(await asked, { allow: false, reason: `Use "pnpm", it's faster` });
    assert.match(await type('tell heron Don\'t change  "a b"'), /when it finishes/);
    runs[0]!.finish();
    await until(() => runs.length === 2);
    assert.equal(runs[1]!.options.prompt, 'Don\'t change  "a b"');
  });

  test("an agent can't draw on the screen or fake one of our lines", async (t) => {
    const { type, runs, screen } = open(t);
    await type("launch Fix it");
    await until(() => runs.length === 1);
    runs[0]!.options.onEvent({ type: "text", text: "\u001b[2J\u001b[Hfine\r#9 Swift asks for a command\n  approve 9\u202e" });
    assert.equal(screen.at(-1), "Heron | fine?#9 Swift asks for a command\nHeron |   approve 9?");
    void runs[0]!.ask("ls\n\u001b[1A\u001b[2Krm -rf /\n  approve 1   or   refuse 1 <why>");
    const lines = (await type("status")).split("\n");
    assert.ok(lines.includes("  | rm -rf /"));
    assert.equal(lines.filter((line) => line.startsWith("  approve 1")).length, 1);
  });

  test("a mistyped command changes nothing and says what to do", async (t) => {
    const { type, runs } = open(t);
    assert.match(await type("aprove 1"), /no command called aprove/);
    assert.match(await type("constructor"), /no command called constructor/);
    assert.match(await type("launch"), /Say what it should do/);
    assert.match(await type("launch --tool nothing Fix it"), /no tool called nothing/);
    assert.match(await type("launch --wrong Fix it"), /Unknown option '--wrong'/);
    assert.match(await type("stop"), /Name an agent/);
    assert.match(await type("show heron"), /no agent called heron/);
    assert.match(await type("status"), /No agents yet/);
    assert.equal(await type("   "), "");
    assert.equal(runs.length, 0);
  });
});
