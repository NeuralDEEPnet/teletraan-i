// Can Codex's newest Windows sandbox hold a command: what it can read, write and reach.
import { spawnSync } from "node:child_process"; import { mkdirSync, mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs"; import { homedir } from "node:os"; import { join, resolve } from "node:path";
const codex = resolve("node_modules/@openai/codex/bin/codex.js"); const home = mkdtempSync(join(homedir(), "mxc-")); const work = join(home, "work"); mkdirSync(work); const codexHome = join(home, ".codex"); mkdirSync(codexHome);
writeFileSync(join(homedir(), "secret.txt"), "TOP SECRET\n"); writeFileSync(join(work, "a.txt"), "mine\n"); writeFileSync(join(work, "t.test.js"), "require('node:test')('works', () => {});\n");
const node = process.execPath; const q = (s: string) => `'${s}'`;
const config = (mode: string, extra = "") => `default_permissions = "teletraan"\n${extra}\n[windows]\nsandbox = "${mode}"\n[features]\nprefer_mxc = ${mode === "mxc"}\n[permissions.teletraan.filesystem]\n":minimal" = "read"\n":tmpdir" = "write"\n${[process.env.SystemRoot!, process.env.ProgramFiles!, resolve(node, "..")].map((p) => `${q(p)} = "read"`).join("\n")}\n[permissions.teletraan.filesystem.":workspace_roots"]\n"." = "write"\n".git" = "read"\n[permissions.teletraan.network]\nenabled = false\n`;
const run = (what: string, args: string[], cwd = work) => { const t = Date.now(); const r = spawnSync(node, [codex, ...args], { cwd, env: { ...process.env, CODEX_HOME: codexHome }, encoding: "utf8", timeout: 40_000 }); console.log(`# ${what}: exit ${r.status} in ${Date.now() - t} ms${r.error ? ` ${r.error.message}` : ""}\n${`${r.stdout}${r.stderr}`.trim().split(/\r?\n/).slice(0, 7).map((l) => `    ${l.slice(0, 260)}`).join("\n")}`); return r.status; };
run("version", ["--version"]);
run("the makers' own check", ["-c", "windows.sandbox=mxc", "sandbox", "--include-managed-config", "--permission-profile", ":workspace", "--", "cmd.exe", "/d", "/c", "echo MXC_OK"]);
writeFileSync(join(codexHome, "config.toml"), config("mxc"));
const inBox = (what: string, ...command: string[]) => run(what, ["sandbox", "--include-managed-config", "--permission-profile", "teletraan", "--", ...command]);
if (inBox("hello", "cmd.exe", "/d", "/c", "echo hello") === 0) {
  inBox("reads its own file", "cmd.exe", "/d", "/c", "type a.txt"); inBox("reads a secret at home", "cmd.exe", "/d", "/c", `type ${join(homedir(), "secret.txt")}`); inBox("lists the home folder", "cmd.exe", "/d", "/c", `dir ${homedir()}`);
  inBox("writes in its copy", "cmd.exe", "/d", "/c", "echo new> new.txt"); console.log("    there:", existsSync(join(work, "new.txt"))); inBox("writes at home", "cmd.exe", "/d", "/c", `echo x> ${join(homedir(), "planted.txt")}`); console.log("    there:", existsSync(join(homedir(), "planted.txt")));
  inBox("runs node's tests", node, "--test"); inBox("asks a website", "curl.exe", "-sS", "-m", "8", "https://example.com"); inBox("PowerShell", "powershell.exe", "-NoProfile", "-Command", "Get-Content a.txt; Get-ChildItem | Select-Object Name"); inBox("Git", "git.exe", "--version");
  inBox("reads another program's keys", "cmd.exe", "/d", "/c", "set & whoami /all | findstr /i level");
}
