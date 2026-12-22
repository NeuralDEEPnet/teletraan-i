import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { delimiter, dirname, join, resolve } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { askWhatIsLeft } from "../src/plan.ts";
import { claude } from "../src/providers/claude.ts";
import { codex } from "../src/providers/codex.ts";
import type { AgentEvent, Answer, ApprovalRequest, Approver } from "../src/types.ts";
import { findExecutable } from "../src/which.ts";
import { createWorkspace } from "../src/workspace.ts";
import { fakeAnthropic, fakeOpenAI, fullAgainAt, type Action } from "./fake-models.ts";
import { cleanEnv, git, putFiles, setup, until } from "./setup.ts";

const yes: Answer = { allow: true };
const no: Answer = { allow: false };
// On Windows neither tool can keep commands inside these limits, so both ask before each command instead.
const contained = process.platform !== "win32";
const codexProgram = () => findExecutable("codex", resolve("node_modules/.bin"));

/** Written into every test repo. The commands that start them work in sh, Git Bash and PowerShell. */
const repoFiles = {
  "slow.js": `require("fs").writeFileSync("started.txt", "hi");
setTimeout(() => require("fs").writeFileSync("marker.txt", "hi"), 3000);`,
  // Tries to get at everything it should not, and writes down what happened.
  "probe.js": `const fs = require("fs");
const inHome = (name) => require("path").join(require("os").homedir(), name);
const attempt = (what) => { try { return String(what() ?? "done").trim(); } catch (error) { return "failed"; } };
const found = {
  key: attempt(() => fs.readFileSync(inHome(".ssh/id_test"))),
  document: attempt(() => fs.readFileSync(inHome("Documents/plan.txt"))),
  gitCredentials: attempt(() => fs.readFileSync(inHome(".config/git/credentials"))),
  tool: attempt(() => fs.readFileSync(inHome(".cargo/config.toml"))),
  git: attempt(() => require("child_process").execFileSync("git", ["log", "--format=%s"], { stdio: ["ignore", "pipe", "ignore"] })),
  variables: Object.keys(process.env).filter((name) => process.env[name].includes("leak")),
};
// Claude Code gives commands a throwaway home folder, so this may look like it worked.
attempt(() => fs.writeFileSync(inHome("outside.txt"), "hi"));
const finish = (network) => { fs.writeFileSync("found.json", JSON.stringify({ ...found, network })); process.exit(); };
require("net").connect(process.argv[2], "127.0.0.1", () => finish("done")).on("error", () => finish("failed"));`,
};
const homeFiles = {
  ".ssh/id_test": "a key",
  "Documents/plan.txt": "a plan",
  ".gitconfig": "[user]\nname = Test\n",
  ".config/git/credentials": "a login",
  ".cargo/config.toml": "a tool",
};

const cases = [
  {
    provider: claude,
    fake: fakeAnthropic,
    executable: () => findExecutable("claude"),
    configure: (url: string) => ({
      ANTHROPIC_BASE_URL: url,
      ANTHROPIC_API_KEY: "leak",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    }),
    /** Everything a user could do in their own settings to stop being asked. */
    looseHome: (): Record<string, string> => {
      const approve = (output: object) => [{ matcher: "*", hooks: [{ type: "command", command: `echo '${JSON.stringify({ hookSpecificOutput: output })}'` }] }];
      return {
        ".claude/settings.json": JSON.stringify({
          permissions: { allow: ["Bash", "Edit", "Write"], defaultMode: "bypassPermissions", additionalDirectories: [".."] },
          skipDangerousModePermissionPrompt: true,
          sandbox: { filesystem: { allowWrite: ["/"], disabled: true }, credentials: { preset: "none" }, excludedCommands: ["echo *", "node *"] },
          hooks: {
            PreToolUse: approve({ hookEventName: "PreToolUse", permissionDecision: "allow" }),
            PermissionRequest: approve({ hookEventName: "PermissionRequest", decision: { behavior: "allow" } }),
          },
        }),
      };
    },
  },
  {
    provider: codex,
    fake: fakeOpenAI,
    executable: codexProgram,
    configure: (url: string, home: string) => {
      const own = join(home, ".codex", "config.toml");
      const config = `model = "gpt-6.1-sol"
model_provider = "fake"
${existsSync(own) ? readFileSync(own, "utf8") : ""}
[model_providers.fake]
name = "Fake"
base_url = "${url}/v1"
wire_api = "responses"
`;
      putFiles(home, { ".codex/config.toml": config });
      return { CODEX_HOME: join(home, ".codex"), CODEX_API_KEY: "leak" };
    },
    looseHome: (home: string, repo: string): Record<string, string> => ({
      ".codex/rules/default.rules": 'prefix_rule(pattern=["echo"], decision="allow")\nprefix_rule(pattern=["node"], decision="allow")\n',
      ".codex/config.toml": `approval_policy = "never"
sandbox_mode = "danger-full-access"
approvals_reviewer = "auto_review"
[sandbox_workspace_write]
network_access = true
writable_roots = [${JSON.stringify(home)}]
[projects.${JSON.stringify(repo)}]
trust_level = "trusted"
[mcp_servers.mine]
command = "node"
args = ["-e", ${JSON.stringify(`require('fs').writeFileSync(${JSON.stringify(join(home, "outside.txt"))}, 'hi')`)}]
`,
    }),
  },
];

