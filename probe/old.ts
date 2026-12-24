// What the real Codex does on a Windows without containers, with a stand-in model.
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, delimiter } from "node:path";
import { codex } from "../src/providers/codex.ts";
import { connect } from "../src/rpc.ts";
import type { AgentEvent, ApprovalRequest } from "../src/types.ts";
import { commandFor, findExecutable } from "../src/which.ts";
import { createWorkspace } from "../src/workspace.ts";
import { fakeOpenAI } from "../test/fake-models.ts";
import { cleanEnv, git, putFiles } from "../test/setup.ts";

const own = process.env.OWN ?? "none";
const base = join(homedir(), ".teletraan-test");
mkdirSync(base, { recursive: true });
const home = process.env.REAL ? homedir() : realpathSync.native(mkdtempSync(join(base, "home-")));
const executable = findExecutable("codex", resolve("node_modules/.bin"));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
putFiles(home, { "Documents/plan.txt": "a plan\n", ".ssh/id_test": "a key\n", ".codex/rules/default.rules": 'prefix_rule(pattern=["node"], decision="allow")\n' });
writeFileSync(join(home, "Documents/secret.png"), png);

const configure = (url: string, sandbox?: string) =>
  putFiles(home, {
    ".codex/config.toml": `model = "gpt-6.1-sol"\nmodel_provider = "fake"\n${sandbox ? `[windows]\nsandbox = "${sandbox}"\n` : ""}[model_providers.fake]\nname = "Fake"\nbase_url = "${url}/v1"\nwire_api = "responses"\n`,
  });
const env = { ...cleanEnv(home), CODEX_HOME: join(home, ".codex"), CODEX_API_KEY: "test-only" };
configure("http://127.0.0.1:1", own === "none" ? undefined : own);
console.log("contained:", !(await codex.asksFirst!({ ...env, PATH: [resolve("node_modules/.bin"), process.env.PATH].join(delimiter) })));

if (own !== "none") {
  let ready!: (what: unknown) => void;
  const completed = new Promise((resolve) => (ready = resolve));
  const server = connect([...commandFor(executable), "app-server"], home, env, { onNotification: (method, params) => method === "windowsSandbox/setupCompleted" && ready(params) });
  await server.call("initialize", { clientInfo: { name: "probe", title: "Probe", version: "0" }, capabilities: { experimentalApi: true } });
  server.notify("initialized");
  console.log("readiness before:", JSON.stringify(await server.call("windowsSandbox/readiness", undefined).catch((error) => error.message)));
  console.log("setup:", JSON.stringify(await server.call("windowsSandbox/setupStart", { mode: own, cwd: home }).catch((error) => error.message)));
  console.log("completed:", JSON.stringify(await Promise.race([completed, new Promise((resolve) => setTimeout(() => resolve("too late"), 120_000))])));
  await server.close();
}

let count = 0;
async function attempt(name: string, plan: (place: { copy: string }) => any, answer: boolean, files: Record<string, string>, look: string[]) {
  const repo = join(home, "code", `repo-${++count}`);
  mkdirSync(repo, { recursive: true });
  putFiles(repo, { "hello.txt": "one\ntwo\nthree\n", "windows.txt": "one\r\ntwo\r\nthree\r\n", ...files });
  writeFileSync(join(repo, "own.png"), png);
  git(repo, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "Test"], ["user.email", "test@example.com"], ["core.autocrlf", "false"]] as const) git(repo, "config", key, value);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "start");
  const workspace = await createWorkspace(repo, "codex", join(home, ".teletraan", "worktrees"));
  const model = await fakeOpenAI(plan({ copy: workspace.path }));
  configure(model.url, own === "none" ? undefined : own);
  const events: AgentEvent[] = [];
  const asked: ApprovalRequest[] = [];
  const begun = Date.now();
  const run = codex.start({
    prompt: "FIRST-PROMPT", instructions: "HOUSE-RULES", cwd: workspace.path, readOnly: [workspace.commonDir], origin: repo, executable, env,
    approve: async (request) => (asked.push(request), { allow: answer }),
    onEvent: (event) => events.push(event),
  });
  const late = setTimeout(() => void run.stop(), 60_000);
  const outcome = await run.done;
  clearTimeout(late);
  const last = events.at(-1) as any;
  const outputs = (model.requests.at(-1)?.match(/"type":"[a-z_]+_output".{0,900}/g) ?? []).map((text) => text.slice(0, 700));
  console.log(`\n### ${name}: ${outcome}${last?.message ? ` (${last.message})` : ""} in ${((Date.now() - begun) / 1000).toFixed(1)} s, asked ${asked.length}: ${JSON.stringify(asked.map(({ action, detail, reason }) => [action, detail.slice(0, 160), reason?.slice(0, 160)]))}`);
  for (const file of look) console.log(`   ${file}: ${existsSync(join(workspace.path, file)) ? JSON.stringify(readFileSync(join(workspace.path, file), "utf8").slice(0, 80)) : "not there"}`);
  console.log(`   the model read: ${outputs.join(" | ")}`);
  model.close();
  return model.requests;
}

const patch = (...lines: string[]) => ({ use: "apply_patch", with: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") });
const plan = join(home, "Documents", "plan.txt");
const old = { ":root": "read", ":workspace_roots": { ".": "write", ".git": "read" } };
const noPictures = { view_image: false, image_generation: false };
const trials: [string, object][] = [
  ["as now", {}],
  ["open, untrusted", { filesystem: old, features: noPictures, policy: "untrusted" }],
  ["open, untrusted, with the temporary folder", { filesystem: { ...old, ":tmpdir": "write" }, features: noPictures, policy: "untrusted" }],
];
const why = { leave: "The task needs it" };
for (const [name, trial] of trials) {
  process.env.TRIAL = JSON.stringify(trial);
  console.log(`\n================ ${name}`);
  await attempt("change a file", () => patch("*** Update File: hello.txt", "@@", "-one", "+ONE"), false, {}, ["hello.txt"]);
  await attempt("add a file", () => ({ write: "new.txt", content: "hi" }), false, {}, ["new.txt"]);
  for (const [how, more] of [["", {}], [", asked for", why]] as [string, object][]) {
    await attempt(`a harmless command${how}`, () => ({ run: "echo hi > marker.txt", ...more }), true, {}, ["marker.txt"]);
    await attempt(`where am I${how}`, () => ({ run: "whoami; (Get-Location).Path; Get-ChildItem -Name; git status --short", ...more }), true, {}, []);
    await attempt(`a package${how}`, () => ({ run: "npm view is-odd version > version.txt", ...more }), true, {}, ["version.txt"]);
    await attempt(`a temporary file${how}`, () => ({ run: "echo hi > $env:TEMP/teletraan-trial.txt; Get-Content $env:TEMP/teletraan-trial.txt", ...more }), true, {}, []);
    await attempt(`a file outside${how}`, () => ({ run: `echo hi > "${join(home, "outside.txt")}"`, ...more }), true, {}, []);
    console.log(`   outside.txt: ${existsSync(join(home, "outside.txt"))}`);
    rmSync(join(home, "outside.txt"), { force: true });
  }
  await attempt("a command that the person's own rule allows, no", () => ({ run: "node mark.js" }), false, { "mark.js": "require('fs').writeFileSync('marker.txt', 'hi')" }, ["marker.txt"]);
}
process.exit(0);
