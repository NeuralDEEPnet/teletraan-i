import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { Autopilot } from "../src/autopilot.ts";
import { BuildWatch } from "../src/builds.ts";
import { createConsole, describeSteps, fold, readLine } from "../src/console.ts";
import { ControlRoom, type Entry } from "../src/core.ts";
import { openLog } from "../src/log.ts";
import { openMemory } from "../src/memory.ts";
import { nextSteps, type Situation } from "../src/next.ts";
import { allDone } from "../src/store.ts";
import type { Provider } from "../src/types.ts";
import { FakeGitHub, putOnGitHub } from "./fake-github.ts";
import { git, puppet, putFiles, setup, until } from "./setup.ts";

describe("console", { concurrency: 4, timeout: 120_000 }, () => {
  const open = (t: TestContext, more: Partial<Provider>[] = []) => {
    // Cleanup runs in the order it is asked for, and the agents must stop before their folder goes.
    t.after(() => (builds.close(), room.stopAll()));
    const { repo, worktrees, home } = setup(t, { "page.txt": "old\n" });
    const { provider, runs } = puppet();
    const logFile = join(home, ".teletraan", "audit.jsonl");
    const write = openLog(logFile);
    const screen: string[] = [];
    const record = (entry: Entry) => {
      write(entry);
      autopilot.hear(entry);
      screen.push(desk.headline(entry));
    };
    const providers = [provider, ...more.map((changes) => ({ ...provider, ...changes }))];
    const memory = openMemory(join(home, ".teletraan", "memory"), repo);
    const room = new ControlRoom({ providers, record, attended: true, worktrees, memory: () => memory });
    const autopilot = new Autopilot(room, { pause: 0 });
    const builds = new BuildWatch(repo, { pause: 50, env: { ...process.env, PATH: [join(home, "github"), process.env.PATH].join(delimiter) } });
    const desk = createConsole(room, { repo, logFile, autopilot, builds, memory, earlier: async () => [] });
    const type = (line: string) => {
      const typed = readLine(line);
      return "message" in typed ? desk.say(typed.message) : desk.run(typed.command);
    };
    const list = async () => (await desk.next()).map(({ title, does }) => ("command" in does ? `${title} /${does.command.join(" ")}` : title));
    return { type, desk, list, room, runs, home, repo, screen, logFile, autopilot, builds };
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
    assert.match(status, /#1 Heron asks for a command.*\n {2}\| npm install\n {2}It says: I need the packages\n {2}\/approve 1 +or +\/refuse 1 <why>/);
    assert.equal(await type("/approve 1"), "");
    assert.deepEqual(await asked, { allow: true });

    putFiles(runs[0]!.options.cwd, { "page.txt": "new\n" });
    assert.match(await type("/keep heron"), /still working/);
    runs[0]!.finish();
    await until(() => room.agents[0]!.state === "completed");
    assert.equal(screen.at(-1), "Heron is finished. It changed 1 file.");
    assert.match(await type("/status"), /Heron +finished/);
    assert.match(await type("/changes heron"), /page\.txt/);
    assert.match(await type("/changes heron"), /To read the lines, name a file: \/changes heron page\.txt$/);
    assert.match(await type("/changes heron page.txt"), /-old\n\+new/);
    // The only agent there is needs no name.
    assert.match(await type("/changes page.txt"), /-old\n\+new/);
    assert.match(await type("/changes my page.txt"), /^Heron did not change my page\.txt\. .*\/changes heron$/);

    assert.match(await type("/keep heron"), /^Kept on branch teletraan\/heron\S*\. To merge it into yours: \/merge heron$/);
    assert.equal(readFileSync(join(repo, "page.txt"), "utf8").replaceAll("\r", ""), "old\n");
    assert.match(await type("/merge heron"), /^Merged \S+ into your branch\. To take that back, type: \/undo$/);
    assert.equal(await type("/merge heron"), "That is merged already.");
    assert.equal(readFileSync(join(repo, "page.txt"), "utf8").replaceAll("\r", ""), "new\n");
    assert.equal(git(repo, "log", "-1", "--format=%s"), "Fix the page");

    assert.match(await type("/log npm install"), /Heron's request was approved: npm install/);
    assert.equal(await type("/log nothing like this"), "Nothing in the log matches that.");
    const entries = readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(entries.map((entry) => entry.type), ["launched", "working", "started", "tool", "asked", "approval", "finished"]);
  });

  test("undo takes back the last merge, wherever it was, or the one of an agent", async (t) => {
    const { type, runs, room, repo, home } = open(t);
    const other = join(home, "other");
    putFiles(other, { "page.txt": "old\n" });
    git(other, "init", "-q", "-b", "main");
    for (const setting of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgSign", "false"]]) git(other, "config", ...setting);
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "start");
    await type('/launch "The first"');
    await type(`/launch "The second" --folder "${other}"`);
    await until(() => runs.length === 2);
    for (const { options, finish } of runs) (putFiles(options.cwd, { "page.txt": "new\n" }), finish());
    await until(() => room.agents.every(({ state }) => state === "completed"));
    const page = (folder: string) => readFileSync(join(folder, "page.txt"), "utf8").trim();
    for (const name of ["heron", "swift"]) assert.match(await type(`/merge ${name}`), /^Merged /);
    assert.deepEqual([page(repo), page(other)], ["new", "new"]);
    assert.match(await type("/undo heron"), /^Took back: The first/);
    assert.deepEqual([page(repo), page(other)], ["old", "new"]);
    assert.match(await type("/undo"), /^Took back: The second/);
    assert.deepEqual([page(repo), page(other)], ["old", "old"]);
    assert.match(await type("/undo"), /^Nothing that Teletraan I merged here is left/);
  });

  test("a command can be allowed every time, until the person takes that back", async (t) => {
    const { type, runs, screen } = open(t);
    await type("/launch Fix the page");
    await until(() => runs.length === 1);
    const first = runs[0]!.ask("npm install");
    await type("/approve 1");
    assert.deepEqual(await first, { allow: true });
    const again = runs[0]!.ask("npm install");
    assert.match(await type("/status"), /You allowed this before\. [^]*: \/approve 2 --always/);
    assert.equal(await type("/approve 2 --always"), "");
    assert.deepEqual(await again, { allow: true, as: "every time" });
    await runs[0]!.ask("npm install");
    assert.equal(screen.at(-1), "Heron's request was approved, as every time: npm install");
    assert.match(await type("/status"), /Runs without asking, as you said: npm install/);
    assert.match(await type("/forget"), /ask you about every one of those again/);
    assert.doesNotMatch(await type("/status"), /npm install/);
    const push = runs[0]!.ask("git push");
    assert.equal(await type("/approve 3 --always"), "You need to look at this every time, because it goes public.");
    await type("/refuse 3");
    assert.deepEqual(await push, { allow: false, reason: undefined });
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
    const { type, room, runs } = open(t, [{ id: "second", name: "Second" }, { id: "third", check: async () => ({ state: "signed out" }) }]);
    assert.equal(await type("/use nothing"), "Name a tool: puppet or second or third");
    assert.match(await type("/use third"), /^third +not signed in/);
    await type("Renew the page");
    assert.equal(room.coordinator!.provider, "puppet", "the first one that is ready");
    await until(() => runs.length === 1);
    assert.match(await type("/use second"), /Teletraan is working\. Wait until it is finished/);
    runs[0]!.options.onEvent({ type: "text", text: "The page needs a title." });
    runs[0]!.finish("failed", "The plan is used up");
    await until(() => room.coordinator!.state === "failed");
    assert.equal(await type("/use second"), "Teletraan and new agents run on Second.");
    await until(() => runs.length === 2);
    assert.deepEqual([room.coordinator!.provider, runs[1]!.options.resume, runs[1]!.options.cwd], ["second", undefined, runs[0]!.options.cwd]);
    assert.match(runs[1]!.options.prompt, /^You take over this work\.[^]*The person: Renew the page\n\nTeletraan: The page needs a title\.\n\nThe person: Go on\./);
    await type("/launch Fix it");
    assert.equal(room.agents[1]!.provider, "second");
    await until(() => runs.length === 3);
  });

  test("where a tool has no sandbox, both the person and the agent know that every command asks", async (t) => {
    const { type, runs } = open(t, [{ id: "bare", name: "Bare", asksFirst: async () => true }]);
    assert.match(await type("/tools"), /\nAgents on Bare ask you before every command, because they have no sandbox here\. Agents on Puppet have one, .*24H2/);
    await type("/launch --tool bare Fix it");
    await until(() => runs.length === 1);
    await type("/launch Fix it");
    await until(() => runs.length === 2);
    const [bare, held] = runs;
    assert.match(bare!.options.instructions!, /Every command needs the person's approval here/);
    assert.doesNotMatch(held!.options.instructions!, /Every command needs/);
    assert.deepEqual([bare!.options.packages, typeof held!.options.packages], [undefined, "object"]);
    void bare!.ask("npm test");
    void held!.ask("npm publish");
    assert.match(await type("/status"), /asks for a command\n {2}\| npm test\n[^]*asks for a command outside its limits\n {2}\| npm publish\n/);
  });

  test("a tool that never has a sandbox asks on every system, and only a sandbox gets the packages", async (t) => {
    const { type, runs } = open(t, [{ id: "free", name: "Free", commands: "ask" }, { id: "far", name: "Far", commands: "elsewhere" }]);
    const about = (await type("/tools")).split("\n").filter((line) => /every command/.test(line));
    assert.deepEqual(about, ["Agents on Free ask you before every command on any system, because they have no sandbox that Teletraan I can rely on."]);
    await type("/launch --tool free Fix it");
    await until(() => runs.length === 1);
    await type("/launch --tool far Look it up");
    await until(() => runs.length === 2);
    assert.match(runs[0]!.options.instructions!, /Every command needs the person's approval here/);
    assert.deepEqual(runs.map(({ options }) => options.packages), [undefined, undefined]);
  });

  test("it always says what comes next, and the ideas come from the coordinator", async (t) => {
    const { type, desk, list, room, runs } = open(t, [{ id: "second", name: "Second" }]);
    assert.deepEqual(await list(), ["Look around, and suggest what to do"]);
    await type("Renew the page");
    await until(() => runs.length === 1);
    assert.deepEqual(await list(), [], "there is nothing to do but wait");
    assert.match(await type("/next"), /^Nothing\./);

    const suggest = runs[0]!.options.tools!.find(({ name }) => name === "suggest_next")!;
    await suggest.run({ ideas: ["/approve 1 --yes", "Add a title\n  9  Something else"] });
    putFiles(runs[0]!.options.cwd, { "page.txt": "new\n" });
    runs[0]!.finish();
    await until(() => room.coordinator!.state === "completed");
    assert.deepEqual(await list(), ["See what changed /changes", "Merge it into main /merge", "/approve 1 --yes", "Add a title 9 Something else"]);
    assert.deepEqual((await desk.next())[2]!.does, { message: "/approve 1 --yes" }, "an idea is never a command");
    await type("/changes");
    assert.deepEqual((await list()).slice(0, 2), ["Merge it into main /merge", "See what changed /changes"]);
    await type("/merge");
    assert.deepEqual(await list(), ["/approve 1 --yes", "Add a title 9 Something else"]);

    await type("Add a title");
    await until(() => runs.length === 2);
    runs[1]!.finish("failed", "It broke");
    await until(() => room.coordinator!.state === "failed");
    assert.deepEqual(await list(), ["Try again", "Go on with Second /use second"]);
    assert.equal(describeSteps(await desk.next()), "What next? Type a number, or say what you want done.\n  1  Try again\n  2  Go on with Second   /use second");
  });

  test("before the first job, it leads through what is still missing", () => {
    type State = Situation["tools"][number]["state"];
    const tools = (one: State, two: State): Situation["tools"] => [{ id: "one", name: "One", state: one, canInstall: true }, { id: "two", name: "Two", state: two, canInstall: true }];
    const list = (situation: Partial<Situation>) => nextSteps({ tools: [], leads: [], ...situation }).map(({ title }) => title);
    assert.deepEqual(list({ tools: tools("not installed", "not installed") }), ["Install One", "Install Two"]);
    assert.deepEqual(list({ tools: tools("not installed", "signed out") }), ["Sign in to Two", "Install One"]);
    assert.deepEqual(list({ tools: tools("not installed", "ready") }), ["Look around, and suggest what to do"]);
    const extra: Situation["tools"][number] = { id: "github", name: "GitHub", state: "signed out", isExtra: true };
    assert.deepEqual(list({ tools: [...tools("not installed", "ready"), extra] }), ["Look around, and suggest what to do", "Sign in to GitHub, to see your builds"]);

    const withHelper = (one: State, helper: State): Situation["tools"] => tools(one, helper).map((tool) => ({ ...tool, helperOnly: tool.id === "two" }));
    assert.deepEqual(list({ tools: withHelper("not installed", "ready") }), ["Install One"]);
    assert.deepEqual(list({ tools: withHelper("signed out", "signed out") }), ["Sign in to One"]);
    assert.deepEqual(list({ tools: withHelper("ready", "signed out") }), ["Look around, and suggest what to do", "Sign in to Two"]);

    // Somebody without a subscription can start with free AIs. Nobody else is sent there.
    const withPool = (one: State, pool: State): Situation["tools"] => tools(one, pool).map((tool) => (tool.id === "two" ? { ...tool, setUp: "pool" } : tool));
    assert.deepEqual(nextSteps({ tools: withPool("signed out", "signed out"), leads: [] }).map(({ does }) => does), [{ command: ["login", "one"] }, { command: ["pool"] }]);
    assert.deepEqual(list({ tools: withPool("not installed", "not installed") }), ["Install One", "Get what it takes to work with free AIs"]);
    assert.deepEqual(list({ tools: withPool("ready", "signed out") }), ["Look around, and suggest what to do"]);
    assert.deepEqual(list({ tools: withPool("signed out", "ready") }), ["Look around, and suggest what to do", "Sign in to One"]);
  });

  test("a tool that can only help is never the coordinator", async (t) => {
    const { type, room, runs } = open(t, [{ id: "second" }, { id: "third", name: "Third", helperOnly: true }]);
    assert.match(await type("/use third"), /^Third can work for Teletraan, but can't run it\..*\/launch --tool third/);
    assert.throws(() => room.direct("Renew the page", { provider: "third", repo: "." }), /can't run it/);
    assert.throws(() => room.direct("The build failed, and here is why.", { provider: "third", repo: "." }, { title: "Fix what failed" }), /can't run it/);
    await type("/launch --tool third Look it up");
    assert.equal(room.agents[0]!.provider, "third");
    await until(() => runs.length === 1);
    await type("Renew the page");
    await until(() => runs.length === 2);
    runs[1]!.finish();
    await until(() => room.coordinator!.state === "completed");
    assert.throws(() => room.move(room.coordinator!, "third"), /can't run it/);
  });

  test("a merge can be pushed after a look at what goes out, and what fails on GitHub can be fixed from here", async (t) => {
    const { type, list, room, runs, home, repo, screen, builds } = open(t);
    const github = new FakeGitHub(home);
    const bare = putOnGitHub(home, repo);
    const failing = [{ jobs: [{ name: "test (windows-latest)", ends: "failure", log: "not ok 1 - it adds" }, { name: "lint", ends: "success" }] }] as const;
    const show = () => github.show("main", git(repo, "rev-parse", "HEAD"), failing.map(({ jobs }) => ({ jobs: [...jobs] })));
    show();
    assert.match(await type("/builds"), /^The build of main failed: test \(windows-latest\), at "Run npm test"\.\n {2}\w{7} Change the lantern\n {2}failed +test \(windows-latest\) +at "Run npm test"\n {2}passed +lint +40 s$/);
    assert.deepEqual(await list(), ["Fix what failed: test (windows-latest) /fix", "Look around, and suggest what to do"]);

    // The order holds a path of this computer, which doesn't belong into a commit.
    assert.match(await type("/fix"), /^Teletraan looks into it\. The build of main failed/);
    await until(() => runs.length === 1);
    assert.match(runs[0]!.options.prompt, /^Fix what failed on GitHub: test \(windows-latest\)\n\nThe build of main on GitHub failed\.[^]*builds.\d+\.log, and that step begins at line 1\./);
    assert.deepEqual(await list(), [], "it is on it");
    putFiles(runs[0]!.options.cwd, { "page.txt": "new\n" });
    runs[0]!.finish();
    await until(() => room.coordinator!.state === "completed");
    await type("/merge");
    assert.equal(git(repo, "log", "-1", "--format=%B"), "Fix what failed on GitHub: test (windows-latest)");

    assert.deepEqual(await list(), ["Push main to GitHub /push"]);
    const before = git(repo, "--git-dir", bare, "rev-parse", "main");
    assert.equal(await type("/push"), "This pushes 1 commit to main on GitHub, in someone/lantern:\n  | Fix what failed on GitHub: test (windows-latest)\nTo go ahead, type: /push --yes");
    assert.equal(git(repo, "--git-dir", bare, "rev-parse", "main"), before, "nothing went out yet");
    assert.deepEqual(await list(), ["Yes, push it to GitHub /push --yes"]);
    git(repo, "commit", "-q", "--allow-empty", "-m", "One more");
    assert.deepEqual(await list(), ["Push main to GitHub /push"], "this is not what the person looked at");
    assert.match(await type("/push"), /^This pushes 2 commits to main on GitHub[^]*\| One more\n/);
    assert.equal(await type("/push --yes"), "");
    assert.equal(screen.at(-1), "Teletraan: Pushed 2 commits to main on GitHub.");
    assert.equal(git(repo, "--git-dir", bare, "rev-parse", "main"), git(repo, "rev-parse", "HEAD"));
    assert.equal(await type("/push"), "Your commits are all in main on GitHub already.");
    await until(() => builds.latest?.list.length === 0, "it to wait for the new builds");
    assert.deepEqual(await list(), ["Look around, and suggest what to do"]);

    show();
    await until(() => builds.broken.length > 0, "the new failure");
    await type("/fix");
    await until(() => runs.length === 2);
    assert.match(runs[1]!.options.prompt, /^The build of main on GitHub failed\./);
    assert.equal(room.coordinator!.task, "Fix what failed on GitHub: test (windows-latest)", "after a merge, this is something new");
  });

  test("a merge goes on to its end before the program closes", async (t) => {
    const { type, room, runs, repo } = open(t);
    await type('/launch "Fix the page"');
    await until(() => runs.length === 1);
    putFiles(runs[0]!.options.cwd, { "page.txt": "new\n" });
    runs[0]!.finish();
    await until(() => room.agents[0]!.state === "completed");
    const merging = type("/merge heron");
    await allDone();
    assert.equal(readFileSync(join(repo, "page.txt"), "utf8").trim(), "new");
    assert.match(await merging, /^Merged /);
  });

  test("a push needs no agent, and the next number goes ahead with it", async (t) => {
    const { type, list, home, repo } = open(t);
    putOnGitHub(home, repo);
    git(repo, "commit", "-q", "--allow-empty", "-m", "By hand");
    const first = ["Look around, and suggest what to do"];
    assert.deepEqual(await list(), first, "nobody asked for a push");
    assert.match(await type("/push"), /^This pushes 1 commit to main on GitHub/);
    assert.deepEqual(await list(), ["Yes, push it to GitHub /push --yes", ...first]);
    assert.equal(await type("/push --yes"), "Pushed 1 commit to main on GitHub.");
    assert.deepEqual(await list(), first);
  });

  test("a line is a command when it can't be anything else", () => {
    for (const [line, ...command] of [["/quit", "quit"], ["exit", "quit"], ["/exit --yes", "quit", "--yes"], ["help", "help"], [" approve 2 ", "approve", "2"], ["pool add groq", "pool", "add", "groq"], ["Pool add groq gsk_1", "pool", "add", "groq", "gsk_1"]]) assert.deepEqual(readLine(line!), { command });
    for (const line of ["exit the full screen with Esc", "help me with the login page", "approve the plan", "pool all the free AIs", "pool add() leaks a connection", "pool add needs a timeout, because it can wait forever"]) assert.deepEqual(readLine(line), { message: line });
  });

  test("a race starts with a goal, and shows who does what and who won", async (t) => {
    const { type, room, runs, screen } = open(t, [{ id: "second", name: "Second" }]);
    assert.match(await type("/race"), /^There was no race yet\. To start one: \/race <what you want done>/);
    assert.equal(await type('/race Renew the "front" page, and leave the rest'), "");
    await until(() => runs.length === 1);
    assert.match(runs[0]!.options.prompt, /^Renew the "front" page, and leave the rest\n\n\(The person wants a race/);
    const use = (run: number, name: string, input: object) => runs[run]!.options.tools!.find((tool) => tool.name === name)!.run(input);
    await use(0, "start_race", { task: "Renew the front page" });
    await until(() => runs.length === 3);
    assert.match(await type("/race"), /^Race: Renew the front page\n {2}Heron {3}(Puppet|Second) {3}does the task\n {2}Swift {3}(Puppet|Second) {3}does the task$/);
    runs[0]!.finish();
    for (const run of runs.slice(1, 3)) {
      putFiles(run.options.cwd, { "page.txt": "new\n" });
      run.finish();
    }
    await until(() => runs.length === 5);
    for (const run of [3, 4]) {
      await use(run, "report_faults", { tried: "I opened it.", faults: [] });
      runs[run]!.finish();
    }
    await until(() => runs.length === 6);
    assert.match(await type("/race"), /\n {2}Heron .* (Plover|Merlin) found no fault\n {2}Swift .* (Plover|Merlin) found no fault\nTeletraan compares them now\.$/);
    await use(5, "name_winner", { name: "Swift", why: "It is smaller." });
    assert.equal(screen.at(-1), "Race: Swift wins the race. It is smaller.");
    runs[5]!.finish();
    await until(() => room.coordinator!.state === "completed");
    assert.match(await type("/race"), /\nSwift won\. It is smaller\.\nTo have another one instead, say so\.\nHere so far: (Puppet|Second) won 1 of 1 race, (Puppet|Second) won 0 of 1 race\.$/);
  });

  test("it keeps in mind what it learns and what the person says, until they want something else", async (t) => {
    const { type, runs, screen } = open(t);
    assert.match(await type("/memory"), /^Nothing yet\./);
    assert.match(await type("/remember"), /^Add what to keep in mind/);
    const own = (await type('/remember The "old" shop is closed')).match(/^Every agent in this project knows that from now on\. .*: \/memory everywhere (\w+)$/)?.[1];
    assert.ok(own);
    assert.match(await type("/remember My token is abc123def"), /password or a key/);

    await type("Renew the page");
    await until(() => runs.length === 1);
    assert.match(runs[0]!.options.instructions!, /- The "old" shop is closed/);
    await runs[0]!.options.tools!.find(({ name }) => name === "remember")!.run({ note: "Prices are in cents" });
    const id = screen.at(-1)!.match(/^Teletraan keeps this in mind: Prices are in cents\n {2}If that is wrong, type: \/memory forget (\w+)$/)?.[1];
    assert.ok(id, screen.at(-1));

    const all = await type("/memory");
    assert.match(all, new RegExp(`^Every agent in this project knows:\\n {2}${own} {2}The "old" shop is closed\\n {2}${id} {2}Prices are in cents {2}\\(learned\\)\\nTo change one, type`));
    assert.equal(await type(`/memory everywhere ${own}`), 'This counts for all of your projects now: The "old" shop is closed');
    assert.match(await type("/memory"), /\nAnd in all of your projects:\n {2}\w+ {2}The "old" shop is closed\n/);
    assert.equal(await type(`/memory forget ${id}`), "Forgotten: Prices are in cents");
    assert.match(await type("/memory forget"), /^To change one, type/);
    assert.equal(await type(`/memory forget ${id}`), `There is no note called ${id}.`);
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
    putFiles(runs[3]!.options.cwd, { "page.txt": "new\n", "package.json": "{}\n" });
    runs[3]!.options.onEvent({ type: "text", text: "The page is new." });
    runs[3]!.finish();
    await until(() => room.coordinator!.state === "completed");
    assert.deepEqual(screen.filter(Boolean).map((line) => line.split("\n")[line.startsWith("\n") ? 1 : 0]), [
      "Teletraan is on it, with puppet.",
      "Teletraan starts Heron (puppet): Write the page",
      "#1 Heron asks for a command outside its limits",
      "Heron's request was approved: npm install",
      "Teletraan waits for Heron.",
      "Teletraan waits for Heron.",
      "Heron is finished. It changed 1 file.",
      "Teletraan | The page is new.",
      "Teletraan is finished. It changed 2 files.",
    ]);
    assert.match(await type("/changes"), /page\.txt[^]*2 files changed.*\n\nLook at package\.json before you merge\./);
    assert.match(await type("/merge"), /^Merged /);
    assert.equal(readFileSync(join(repo, "package.json"), "utf8").trim(), "{}");
    await type("Now add a footer");
    await until(() => runs.length === 5);
    assert.match(await type("status"), /^Teletraan +working +puppet +Now add a footer/, "the merged job is over");
    assert.equal(await type("/changes"), "Teletraan has not changed anything.");
  });
});

test("long lines break between words, and stay below their text", () => {
  assert.equal(fold("codex       not installed. To install it, type: /install codex", 40), "codex       not installed. To install\n            it, type: /install codex");
  assert.equal(fold("Heron | - one two three four\nHeron | five", 20), "Heron | - one two\nHeron |   three four\nHeron | five");
  assert.equal(fold("See https://example.com/a/very/long/way/there now", 20), "See\nhttps://example.com/a/very/long/way/there\nnow");
  assert.equal(fold("As it was, without a window", undefined), "As it was, without a window");
});