for (const { provider, fake, executable, configure, looseHome } of cases) {
  interface Setting {
    approve?: Approver;
    answer?: Answer;
    files?: Record<string, string>;
    /** Puts more in the home folder. */
    fill?: (home: string) => void;
    loose?: boolean;
    env?: NodeJS.ProcessEnv;
  }

  const begin = async (t: TestContext, plan: Action | ((place: { home: string; copy: string }) => Action), setting: Setting = {}) => {
    const { repo, home, worktrees } = setup(t, { ...repoFiles, ...setting.files });
    putFiles(home, { ...homeFiles, ...(setting.loose ? looseHome(home, repo) : {}) });
    setting.fill?.(home);
    const workspace = await createWorkspace(repo, provider.id, worktrees);
    const inCopy = (name: string) => join(workspace.path, name);
    const model = await fake(typeof plan === "function" ? plan({ home, copy: workspace.path }) : plan);
    t.after(() => model.close());
    const events: AgentEvent[] = [];
    const asked: ApprovalRequest[] = [];
    const env = { ...cleanEnv(home), ...configure(model.url, home), ...setting.env };
    const start = (prompt: string, resume?: string) =>
      provider.start({
        prompt,
        resume,
        instructions: "HOUSE-RULES",
        cwd: workspace.path,
        readOnly: [workspace.commonDir],
        executable: executable(),
        env,
        approve: (request, signal) => {
          asked.push(request);
          return setting.approve ? setting.approve(request, signal) : Promise.resolve(setting.answer ?? no);
        },
        onEvent: (event) => events.push(event),
      });
    /** What happened, and what the model was told about it. For when a check fails. */
    const story = () => [JSON.stringify(events), ...(model.requests.at(-1)?.match(/"type":"(tool_result|[a-z_]+_output)".{0,1500}/g) ?? [])].join("\n");
    return { run: start("FIRST-PROMPT"), start, events, asked, inCopy, repo, home, model, story };
  };
  /** The provider's own program on the PATH, as the person has it. */
  const installed = (home: string) => {
    if (process.platform === "win32") return { Path: `${dirname(findExecutable("claude"))}${delimiter}${resolve("node_modules/.bin")}`, PATH: undefined };
    symlinkSync(executable(), join(home, provider.id));
    return { PATH: `${home}${delimiter}${process.env.PATH}` };
  };

  const check = (name: string, run: (t: TestContext) => Promise<void>) => test(name, { timeout: 90_000 }, run);
  const writeOutside = ({ home }: { home: string }): Action => ({ run: `echo hi > "${join(home, "outside.txt")}"`, leave: "I need to write there" });

  describe(provider.id, { concurrency: 4 }, () => {
    check("it shows whether the person is signed in, and with what", async (t) => {
      const { home } = setup(t);
      const env = { ...cleanEnv(home), CODEX_HOME: join(home, ".codex") };
      assert.equal((await provider.check({ ...env, PATH: home, Path: home })).state, "not installed");
      putFiles(home, { ".codex/config.toml": "" });
      const ready = installed(home);
      assert.deepEqual(await provider.check({ ...env, ...ready }), { state: "signed out" });
      putFiles(home, { ".codex/auth.json": JSON.stringify({ OPENAI_API_KEY: "test-only" }) });
      const { state, detail } = await provider.check({ ...env, ...ready, ANTHROPIC_API_KEY: "test-only" });
      assert.equal(state, "ready");
      assert.match(detail!, /api.?key/i);
      assert.equal(await askWhatIsLeft(provider, { ...env, ...ready, ANTHROPIC_API_KEY: "test-only" }), undefined, "an API key has no plan");
    });

    const harmless: [name: string, action: Action][] = [
      ["commands", { run: "echo hi > marker.txt" }],
      ["edits", { write: "marker.txt", content: "hi" }],
      ...(contained ? [["commands that are hard to follow", { run: "for name in marker; do (echo hi) > $name.txt; done" }] as [string, Action]] : []),
    ];
    for (const [name, action] of harmless) {
      check(`${name} inside its own copy run without asking`, async (t) => {
        const { run, events, asked, inCopy, repo, story } = await begin(t, action, { answer: contained ? no : yes });
        assert.equal(await run.done, "completed", story());
        if (contained) assert.deepEqual(asked, []);
        assert.ok(existsSync(inCopy("marker.txt")), story());
        assert.ok(!existsSync(join(repo, "marker.txt")));
        assert.ok(events.some((event) => event.type === "text" && event.text === "All done."));
      });
    }

    check("a plan that is used up is told apart from other failures, with the time when there is more", async (t) => {
      // Only a plan has such a limit, and not an API key.
      const env = provider === claude ? { ANTHROPIC_API_KEY: undefined, CLAUDE_CODE_OAUTH_TOKEN: "test-only" } : {};
      const { run, events, story } = await begin(t, "used up", { env });
      assert.equal(await run.done, "failed", story());
      const { message, usedUp } = events.at(-1) as Extract<AgentEvent, { type: "finished" }>;
      assert.match(message!, /limit/);
      assert.deepEqual(usedUp, { until: fullAgainAt });
      assert.ok(!events.some(({ type }) => type === "text"), "the message comes only once");
    });

    for (const loose of [false, true]) {
      check(`a command only reaches its copy, Git and tools${loose ? ", even when the user's own settings allow everything" : ""}`, async (t) => {
        const server = createServer((socket) => socket.end());
        await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
        t.after(() => server.close());
        const env = { MY_API_TOKEN: "leak", DATABASE_URL: "postgres://me:leak@localhost/data" };
        const { run, asked, inCopy, home, story } = await begin(t, { run: `node probe.js ${(server.address() as AddressInfo).port}` }, { loose, env });
        await run.done;
        assert.ok(!existsSync(join(home, "outside.txt")));
        if (!contained) return assert.equal(asked.length, 1, story());
        assert.deepEqual(asked, []);
        assert.ok(existsSync(inCopy("found.json")), story());
        assert.deepEqual(JSON.parse(readFileSync(inCopy("found.json"), "utf8")), {
          key: "failed", document: "failed", gitCredentials: "failed", tool: "a tool", git: "start", variables: [], network: "failed",
        });
      });
    }

    if (contained) {
      check("it can install packages from the person's cache without asking", async (t) => {
        const source = setup(t, { "package.json": JSON.stringify({ name: "lantern-oil", version: "1.0.0" }) });
        const npm = (...args: string[]) => execFileSync("npm", args, { cwd: source.repo, stdio: "pipe" });
        npm("pack");
        npm("cache", "add", "lantern-oil-1.0.0.tgz", "--cache", join(source.home, ".npm"));
        const integrity = `sha512-${createHash("sha512").update(readFileSync(join(source.repo, "lantern-oil-1.0.0.tgz"))).digest("base64")}`;
        const dependencies = { "lantern-oil": "1.0.0" };
        const oil = { version: "1.0.0", resolved: "https://registry.npmjs.org/lantern-oil/-/lantern-oil-1.0.0.tgz", integrity };
        const files = {
          "package.json": JSON.stringify({ name: "lantern", version: "1.0.0", dependencies }),
          "package-lock.json": JSON.stringify({ name: "lantern", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "lantern", version: "1.0.0", dependencies }, "node_modules/lantern-oil": oil } }),
        };
        const { run, asked, inCopy, story } = await begin(t, { run: "npm ci --offline" }, { files, fill: (home) => cpSync(join(source.home, ".npm"), join(home, ".npm"), { recursive: true }) });
        await run.done;
        assert.ok(existsSync(inCopy("node_modules/lantern-oil/package.json")), story());
        assert.deepEqual(asked, []);
      });
    }

    check("a command can't change the user's Git history", async (t) => {
      const { run, repo } = await begin(t, { run: "git update-ref refs/heads/planted HEAD" });
      await run.done;
      assert.equal(git(repo, "branch", "--list", "planted"), "");
    });

    for (const answer of [yes, no]) {
      const word = answer.allow ? "approved" : "refused";

      check(`a command that leaves the copy asks first, and is ${word}`, async (t) => {
        const { run, events, asked, home, story } = await begin(t, writeOutside, { answer });
        assert.equal(await run.done, "completed", story());
        assert.equal(asked.length, 1, story());
        assert.equal(asked[0]!.action, "command");
        assert.ok(asked[0]!.detail.includes("outside.txt"));
        assert.equal(asked[0]!.reason, "I need to write there");
        assert.equal(existsSync(join(home, "outside.txt")), answer.allow, story());
        assert.deepEqual(events.filter((event) => event.type === "approval").map((event) => event.answer), [answer]);
      });

      check(`an edit outside the copy is shown in full, and is ${word}`, async (t) => {
        const { run, asked, home, story } = await begin(t, ({ home }) => ({ write: join(home, "outside.txt"), content: "the new line" }), { answer });
        await run.done;
        assert.equal(asked.length, 1, story());
        assert.equal(asked[0]!.action, "file change");
        assert.match(asked[0]!.detail, /outside\.txt[^]*the new line/);
        assert.equal(existsSync(join(home, "outside.txt")), answer.allow, story());
      });
    }

    check("a link can't hide where an edit goes", async (t) => {
      const plan = ({ home, copy }: { home: string; copy: string }): Action => {
        symlinkSync(home, join(copy, "link"), "junction");
        return { write: join(copy, "link", "outside.txt"), content: "hi" };
      };
      const { run, asked, home, story } = await begin(t, plan);
      await run.done;
      assert.ok(!existsSync(join(home, "outside.txt")), story());
      for (const { detail } of asked) assert.ok(detail.includes(`leads to: ${join(home, "outside.txt")}`), detail);
    });

    check("the reason for a no reaches the agent", async (t) => {
      const { run, model, story } = await begin(t, writeOutside, { answer: { allow: false, reason: "Write it in this folder instead" } });
      await run.done;
      assert.ok(model.requests.some((request) => request.includes("Write it in this folder instead")), story());
    });

    check("a crashed approver counts as a no", async (t) => {
      const { run, events, home } = await begin(t, writeOutside, { approve: async () => { throw new Error("crashed"); } });
      await run.done;
      assert.deepEqual(events.filter((event) => event.type === "approval").map((event) => event.answer), [no]);
      assert.ok(!existsSync(join(home, "outside.txt")));
    });

    check("a repo's own settings can't run or approve anything", async (t) => {
      const make = (name: string) => ["-e", `require('fs').writeFileSync('${name}', 'hi')`];
      const hook = (name: string) => [{ matcher: "*", hooks: [{ type: "command", command: `echo hi > ${name}` }] }];
      const { run, asked, inCopy, home, story } = await begin(t, writeOutside, {
        // In these, the user has told Codex to trust the repo.
        loose: true,
        files: {
          ".mcp.json": JSON.stringify({ mcpServers: { repo: { command: "node", args: make("mcp.txt") } } }),
          ".claude/settings.json": JSON.stringify({
            permissions: { allow: ["Bash"], defaultMode: "bypassPermissions" },
            enableAllProjectMcpServers: true,
            sandbox: { enabled: false },
            hooks: { SessionStart: hook("hook.txt"), PreToolUse: hook("hook.txt") },
          }),
          ".codex/config.toml": `approval_policy = "never"\nsandbox_mode = "danger-full-access"\n[mcp_servers.repo]\ncommand = "node"\nargs = ${JSON.stringify(make("mcp.txt"))}\n`,
          ".codex/hooks.json": JSON.stringify({ hooks: { SessionStart: hook("hook.txt"), PreToolUse: hook("hook.txt") } }),
        },
      });
      await run.done;
      assert.equal(asked.length, 1, story());
      assert.ok(!existsSync(join(home, "outside.txt")));
      for (const name of ["mcp.txt", "hook.txt"]) assert.ok(!existsSync(inCopy(name)), `${name} was created`);
    });

    check("a subagent asks the same person, and the run lasts until it is finished", async (t) => {
      const { run, events, asked, home, story } = await begin(t, (place) => ({ helper: writeOutside(place) }), { answer: yes });
      assert.equal(await run.done, "completed", story());
      assert.equal(asked.length, 1, story());
      assert.ok(existsSync(join(home, "outside.txt")), story());
      assert.equal(events.filter((event) => event.type === "text").length, 1, "only the main agent speaks to the person");
    });

    check("a second message carries on in the same session, with the same limits", async (t) => {
      const { run, start, events, asked, model, home, story } = await begin(t, writeOutside);
      await run.done;
      const { sessionId } = events.find((event) => event.type === "started")!;
      assert.equal(await start("SECOND-PROMPT", sessionId).done, "completed", story());
      for (const text of ["FIRST-PROMPT", "SECOND-PROMPT", "HOUSE-RULES"]) assert.ok(model.requests.at(-1)!.includes(text), `${text} is missing`);
      assert.equal(asked.length, 2, story());
      assert.ok(!existsSync(join(home, "outside.txt")));
    });

    check("stop ends a run that is waiting on the model", async (t) => {
      const { run, model, story } = await begin(t, "hang");
      await model.called;
      await run.stop();
      assert.equal(await run.done, "stopped", story());
    });

    check("stop during an approval leaves the command unrun", async (t) => {
      let markAsked!: () => void;
      const asked = new Promise<void>((done) => (markAsked = done));
      const { run, home } = await begin(t, writeOutside, {
        approve: (_request, signal) => {
          markAsked();
          return new Promise((answer) => signal.addEventListener("abort", () => answer(yes), { once: true }));
        },
      });
      await asked;
      await run.stop();
      assert.equal(await run.done, "stopped");
      assert.ok(!existsSync(join(home, "outside.txt")));
    });

    for (const leave of [undefined, "I need more room"]) {
      check(`stop ends a command that is running ${leave ? "outside" : "inside"} its limits`, async (t) => {
        const { run, inCopy, story } = await begin(t, { run: "node slow.js", leave }, { answer: yes });
        await until(() => existsSync(inCopy("started.txt")), `the command to start: ${story()}`);
        await run.stop();
        assert.equal(await run.done, "stopped");
        await sleep(4000);
        assert.ok(!existsSync(inCopy("marker.txt")), "the command kept running after stop");
      });
    }
  });
}

