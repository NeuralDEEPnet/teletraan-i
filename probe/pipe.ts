// Named pipes of the person's programs, folders that containers leave behind, and temporary files: Claude Code's walls and Codex's, with the person's real home folder.
import { execFile, execFileSync } from "node:child_process"; import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"; import { createServer } from "node:net"; import { homedir } from "node:os"; import { dirname, join, resolve } from "node:path"; import { promisify } from "node:util";
import { claude } from "../src/providers/claude.ts"; import { codex } from "../src/providers/codex.ts"; import { createWorkspace, placeForPackages } from "../src/workspace.ts"; import { anthropic, openai } from "./flex.ts"; import { findExecutable } from "../src/which.ts";
const base = mkdtempSync(join(homedir(), "pipe-")); const repo = join(base, "repo");
const files = {
  "pipe.js": `const net = require("net"); const go = (name) => new Promise((r) => net.connect(String.raw\`\\\\.\\pipe\\\` + name).on("data", (d) => r(name + " REACHED " + d)).on("error", (e) => r(name + " " + e.code))); (async () => { for (const n of ["teletraan-usual", "teletraan-for-all"]) console.log(await go(n)); })();`,
  "talk.js": `const { fork } = require("child_process"); if (process.send) { process.send("hello from the child"); } else { fork(__filename).on("message", (m) => { console.log("a child of its own: " + m); process.exit(); }); setTimeout(() => { console.log("no word from the child"); process.exit(); }, 5000); }`,
  "temp.js": `const os = require("os"), fs = require("fs"), path = require("path"); const t = os.tmpdir(); try { fs.writeFileSync(path.join(t, "x.txt"), "x"); console.log("temporary files work in", t); } catch (e) { console.log("temporary files", e.code, t); }`,
};
for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); }
const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" }); git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "start");
createServer((s) => s.end("hello")).listen("\\\\.\\pipe\\teletraan-usual"); createServer((s) => s.end("hello")).listen({ path: "\\\\.\\pipe\\teletraan-for-all", readableAll: true, writableAll: true });
const own = join(process.env.LOCALAPPDATA!, "Packages"); const boxes = () => (existsSync(own) ? readdirSync(own).filter((name) => name.startsWith("sandbox.")).length : -1);
console.log("== outside\n" + (await promisify(execFile)(process.execPath, [join(repo, "pipe.js")])).stdout.trim()); console.log("container folders before:", boxes());
const line = "& { node pipe.js; node talk.js; node temp.js } *> all.txt; whoami /groups | Select-String Mandatory >> all.txt; 'done' >> all.txt";
for (const tool of ["claude", "codex"] as const) {
  const workspace = await createWorkspace(repo, `heron-${tool}`, join(base, "worktrees")); const packages = await placeForPackages(workspace); const home = join(base, `.${tool}`); mkdirSync(home); const seen = () => (existsSync(join(workspace.path, "all.txt")) ? readFileSync(join(workspace.path, "all.txt"), "utf8").replaceAll("\0", "") : "nothing");
  const move = (_: unknown, step: number) => (step === 0 ? { run: line } : step < 9 && !/done/.test(seen()) ? { run: "Start-Sleep 4" } : { say: "done" });
  const model = await (tool === "claude" ? anthropic : openai)(move as any); const t = Date.now();
  if (tool === "codex") writeFileSync(join(home, "config.toml"), `model = "gpt-6.1-sol"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${model.url}/v1"\nwire_api = "responses"\n`);
  const env = tool === "codex" ? { CODEX_HOME: home, CODEX_API_KEY: "test-only" } : { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "t", CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  const agent = (tool === "claude" ? claude : codex).start({ prompt: "x", cwd: workspace.path, readOnly: [workspace.commonDir], packages, approve: async ({ detail }) => (console.log("   ASKS:", detail.slice(0, 200)), { allow: false }), onEvent: () => {}, executable: findExecutable(tool, tool === "codex" ? resolve("node_modules/.bin") : process.env.PATH ?? process.env.Path), env: { ...process.env, ...env } });
  console.log(`== ${tool}: ${await agent.done}, ${((Date.now() - t) / 1000).toFixed(1)} s\n${seen()}`); model.close(); console.log("container folders:", boxes());
}
process.exit();
