// What pnpm and the gate say to each other on Windows.
import { execFileSync, spawn } from "node:child_process"; import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { join } from "node:path";
import { trustNames } from "../src/gate.ts"; import { storesIn } from "../src/reach.ts";
const base = mkdtempSync(join(homedir(), "wait-")); const pnpm = join(execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["root", "-g"], { encoding: "utf8", shell: true }).trim(), "pnpm/bin/pnpm.cjs");
let said = ""; const g = spawn(process.execPath, ["probe/onlygate.ts"], { env: { ...process.env, NODE_DEBUG: "net,tls,http,https" }, stdio: ["ignore", "pipe", "pipe"] }); const t0 = Date.now(); const lines: string[] = []; g.stderr.on("data", (d) => String(d).split("\n").forEach((l) => l.trim() && lines.push(`${Date.now() - t0} G ${l}`)));
const { port, certificates } = JSON.parse(await new Promise<string>((ok) => g.stdout.once("data", (d) => ok(String(d))))); const from = lines.length;
mkdirSync(join(base, "copy")); writeFileSync(join(base, "copy/package.json"), JSON.stringify({ name: "a", version: "1.0.0", dependencies: { "is-odd": "3.0.1" } }));
const child = spawn(process.execPath, [pnpm, "install"], { cwd: join(base, "copy"), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...storesIn(join(base, "store"), process.env), ...Object.fromEntries(trustNames.map((n) => [n, certificates])), HTTP_PROXY: `http://127.0.0.1:${port}`, HTTPS_PROXY: `http://127.0.0.1:${port}`, NODE_DEBUG: "net,tls,http,https" } });
for (const s of [child.stdout, child.stderr]) s.on("data", (d) => String(d).split("\n").forEach((l) => l.trim() && lines.push(`${Date.now() - t0}   P ${l}`)));
await Promise.race([new Promise((ok) => child.on("close", ok)), new Promise((ok) => setTimeout(ok, 14000))]);
const shown = lines.slice(from).map((l) => l.replace(/^(\d+ +[GP]) (\w+) \d+: /, "$1 $2 ").slice(0, 170)).filter((l) => !/_read|onread|readStart|NET .*pipe|bind to|afterConnect|clearTimeout/i.test(l)); console.log(shown.length, "lines"); console.log(shown.slice(0, 170).join("\n"));
process.exit();
