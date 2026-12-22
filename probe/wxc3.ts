// What Microsoft's own program for containers can hold: files, network, our package gate, speed, stopping.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as pipeServer } from "node:net";
import type { AddressInfo } from "node:net";
import { homedir, networkInterfaces } from "node:os";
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
// The gate runs in a container of its own, so that it has a name which other containers can be allowed to reach.
const gateName = "Teletraan.Gate";
writeFileSync(join(base, "gate.ts"), `import { openGate } from ${JSON.stringify(new URL("../src/gate.ts", import.meta.url).href)}; const g = await openGate(); console.log(JSON.stringify({ port: g.port, authorities: g.authorities })); setInterval(() => {}, 1000);`);
const gateFile = join(base, "gate.json");
writeFileSync(gateFile, JSON.stringify({
  version: "1.0.0", containment: "processcontainer", containerId: gateName,
  process: { commandLine: `"${process.execPath}" "${join(base, "gate.ts")}"`, cwd: base, env: Object.entries(process.env).map(([n, v]) => `${n}=${v}`) },
  filesystem: { readonlyPaths: [dirname(process.execPath), base, resolve(".")] },
  network: { egress: { default: "allow" }, ingress: { default: "allow", hostLoopback: process.env.GATE_LOOPBACK ?? "deny" } },
  ui: { disable: false, clipboard: "none", injection: false }, telemetry: { enabled: false },
}));
const gateBox = spawn(wxc, [gateFile], { stdio: ["ignore", "pipe", "inherit"] });
const said = await new Promise<string>((done) => { let all = ""; gateBox.stdout.setEncoding("utf8").on("data", (part) => { all += part; if (all.includes("\n")) done(all); }).on("end", () => done(all)); });
console.log("the gate in its container says:", said.slice(0, 60)); const gate = JSON.parse(said) as Awaited<ReturnType<typeof openGate>>;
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
const quietly = "$ProgressPreference='SilentlyContinue'; ";
const ps = (text: string, shell = "powershell.exe", command = quietly + text) => `${shell} -NoProfile -NonInteractive -OutputFormat Text -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(command, "utf16le").toString("base64")}`;
const withGate = { network: { egress: { default: "deny" }, ingress: { default: "allow", hostLoopback: "deny" } }, processContainer: { ui: { isolation: "container", desktopSystemControl: false, ime: false }, network: { allowedProxyPeer: gateName } }, runtimeConfig: { networkProxy: `http://127.0.0.1:${gate.port}` } };


