// How long commands take in a container, with each PowerShell, and with a place where it can keep what it found out.
import { spawnSync } from "node:child_process"; import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { join } from "node:path";
import { contain } from "../src/container.ts"; import { toolFolders, systemFolders, agentEnv, commandEnv } from "../src/reach.ts";
const base = mkdtempSync(join(homedir(), "speed-")); const path = process.env.Path ?? process.env.PATH ?? "";
const commands: Record<string, string> = { "1+1": "1+1", "Get-ChildItem": "Get-ChildItem | Select-Object -First 1", "npm --version": "npm --version", "git --version": "git --version", "write and read": "Set-Content a.txt hi; Get-Content a.txt; Get-FileHash a.txt | Out-Null" };
for (const shell of ["7", "5.1"]) for (const keeps of [false, true]) {
  const place = join(base, `${shell}-${keeps}`); const cwd = join(place, "copy"), packages = join(place, "packages"); mkdirSync(cwd, { recursive: true }); mkdirSync(packages); writeFileSync(join(cwd, "x.txt"), "x");
  const Path = shell === "7" ? path : path.split(";").filter((p) => !/PowerShell\\7/i.test(p)).join(";"); const env = { ...process.env, PATH: undefined, Path }; delete (env as any).PATH; const read = [...toolFolders(env), ...systemFolders(env)];
  const inside = { ...commandEnv(agentEnv(env, /^$/)), LOCALAPPDATA: packages, TEMP: packages, TMP: packages, ...(keeps && { PSModuleAnalysisCachePath: join(packages, "powershell-modules") }) };
  for (const [name, command] of Object.entries(commands)) {
    const took: number[] = []; let last = "";
    for (let i = 0; i < 3; i++) { const line = await contain(command, { cwd, read, write: [cwd, packages], env: inside, notes: join(place, "notes"), gate: 9 }); const t = Date.now(); const r = spawnSync(join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", line], { encoding: "utf8", timeout: 60000 }); took.push(Date.now() - t); last = `${r.status} ${(r.stdout + r.stderr).trim().replace(/\s+/g, " ").slice(0, 60)}`; }
    console.log(`PowerShell ${shell}${keeps ? ", keeps its list" : ""}: ${name}: ${took.join(", ")} ms | ${last}`);
  }
  console.log("   kept:", readdirSync(packages).join(", "));
}
process.exit();
