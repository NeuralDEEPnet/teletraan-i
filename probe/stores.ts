// What downloads packages in a container of Windows 11, with Claude Code: npm, pnpm, both Yarns, Bun, pip, uv, Poetry, Cargo, Go, Ruby, .NET.
import { execFileSync } from "node:child_process"; import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { dirname, join } from "node:path";
import { claude } from "../src/providers/claude.ts"; import { createWorkspace, placeForPackages } from "../src/workspace.ts"; import { openGate } from "../src/gate.ts"; import { anthropic } from "./flex.ts"; import { findExecutable } from "../src/which.ts";
for (const name of Object.keys(process.env)) if (/^(CI|GITHUB_|RUNNER_)/.test(name)) delete process.env[name];
const base = mkdtempSync(join(homedir(), "stores-")); const repo = join(base, "repo"); const only = process.argv.slice(2);
const js = (name: string, more = {}) => JSON.stringify({ name, version: "1.0.0", private: true, dependencies: { "is-number": "7.0.0", "is-odd": "3.0.1" }, ...more });
const files: Record<string, string> = {
  "npm/package.json": js("a", { dependencies: { "is-number": "7.0.0", esbuild: "0.25.0" } }), "pnpm/package.json": js("b"), "yarn1/package.json": js("c"), "yarn4/package.json": js("d", { packageManager: "yarn@4.12.0" }), "yarn4/yarn.lock": "", "bun/package.json": js("e"),
  "cargo/Cargo.toml": '[package]\nname = "lantern"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\nitoa = "1"\n', "cargo/src/main.rs": 'fn main() { println!("{}", itoa::Buffer::new().format(42)); }\n',
  "go/go.mod": "module example.com/lantern\n\ngo 1.21\n\nrequire github.com/google/uuid v1.6.0\n", "go/main.go": 'package main\n\nimport (\n\t"fmt"\n\t"github.com/google/uuid"\n)\n\nfunc main() { fmt.Println(len(uuid.NewString())) }\n',
  "ruby/Gemfile": 'source "https://rubygems.org"\ngem "rainbow"\n', "net/lantern.csproj": '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>', "net/Program.cs": 'System.Console.WriteLine("lit");',
};
for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); }
const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" }); git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "start");
const all: Record<string, string> = {
  npm: "cd npm; npm install --no-audit --no-fund; ./node_modules/.bin/esbuild --version", pnpm: "cd pnpm; pnpm --version; pnpm install; Get-ChildItem node_modules -Name", yarn1: "cd yarn1; yarn --version; yarn install; Get-ChildItem node_modules -Name", yarn4: "cd yarn4; $env:COREPACK_ENABLE_DOWNLOAD_PROMPT='0'; corepack yarn --version; corepack yarn install; Test-Path .pnp.cjs",
  bun: "cd bun; bun --version; bun install; Get-ChildItem node_modules -Name", pip: "python -m venv v; ./v/Scripts/python -m pip install six; ./v/Scripts/python -c 'import six; print(six.__version__)'", uv: "uv --version; uv venv u; uv pip install --python u/Scripts/python.exe six; ./u/Scripts/python -c 'import six; print(six.__version__)'",
  cargo: "cd cargo; cargo run --quiet", go: "cd go; go mod tidy; go run .", ruby: "cd ruby; ruby --version; bundle config set --local path vendor; bundle install; bundle exec ruby -e 'require \"rainbow\"; puts 1'", net: "cd net; dotnet run",
  curl: "curl.exe -sS -m 20 -o x.json -w '%{http_code}' https://registry.npmjs.org/is-number; Invoke-WebRequest https://registry.npmjs.org/is-number -TimeoutSec 20 | Select-Object -ExpandProperty StatusCode", fetch: "node -e \"fetch('https://registry.npmjs.org/is-number').then((a) => console.log(a.status), (e) => console.log(e.cause))\"; node -e \"fetch('https://example.com').then((a) => console.log(a.status), (e) => console.log(e.cause?.message ?? e))\"",
};
const wanted = Object.entries(all).filter(([name]) => only.length === 0 || only.includes(name)); const workspace = await createWorkspace(repo, "heron-1", join(base, "worktrees")); const packages = await placeForPackages(workspace, await openGate()); const home = join(base, ".claude"); mkdirSync(home);
for (const [name, command] of wanted) {
  const out = join(workspace.path, `${name}.txt`); const model = await anthropic(((_: unknown, step: number) => (step === 0 ? { run: `& { ${command} } *> ${out}; "ended $LASTEXITCODE" >> ${out}` } : { say: "done" })) as any); const t = Date.now();
  const agent = claude.start({ prompt: "x", cwd: workspace.path, readOnly: [workspace.commonDir], packages, approve: async ({ detail }) => (console.log("   ASKS:", detail.slice(0, 200)), { allow: false }), onEvent: () => {}, executable: findExecutable("claude", process.env.PATH ?? process.env.Path), env: { ...process.env, ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "t", CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } });
  const how = await agent.done; model.close(); const text = existsSync(out) ? readFileSync(out, "utf8").replaceAll("\0", "").trim() : "nothing"; const clean = text.replace(/\(node:\d+\) \[UNDICI[^\n]*\n\(Use[^\n]*\n/g, ""); console.log(`== ${name}: ${how}, ${((Date.now() - t) / 1000).toFixed(1)} s\n${clean.length > 1500 ? clean.slice(0, 900) + "\n [...]\n" + clean.slice(-500) : clean}`);
}
process.exit();