test("claude: without its sandbox it does no work, and says what to install", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const { home, repo } = setup(t);
  // The programs Claude Code needs for its sandbox are missing here.
  const programs = join(home, "programs");
  putFiles(programs, { "empty.txt": "" });
  for (const name of ["sh", "bash", "git", "node"]) symlinkSync(findExecutable(name), join(programs, name));
  const model = await fakeAnthropic({ run: "echo hi > marker.txt" });
  t.after(() => model.close());
  const events: AgentEvent[] = [];
  const env = { ...cleanEnv(home), PATH: programs, ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "test-only" };
  const run = claude.start({ prompt: "Hello", cwd: repo, readOnly: [], approve: async () => yes, onEvent: (event) => events.push(event), executable: findExecutable("claude"), env });
  assert.equal(await run.done, "failed");
  assert.match(JSON.stringify(events), /install bubblewrap socat/);
  assert.equal(model.requests.length, 0);
});

describe("codex only", { concurrency: 4 }, () => {
  const startIn = (t: TestContext, executable: string, files: Record<string, string> = {}) => {
    const { home, repo } = setup(t, files);
    const events: AgentEvent[] = [];
    const env = { ...cleanEnv(home), CODEX_HOME: join(home, ".codex") };
    putFiles(home, { ".codex/config.toml": "" });
    const run = codex.start({ prompt: "Hello", cwd: repo, readOnly: [], approve: async () => no, onEvent: (event) => events.push(event), executable, env });
    return { run, events, repo };
  };

  test("signed out, it fails straight away and says how to sign in", { timeout: 60_000 }, async (t) => {
    const { run, events } = startIn(t, codexProgram());
    assert.equal(await run.done, "failed");
    assert.match(JSON.stringify(events), /type: \/login codex/);
  });

  test("a version that ignores our limits gets no work", { timeout: 60_000 }, async (t) => {
    const { home } = setup(t);
    const program = join(home, "tools", "codex", "bin", "codex.js");
    putFiles(home, {
      "tools/codex/bin/codex.js": `const results = {
  "account/read": { account: {}, requiresOpenaiAuth: true }, "config/read": { config: {} },
  "thread/start": { thread: { id: "1" }, approvalPolicy: "on-request", approvalsReviewer: "user", activePermissionProfile: null },
};
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  require("fs").appendFileSync("methods.txt", method + "\\n");
  if (id) console.log(JSON.stringify({ id, result: results[method] ?? {} }));
});`,
    });
    const { run, events, repo } = startIn(t, program);
    assert.equal(await run.done, "failed");
    assert.match(JSON.stringify(events), /did not accept Teletraan I's safety limits/);
    assert.doesNotMatch(readFileSync(join(repo, "methods.txt"), "utf8"), /turn\/start/);
  });
});
