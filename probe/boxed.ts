// What everyday commands do inside Codex's container on Windows 11, with our own limits and folders.
import { execFileSync } from "node:child_process"; import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { dirname, join, resolve } from "node:path";
import { codex } from "../src/providers/codex.ts"; import { createWorkspace, placeForPackages } from "../src/workspace.ts"; import { fakeOpenAI } from "../test/fake-models.ts"; import { findExecutable } from "../src/which.ts";
const base = mkdtempSync(join(homedir(), "boxed-")); const repo = join(base, "repo"); mkdirSync(repo, { recursive: true });
const put = (files: Record<string, string>) => { for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); } };
put({
  "package.json": JSON.stringify({ name: "lantern", version: "1.0.0", type: "commonjs", scripts: { test: "node --test" } }),
  "own-server.test.js": `const test = require("node:test"), http = require("http"); test("a server of its own", (t, done) => { const s = http.createServer((q, a) => a.end("hi")).listen(0, "127.0.0.1", () => http.get({ port: s.address().port, host: "127.0.0.1" }, (a) => { a.resume(); s.close(done); }).on("error", (e) => { s.close(); done(e); })); });`,
  "go/go.mod": "module example.com/lantern\n\ngo 1.21\n", "go/main.go": 'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println("lit") }\n', "go/main_test.go": 'package main\n\nimport "testing"\n\nfunc TestLit(t *testing.T) {}\n',
  "rust/Cargo.toml": '[package]\nname = "lantern"\nversion = "0.1.0"\nedition = "2021"\n', "rust/src/main.rs": 'fn main() { println!("lit"); }\n',
  "py/test_lit.py": "import unittest\nclass T(unittest.TestCase):\n    def test_lit(self): self.assertTrue(True)\n",
});
const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" }); git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "start");
const workspace = await createWorkspace(repo, "heron-1", join(base, "worktrees")); const packages = await placeForPackages(workspace);
const executable = findExecutable("codex", resolve("node_modules/.bin")); const codexHome = join(base, ".codex"); mkdirSync(codexHome);
const only = process.argv.slice(2);
const commands: [string, string][] = [
  ["npm test, with a server of its own", "npm test 2>&1 | Select-Object -Last 14"],
  ["go build and test", "cd go; go build -o lantern.exe .; ./lantern.exe; go test ./..."],
  ["cargo build", "cd rust; $t = Get-Date; cargo build --offline *> out.txt; \"$LASTEXITCODE $((Get-Date) - $t)\" >> out.txt; ./target/debug/lantern.exe >> out.txt"],
  ["python tests", "cd py; python -m unittest 2>&1 | Select-Object -Last 4"],
  ["a virtual environment", "cd py; python -m venv .venv; ./.venv/Scripts/python -c \"print('lit')\""],
  ["git", "git status --short | Select-Object -First 5; git log --oneline; git diff --stat"],
  ["git bash", "& 'C:\\Program Files\\Git\\bin\\bash.exe' -c 'ls | head -3; echo in bash'"],
  ["npm online", "npm view lantern version --fetch-retries 0 2>&1 | Select-Object -Last 3"],
  ["dotnet", "dotnet --version"],
  ["where am I", "whoami; $env:TEMP; $env:npm_config_cache; $env:GOCACHE; Test-Path $HOME/.gitconfig; Get-ChildItem $HOME | Select-Object -First 3"],
];
for (const [what, run] of commands.filter(([what]) => only.length === 0 || only.some((word) => what.includes(word)))) {
  const model = await fakeOpenAI({ run }); const t = Date.now();
  writeFileSync(join(codexHome, "config.toml"), `model = "gpt-6.1-sol"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${model.url}/v1"\nwire_api = "responses"\n`);
  const agent = codex.start({ prompt: "x", cwd: workspace.path, readOnly: [workspace.commonDir], packages, approve: async ({ detail }) => (console.log("   ASKS:", detail.slice(0, 200)), { allow: false }), onEvent: () => {}, executable, env: { ...process.env, CODEX_HOME: codexHome, CODEX_API_KEY: "test-only" } });
  const outcome = await agent.done; const said = model.requests.at(-1)?.match(/"type":"[a-z_]+_output".{0,3000}/g)?.at(-1) ?? "nothing";
  console.log(`== ${what}: ${outcome}, ${((Date.now() - t) / 1000).toFixed(1)} s\n${said.replace(/\\r?\\n/g, "\n").replace(/\\r/g, "").slice(0, 1600)}`);
  if (what.includes("cargo")) { const { existsSync, readFileSync } = await import("node:fs"); console.log("   its own log:", existsSync(join(workspace.path, "rust/out.txt")) ? readFileSync(join(workspace.path, "rust/out.txt"), "utf8").slice(-600) : "none"); }
  await model.close();
}
process.exit();