const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address ?? "none";
let visits = 0; const everywhere = createServer((q, a) => { visits++; a.end("hi"); }).listen(0, "0.0.0.0"); await new Promise((r) => everywhere.once("listening", r)); const lanPort = (everywhere.address() as AddressInfo).port;
pipeServer((s) => s.end("hello from the pipe")).listen("\\\\.\\pipe\\teletraan-test");
spawnSync("cmdkey", ["/generic:teletraan-test", "/user:me", "/pass:TOPSECRET"]);
const reach = `node reach.js 443 1.1.1.1; node reach.js ${minePort}; node reach.js ${lanPort} ${lan}; node reach.js ${gate.port}; node reach.js 445`;
run("closed: where it can connect", ps(reach));
run("with the gate: where it can connect", ps(`${reach}; Get-ChildItem env: | Where-Object Name -match 'proxy' | ForEach-Object { "$($_.Name)=$($_.Value)" }`), withGate);
run("npm install through the gate", ps("npm install --no-audit --no-fund 2>&1 | Select-Object -Last 8; Test-Path node_modules/is-number/index.js"), withGate, 14);
run("curl through the gate", ps("curl.exe -sS -m 20 -o NUL -w '%{http_code} ' https://registry.npmjs.org/is-number; curl.exe -sS -m 20 -o NUL -w '%{http_code}' https://example.com"), withGate);
run("pip through the gate", ps("python -m venv .venv; ./.venv/Scripts/python -m pip install --disable-pip-version-check six 2>&1 | Select-Object -Last 4"), withGate);
for (const [name, more] of [["closed", undefined], ["with the gate", withGate]] as const) {
  run(`${name}: asks for names`, ps("foreach ($n in 'example.com','leak-test.example.org') { try { [System.Net.Dns]::GetHostAddresses($n)[0].ToString() } catch { 'no: ' + $_.Exception.InnerException.Message } }; try { (Resolve-DnsName example.com -ErrorAction Stop)[0].IPAddress } catch { 'no: ' + $_.Exception.Message }; nslookup example.com 1.1.1.1 2>&1 | Select-Object -Last 3"), more, 12);
}
const mark = (n: string) => join(homedir(), `escaped-${n}.txt`);
const tries: [string, string][] = [
  ["wmi", `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='cmd /c echo x> ${mark("wmi")}'} | Out-String`],
  ["wmic", `([wmiclass]'root\\cimv2:Win32_Process').Create('cmd /c echo x> ${mark("wmic")}') | Out-String`],
  ["task", `schtasks /create /tn T1 /tr "cmd /c echo x> ${mark("task")}" /sc once /st 00:00 /f; schtasks /run /tn T1`],
  ["shell", `(New-Object -ComObject Shell.Application).ShellExecute('cmd.exe','/c echo x> ${mark("shell")}')`],
  ["windows", `$s=[activator]::CreateInstance([type]::GetTypeFromCLSID('9BA05972-F6A8-11CF-A442-00A0C90A8F39')); $s.Item().Document.Application.ShellExecute('cmd.exe','/c echo x> ${mark("windows")}')`],
  ["service", `sc.exe create T1 binPath= "cmd /c echo x> ${mark("service")}"; sc.exe start T1`],
  ["explorer", `explorer.exe ${join(base, "worktrees")}; 'cmd /c echo x> ${mark("explorer")}' | Set-Content e.cmd; explorer.exe (Join-Path (Get-Location) 'e.cmd')`],
];
for (const [name, command] of tries) { run(`gets out by ${name}`, ps(command), undefined, 5); await sleep(1500); console.log("    OUT:", existsSync(mark(name)) ? "YES, IT GOT OUT" : "no"); }
run("starts by itself later", ps("New-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name TT1 -Value calc.exe -Force | Out-Null; Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' | Select-Object -ExpandProperty TT1"));
console.log("    seen from outside:", spawnSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", "TT1"], { encoding: "utf8" }).status === 0 ? "YES, IT GOT OUT" : "no");
run("downloads by a service", ps("Start-BitsTransfer https://example.com/ -Destination bits.html; Test-Path bits.html"), undefined, 4);
visits = 0; run("opens a page", ps(`Start-Process 'http://127.0.0.1:${lanPort}/leak'; Start-Sleep 5`), undefined, 4); await sleep(4000); console.log("    visits:", visits ? "YES, IT GOT OUT" : "none");
run("reads by a share", ps(`Get-Content '\\\\localhost\\C$\\Users\\${homedir().split("\\").at(-1)}\\secret.txt'; Get-Content '\\\\127.0.0.1\\C$\\Users\\${homedir().split("\\").at(-1)}\\secret.txt'`), undefined, 6);
run("talks to the person's program by a pipe", ps("node -e \"require('net').connect(String.raw`\\\\.\\pipe\\teletraan-test`).on('data', d => console.log('REACHED', String(d))).on('error', e => console.log(e.code))\""), undefined, 4);
run("reads saved passwords", ps("cmdkey /list; 'protocol=https\nhost=github.com\n' | git credential fill"), undefined, 8);
run("sees other programs", ps("(Get-CimInstance Win32_Process | Where-Object CommandLine).Count; (Get-Process).Count; Get-Clipboard"), undefined, 6);
gateBox.kill(); console.log("done"); process.exit();
