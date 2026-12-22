// Downloads for a container with a closed network, through its own standard input and output.
import { execFile, execFileSync } from "node:child_process"; import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { dirname, join, resolve } from "node:path"; import { promisify } from "node:util";
import { containerProgram } from "../src/container.ts"; import { openGate, trustNames } from "../src/gate.ts"; import { createWorkspace, placeForPackages } from "../src/workspace.ts"; import { commandEnv, storesIn, systemFolders, toolFolders } from "../src/reach.ts";
const base = mkdtempSync(join(homedir(), "through-")); const repo = join(base, "repo"); mkdirSync(repo);
writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "lantern", version: "1.0.0", type: "commonjs", scripts: { test: "node --test" }, dependencies: { "is-number": "7.0.0", express: "4.21.2", "@types/node": "24.0.0", esbuild: "0.25.0" } }));
writeFileSync(join(repo, "a.test.js"), `const test = require("node:test"), http = require("http"); test("a server of its own", (t, done) => { const s = http.createServer((q, a) => a.end("hi")).listen(0, "127.0.0.1", () => http.get({ port: s.address().port, host: "127.0.0.1" }, (a) => { a.resume(); s.close(); done(); })); }); test("express is there", () => { require("express"); });`);
writeFileSync(join(repo, "name.js"), `require("dns").lookup("registry.npmjs.org", (e, a) => console.log("looks up a name:", e ? e.code : "FOUND " + a)); require("dns").resolve("example.com", (e, a) => console.log("asks a name server:", e ? e.code : "FOUND " + a));`);
const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" }); git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "start");
const workspace = await createWorkspace(repo, "heron-1", join(base, "worktrees")); const gate = await openGate(); const packages = await placeForPackages(workspace, gate);
const tunnel = resolve("probe/tunnel.ts"); const node = process.execPath; const shell = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"); const notes = join(base, "notes"); mkdirSync(notes);
const certificates = (packages as any).gate?.certificates as string; const env = commandEnv({ ...process.env, ...storesIn(packages.folder, process.env), ...Object.fromEntries(trustNames.map((n) => [n, certificates])), NODE_USE_ENV_PROXY: "1" });
let n = 0;
async function run(what: string, command: string, seconds = 60) {
  const name = join(notes, String(++n)); writeFileSync(`${name}.ps1`, `\uFEFF$ProgressPreference = 'SilentlyContinue'\n${command}\nexit $LASTEXITCODE\n`);
  writeFileSync(`${name}.json`, JSON.stringify({ version: "1.0.0", containment: "processcontainer", process: { commandLine: `"${node}" "${tunnel}" inside "${shell}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${name}.ps1"`, cwd: workspace.path, env: Object.entries(env).map(([k, v]) => `${k}=${v}`) },
    filesystem: { readonlyPaths: [...systemFolders(process.env), ...toolFolders(process.env), workspace.commonDir, certificates, dirname(node), tunnel, `${name}.ps1`].filter(Boolean), readwritePaths: [workspace.path, packages.folder] }, network: { egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } }, ui: { disable: false, clipboard: "none", injection: false }, processContainer: { ui: { isolation: "container", desktopSystemControl: false, ime: false } } }));
  const t = Date.now(); const r = await promisify(execFile)(node, [tunnel, "outside", String(gate.port), containerProgram, `${name}.json`], { maxBuffer: 1 << 28, timeout: seconds * 1000 }).catch((e) => e);
  console.log(`== ${what}: exit ${r.code ?? 0}${r.killed ? " KILLED" : ""}, ${Date.now() - t} ms\n   out ${r.stdout.length}: ${r.stdout.trim().slice(-700)}\n   err: ${r.stderr.trim().slice(-500)}`);
}
await run("hello", "'hello'; [Console]::Error.WriteLine('oops'); cmd /c exit 7"); await run("hello again", "'hello'"); await run("much", "'x' * 20000000"); await run("names", "node name.js");
await run("npm install", "npm install --no-audit --no-fund 2>&1 | Select-Object -Last 4; npm test 2>&1 | Select-Object -Last 9", 100);
await run("curl", "curl.exe -sS -m 20 -o NUL -w '%{http_code}' https://registry.npmjs.org/is-number; curl.exe -sS -m 20 https://example.com");
await run("pip", "python -m pip download --no-deps -d wheels six 2>&1 | Select-Object -Last 3; Get-ChildItem wheels | Select-Object -ExpandProperty Name", 60);
console.log("program:", containerProgram); process.exit();
