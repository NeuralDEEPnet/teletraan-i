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
const gateName = `Teletraan.Gate.${process.env.GATE_LOOPBACK}`;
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
  const r = spawnSync(wxc, [file], { cwd: work, encoding: "utf8", timeout: 40_000 });
  show(what, Date.now() - t, r.status, `${r.stdout}${r.stderr}${r.error ?? ""}`, lines); return r;
};
const quietly = "$ProgressPreference='SilentlyContinue'; ";
const ps = (text: string, shell = "powershell.exe", command = quietly + text) => `${shell} -NoProfile -NonInteractive -OutputFormat Text -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(command, "utf16le").toString("base64")}`;
const withGate = { network: { egress: { default: "deny" }, ingress: { default: "allow", hostLoopback: "deny" } }, processContainer: { ui: { isolation: "container", desktopSystemControl: false, ime: false }, network: { allowedProxyPeer: gateName } }, runtimeConfig: { networkProxy: `http://127.0.0.1:${gate.port}` } };



setTimeout(() => { console.log("too long"); process.exit(1); }, 200_000).unref();
const names = () => spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-ChildItem 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Mappings' | ForEach-Object { $p = Get-ItemProperty $_.PSPath; \"$($_.PSChildName) = $($p.Moniker)\" } | Select-String -NotMatch 'microsoft|windows'"], { encoding: "utf8" });
console.log("names on this computer:\n" + names().stdout.trim().slice(0, 1500));
const who = spawnSync(wxc, [(() => { const f = join(base, "who.json"); const g = JSON.parse(readFileSync(gateFile, "utf8")); g.process.commandLine = "whoami.exe /all"; writeFileSync(f, JSON.stringify(g)); return f; })()], { encoding: "utf8" });
console.log("who the gate is:\n" + who.stdout.split(/\r?\n/).filter((l) => /S-1-15|Mandatory|AppContainer|capab|Package/i.test(l)).slice(0, 14).map((l) => l.slice(0, 160)).join("\n"));
const sids = [...new Set(who.stdout.match(/S-1-15-2-[\d-]+/g) ?? [])]; console.log("its ids:", sids.join(" "));
const monikers = [...new Set((names().stdout.match(/= (.+)/g) ?? []).map((l) => l.slice(2).trim()))];
for (const peer of [...new Set([gateName, gateName.toLowerCase(), ...sids, ...monikers.filter((m) => /teletraan|mxc|wxc|cli/i.test(m))])].slice(0, 8)) {
  const r = { ...withGate, processContainer: { ui: { isolation: "container", desktopSystemControl: false, ime: false }, network: { allowedProxyPeer: peer } } };
  run(`peer ${peer}`, `node reach.js ${gate.port}`, r, 3);
}
const mineOnly = { network: { egress: { default: "deny" }, ingress: { default: "allow", hostLoopback: "allow" } }, runtimeConfig: withGate.runtimeConfig };
run("everything on this computer is open", ps(`node reach.js ${gate.port}; node reach.js ${minePort}`), mineOnly, 3);
gateBox.kill(); console.log("done"); process.exit();
