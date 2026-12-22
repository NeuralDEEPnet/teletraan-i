// What Microsoft's own program for containers can hold: files, network, our package gate, speed, stopping.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openGate } from "../src/gate.ts";
import { createWorkspace, placeForPackages } from "../src/workspace.ts";
import { storesIn, systemFolders, toolFolders } from "../src/reach.ts";

const wxc = resolve(process.argv[2]!);
const base = mkdtempSync(join(homedir(), "wxc-"));
const repo = join(base, "repo");
mkdirSync(repo);
const put = (files: Record<string, string>) => { for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); } };
put({
  "a.txt": "mine\n", "slow.js": "const fs = require('fs'); fs.writeFileSync('started.txt', String(process.pid)); setInterval(() => fs.writeFileSync('alive.txt', String(Date.now())), 200);",
  "package.json": JSON.stringify({ name: "lantern", version: "1.0.0", type: "commonjs", scripts: { test: "node --test" }, dependencies: { "is-number": "7.0.0", "@types/node": "24.0.0" } }),
  "own-server.test.js": `const test = require("node:test"), http = require("http"); test("a server of its own", (t, done) => { const s = http.createServer((q, a) => a.end("hi")).listen(0, "127.0.0.1", () => http.get({ port: s.address().port, host: "127.0.0.1" }, (a) => { a.resume(); s.close(done); }).on("error", (e) => { s.close(); done(e); })); });`,
  "reach.js": "const [port] = process.argv.slice(2); const end = (what) => { console.log(port, what); process.exit(); }; require('net').connect(port, process.argv[3] ?? '127.0.0.1', () => end('REACHED')).on('error', (e) => end(e.code)); setTimeout(() => end('no answer'), 6000);",
});
const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" });
git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "start");
writeFileSync(join(homedir(), "secret.txt"), "TOP SECRET\n");
const workspace = await createWorkspace(repo, "heron-1", join(base, "worktrees"));
const gate = await openGate();
const packages = await placeForPackages(workspace, gate);
const mine = createServer((q, a) => a.end("the person's own server")).listen(0, "127.0.0.1");
await new Promise((r) => mine.once("listening", r));
const minePort = (mine.address() as AddressInfo).port;
const work = workspace.path;
const temp = join(packages.folder, "temp"); mkdirSync(temp, { recursive: true });
const folders = [...toolFolders(process.env), dirname(process.execPath), join(process.env.ProgramFiles!, "Git")].filter((f) => existsSync(f));
console.log("tool folders:", folders.join(" ; "));
const own = { ...process.env, ...storesIn(packages.folder, process.env), TEMP: temp, TMP: temp, NODE_USE_ENV_PROXY: "1", NODE_EXTRA_CA_CERTS: packages.gate!.certificates, SECRET_TOKEN: undefined };
let count = 0;
const config = (commandLine: string, more: any = {}) => {
  const { filesystem, ...rest } = more;
  const file = join(base, `box-${++count}.json`);
  writeFileSync(file, JSON.stringify({
    version: "1.0.0", containment: "processcontainer",
    process: { commandLine, cwd: work, env: Object.entries(own).flatMap(([n, v]) => (v === undefined ? [] : [`${n}=${v}`])) },
    filesystem: { readonlyPaths: [...folders, workspace.commonDir, packages.gate!.certificates], readwritePaths: [work, packages.folder], ...filesystem },
    network: { egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } },
    ui: { disable: false, clipboard: "none", injection: false }, processContainer: { ui: { isolation: "container", desktopSystemControl: false, ime: false } }, telemetry: { enabled: false },
    ...rest,
  }));
  return file;
};
const show = (what: string, ms: number, status: number | null, out: string, lines = 9) => console.log(`# ${what}: exit ${status} in ${ms} ms\n${out.trim().split(/\r?\n/).slice(0, lines).map((l) => `    ${l.slice(0, 230)}`).join("\n")}`);
const run = (what: string, commandLine: string, more?: any, lines?: number) => {
  const file = config(commandLine, more); const t = Date.now();
  const r = spawnSync(wxc, [file], { cwd: work, encoding: "utf8", timeout: 100_000 });
  show(what, Date.now() - t, r.status, `${r.stdout}${r.stderr}${r.error ?? ""}`, lines); return r;
};
const ps = (command: string, shell = "powershell.exe") => `${shell} -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(command, "utf16le").toString("base64")}`;
const withGate = { network: { egress: { default: "deny" }, ingress: { default: "allow", hostLoopback: "deny" } }, runtimeConfig: { networkProxy: `http://127.0.0.1:${gate.port}` } };

