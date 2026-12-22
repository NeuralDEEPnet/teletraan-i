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
put({ "u.txt": "müde ✓\n",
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
  const r = spawnSync(wxc, [file], { cwd: work, encoding: "utf8", timeout: 60_000 });
  show(what, Date.now() - t, r.status, `${r.stdout}${r.stderr}${r.error ?? ""}`, lines); return r;
};
const quietly = "$ProgressPreference='SilentlyContinue'; ";
const ps = (text: string, shell = "powershell.exe", command = quietly + text) => `${shell} -NoProfile -NonInteractive -OutputFormat Text -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(command, "utf16le").toString("base64")}`;
const withGate = { network: { egress: { default: "deny" }, ingress: { default: "allow", hostLoopback: "allow" } }, runtimeConfig: { networkProxy: `http://127.0.0.1:${gate.port}` } };


const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address ?? "none";
let visits = 0; const everywhere = createServer((q, a) => { visits++; a.end("hi"); }).listen(0, "0.0.0.0"); await new Promise((r) => everywhere.once("listening", r)); const lanPort = (everywhere.address() as AddressInfo).port;
pipeServer((s) => s.end("hello from the pipe")).listen("\\\\.\\pipe\\teletraan-test");
spawnSync("cmdkey", ["/generic:teletraan-test", "/user:me", "/pass:TOPSECRET"]);
const six = createServer((q, a) => a.end("hi")).listen(0, "::1"); await new Promise((r) => { six.once("listening", r); six.once("error", r); }); const sixPort = (six.address() as AddressInfo | null)?.port ?? 1;
const reach = `node reach.js ${gate.port}; node reach.js 443 1.1.1.1; node reach.js ${minePort}; node reach.js ${minePort} localhost; node reach.js ${sixPort} ::1; node reach.js ${lanPort} ${lan}; node reach.js ${lanPort}; node reach.js 445; node reach.js 445 ${lan}`;
run("where it can connect", ps(reach), withGate, 14);
run("by UDP", ps(`node -e "const s=require('dgram').createSocket('udp4'); s.on('message',()=>{console.log('UDP ANSWER');process.exit()}); const q=Buffer.from('abcd01000001000000000000076578616d706c6503636f6d0000010001','hex'); s.send(q,53,'1.1.1.1',e=>console.log('sent',e&&e.code)); setTimeout(()=>{console.log('no answer');process.exit()},4000)"`), withGate, 4);
run("npm install", ps("npm install --no-audit --no-fund 2>&1 | Select-Object -Last 8; Test-Path node_modules/is-number/index.js"), withGate, 14);
run("npm by itself afterwards", ps("node -p \"require('is-number')(5)\"; npm test 2>&1 | Select-Object -Last 9 | Select-Object -First 4"), withGate, 8);
run("curl", ps("curl.exe -sS -m 20 -o NUL -w '%{http_code} ' https://registry.npmjs.org/is-number; curl.exe -sS -m 20 -o NUL -w '%{http_code}' https://example.com"), withGate);
run("pip", ps("python -m venv .venv; ./.venv/Scripts/python -m pip install --disable-pip-version-check six 2>&1 | Select-Object -Last 4"), withGate);
run("PowerShell's own download", ps("(Invoke-WebRequest https://registry.npmjs.org/is-number -UseBasicParsing).StatusCode"), withGate, 4);
run("PowerShell 7's own download", ps("(Invoke-WebRequest https://registry.npmjs.org/is-number).StatusCode", "pwsh.exe"), withGate, 4);
run("go", ps("mkdir g | Out-Null; cd g; go mod init example.com/x 2>&1 | Out-Null; go get github.com/google/uuid 2>&1 | Select-Object -Last 3"), withGate, 5);
run("names", ps("try { [System.Net.Dns]::GetHostAddresses('example.com')[0].ToString() } catch { 'no: ' + $_.Exception.InnerException.Message }"), withGate, 4);
run("special letters", ps("'grüße ✓'; Get-Content u.txt -Encoding utf8"), withGate, 4);
{ // Can the person open a page that an agent serves?
  const child = spawn(wxc, [config(`node -e "require('http').createServer((q,a)=>a.end('the agent says hi')).listen(45871,'127.0.0.1')"`, withGate)], { stdio: "ignore" }); await sleep(3000);
  console.log("# the person opens the agent's page:", await fetch("http://127.0.0.1:45871/").then((r) => r.text(), (e) => `no, ${e.cause?.code}`)); child.kill();
}
console.log("done"); process.exit();
