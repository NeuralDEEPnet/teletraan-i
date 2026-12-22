import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs"; import { execFileSync } from "node:child_process"; import { homedir } from "node:os"; import { join, resolve } from "node:path";
import { claude } from "../src/providers/claude.ts"; import { codex } from "../src/providers/codex.ts"; import { createWorkspace, placeForPackages } from "../src/workspace.ts"; import { openGate } from "../src/gate.ts"; import { fakeAnthropic, fakeOpenAI } from "../test/fake-models.ts"; import { findExecutable } from "../src/which.ts";
const tool = process.env.TOOL; const provider = tool === "claude" ? claude : codex; const base = mkdtempSync(join(homedir(), "drive-")); const repo = join(base, "repo"); mkdirSync(repo);
const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" }); git("init", "-q", "-b", "main"); git("commit", "-q", "--allow-empty", "-m", "start");
console.log("asks first:", await provider.asksFirst!({ ...process.env, PATH: `${resolve("node_modules/.bin")};${process.env.PATH ?? process.env.Path}` }));
for (const readOnly of [["V:\\"], ["V:\\shop", "V:\\top.txt"], []]) {
  const workspace = await createWorkspace(repo, `heron-${readOnly.length}`, join(base, "worktrees")); const packages = await placeForPackages(workspace, await openGate()); const out = join(workspace.path, "out.txt"); const home = join(base, ".home"); mkdirSync(home, { recursive: true });
  const command = `& { Get-ChildItem V:\\ -Name; Get-Content V:\\top.txt; Get-Content V:\\shop\\a.txt; Copy-Item V:\\shop .\\shop -Recurse; Get-ChildItem . -Recurse -Name; Set-Content V:\\shop\\evil.txt x } *> out.txt; "ended" >> out.txt`;
  const model = await (tool === "claude" ? fakeAnthropic : fakeOpenAI)({ run: command });
  if (tool === "codex") writeFileSync(join(home, "config.toml"), `model = "gpt-6.1-sol"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${model.url}/v1"\nwire_api = "responses"\n`);
  const started = Date.now();
  const how = await provider.start({ prompt: "x", cwd: workspace.path, readOnly: [workspace.commonDir, ...readOnly], packages, approve: async ({ detail }) => (console.log("   ASKS:", detail.slice(0, 200)), { allow: false }), onEvent: (event) => event.type === "finished" && console.log(event), executable: tool === "codex" ? findExecutable("codex", resolve("node_modules/.bin")) : findExecutable("claude", process.env.PATH ?? process.env.Path), env: { ...process.env, CODEX_HOME: home, CODEX_API_KEY: "t", ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "t", CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } }).done;
  model.close(); console.log(`== may read ${JSON.stringify(readOnly)}: ${how}, ${Date.now() - started} ms\n${existsSync(out) ? readFileSync(out, "utf8").replaceAll("\0", "").slice(0, 2500) : "nothing"}\nplanted there: ${existsSync("V:\\shop\\evil.txt")}`);
}
process.exit(0);