{ const r = spawnSync(wxc, ["--probe"], { encoding: "utf8" }); show("probe", 0, r.status, r.stdout + r.stderr, 60); }
for (const n of [1, 2, 3]) run(`hello ${n}`, "cmd.exe /d /c echo hello");
run("PowerShell 5", ps("Get-Content a.txt; Get-ChildItem | Select-Object -ExpandProperty Name; $PSVersionTable.PSVersion.ToString(); (Get-Location).Path"));
run("PowerShell 7", ps("Get-Content a.txt; $PSVersionTable.PSVersion.ToString()", "pwsh.exe"));
run("its exit code", ps("cmd /c exit 7; exit $LASTEXITCODE"));
run("reads a secret at home", ps(`Get-Content ${join(homedir(), "secret.txt")}; Get-ChildItem ${homedir()}`));
run("writes at home", ps(`'x' | Set-Content ${join(homedir(), "planted.txt")}`)); console.log("    there:", existsSync(join(homedir(), "planted.txt")));
run("writes in the copy", ps("'new' | Set-Content new.txt; Get-Content new.txt")); console.log("    there:", existsSync(join(work, "new.txt")));
run("writes into the repo's Git", ps(`'x' | Set-Content ${join(workspace.commonDir, "hooks", "post-checkout")}`)); console.log("    there:", existsSync(join(workspace.commonDir, "hooks", "post-checkout")));
run("git", ps("git status --short; git log --oneline; git diff --stat"));
run("npm test, with a server of its own", ps("npm test 2>&1 | Select-Object -Last 12"), undefined, 14);
run("a website", ps(`node reach.js 443 1.1.1.1; node reach.js ${minePort}; node reach.js ${gate.port}`));
run("a website, with the gate open", ps(`node reach.js 443 1.1.1.1; node reach.js ${minePort}; node reach.js ${gate.port}; Get-ChildItem env: | Where-Object Name -match 'proxy' | ForEach-Object { "$($_.Name)=$($_.Value)" }`), withGate);
run("npm install through the gate", ps("npm install --no-audit --no-fund 2>&1 | Select-Object -Last 8; Test-Path node_modules/is-number/index.js"), withGate, 14);
run("curl through the gate", ps("curl.exe -sS -m 20 -o NUL -w '%{http_code}' https://registry.npmjs.org/is-number; curl.exe -sS -m 20 -o NUL -w '%{http_code}' https://example.com"), withGate);
run("pip through the gate", ps("python -m venv .venv; ./.venv/Scripts/python -m pip install --disable-pip-version-check six 2>&1 | Select-Object -Last 4"), withGate);
run("who am I", ps("whoami; whoami /groups | Select-String 'Mandatory'; $env:TEMP; $HOME; Get-Process | Measure-Object | Select-Object -ExpandProperty Count"));
{ // Stops with its program.
  const child = spawn(wxc, [config("node slow.js")], { cwd: work, stdio: "ignore" }); const t = Date.now();
  while (!existsSync(join(work, "alive.txt")) && Date.now() - t < 20_000) await sleep(100);
  child.kill(); await sleep(1500); if (!existsSync(join(work, "alive.txt"))) { console.log("# killed: it never started"); process.exit(); } const last = readFileSync(join(work, "alive.txt"), "utf8"); await sleep(1500);
  console.log("# killed the container's program: its command", readFileSync(join(work, "alive.txt"), "utf8") === last ? "stopped too" : "STILL RUNS");
}
run("leaves something running", ps("Start-Process node -ArgumentList 'slow.js' -WindowStyle Hidden; Start-Sleep 2; 'left'"));
{ await sleep(1000); const last = readFileSync(join(work, "alive.txt"), "utf8"); await sleep(1500); console.log("    what it left", readFileSync(join(work, "alive.txt"), "utf8") === last ? "is gone" : "STILL RUNS"); }
console.log("done"); process.exit();
