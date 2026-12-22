// What Claude Code tells its model about PowerShell when our containers hold its commands, and how some everyday commands do in them.
import { execFileSync } from "node:child_process"; import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { dirname, join } from "node:path";
import { claude } from "../src/providers/claude.ts"; import { createWorkspace, placeForPackages } from "../src/workspace.ts"; import { fakeAnthropic, type Action } from "../test/fake-models.ts"; import { cleanEnv } from "../test/setup.ts"; import { findExecutable } from "../src/which.ts";
const t0 = Date.now(); console.log("asks first:", await claude.asksFirst!(), Date.now() - t0, "ms");
const base = mkdtempSync(join(homedir(), "schema-")); const repo = join(base, "repo"); mkdirSync(repo);
const put = (files: Record<string, string>) => { for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); } };
put({ "a.txt": "müde ✓\n", "package.json": JSON.stringify({ name: "lantern", version: "1.0.0", type: "commonjs", scripts: { test: "node --test" } }),
  "own-server.test.js": `const test = require("node:test"), http = require("http"); test("a server of its own", (t, done) => { const s = http.createServer((q, a) => a.end("hi")).listen(0, "127.0.0.1", () => http.get({ port: s.address().port, host: "127.0.0.1" }, (a) => { a.resume(); s.close(done); }).on("error", (e) => { s.close(); done(e); })); });` });
const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" }); git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "start");
const workspace = await createWorkspace(repo, "heron-1", join(base, "worktrees")); const packages = await placeForPackages(workspace);
const long = Array.from({ length: 1500 }, (_, i) => `line ${i} of a long text`).join("\n");
const cases: [string, Action][] = [
  ["special letters and where it is", { run: "Get-Content a.txt -Encoding utf8; 'grüße ✓'; (Get-Location).Path; $PSVersionTable.PSVersion.ToString(); $env:TEMP" }],
  ["npm test", { run: "npm test 2>&1 | Select-Object -Last 12" }],
  ["a program that fails", { run: "cmd /c exit 7" }], ["a command that fails", { run: "Get-Content nothing.txt" }], ["a mistake in the text", { run: "Get-Content (" }],
  ["a long text", { run: `@'\n${long}\n'@ | Set-Content long.txt; (Get-Item long.txt).Length` }],
  ["quotes", { run: `'it''s "fine"' ; node -e "console.log(['a','b'].join(' & '))"` }],
  ["only reads", { run: "git status --short; git log --oneline" }], ["outside", { run: "'x' | Set-Content $HOME/outside.txt; 'did it'", leave: "I need to write there" }], ["a helper's", { helper: { run: "whoami /groups | Select-String Label" } }],
];
let first = true;
for (const [what, action] of cases) {
  const model = await fakeAnthropic(action); const t = Date.now(); const asked: string[] = [];
  const agent = claude.start({ prompt: "x", cwd: workspace.path, readOnly: [workspace.commonDir], packages, instructions: "HOUSE", approve: async ({ detail }) => (asked.push(detail), { allow: true }), onEvent: (e) => { if (e.type === "finished" && e.message) console.log("   message:", e.message.slice(0, 300)); },
    executable: findExecutable("claude"), env: { ...cleanEnv(base), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } });
  const outcome = await agent.done; const requests = model.requests.map((r) => JSON.parse(r));
  if (first) { first = false; const tools = requests.find((r) => r.tools?.some((x: any) => x.name === "PowerShell"))?.tools ?? []; console.log("tools:", tools.map((x: any) => x.name).join(" ")); const power = tools.find((x: any) => x.name === "PowerShell"); console.log("SCHEMA", JSON.stringify(power?.input_schema)); console.log("ABOUT", power?.description.slice(0, 5000)); console.log("SYSTEM", JSON.stringify(requests[0].system).match(/.{300}HOUSE.{600}/)?.[0]); }
  const last = requests.findLast((r) => JSON.stringify(r.messages).includes("tool_result") && (what !== "a helper's" || JSON.stringify(r.messages[0]).includes("helper")));
  const said = last?.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((c: any) => c.type === "tool_result").at(-1);
  console.log(`== ${what}: ${outcome}, ${Date.now() - t} ms, asked: ${asked.map((a) => a.slice(0, 80)).join(" | ") || "no"}, error: ${said?.is_error ?? "no"}\n${JSON.stringify(said?.content).slice(0, 700)}`); model.close();
}
console.log("notes left:", existsSync(packages.notes) ? readdirSync(packages.notes).length : "no folder"); process.exit();
