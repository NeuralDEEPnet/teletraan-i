// Why pnpm takes a minute to end on Windows: straight, through the gate, and through the tunnel, all without a container.
import { spawn } from "node:child_process"; import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { join, resolve } from "node:path";
import { openGate, trustNames } from "../src/gate.ts"; import { storesIn } from "../src/reach.ts";
const gate = await openGate(); const base = mkdtempSync(join(homedir(), "wait-")); const dump = resolve("probe/dump.cjs").replaceAll("\\", "/"); const links = resolve("src/links.cjs").replaceAll("\\", "/");
const run = (how: string, more: Record<string, string | undefined>, tunnel: boolean, options = "") => new Promise<void>((ok) => {
  const place = join(base, how.replaceAll(" ", "-")); mkdirSync(join(place, "copy"), { recursive: true }); writeFileSync(join(place, "copy/package.json"), JSON.stringify({ name: "a", version: "1.0.0", dependencies: { "is-odd": "3.0.1" } }));
  const env = { ...process.env, ...storesIn(join(place, "store"), process.env), npm_config_update_notifier: "false", NODE_OPTIONS: `--require "${dump}" ${options}`, ...more }; const inner = ["cmd.exe", "/c", "pnpm install"];
  const args = tunnel ? [process.execPath, resolve("src/tunnel.ts"), "outside", String(gate.port), process.execPath, resolve("src/tunnel.ts"), "inside", ...inner] : inner; const t = Date.now(); let out = "", done = 0;
  const child = spawn(args[0]!, args.slice(1), { cwd: join(place, "copy"), env, stdio: ["ignore", "pipe", "pipe"] }); const took = (d: Buffer) => { out += d; if (/Done in/.test(String(d))) done = Date.now() - t; }; child.stdout.on("data", took); child.stderr.on("data", took);
  const stop = setTimeout(() => child.kill(), 75000); child.on("close", (code) => { clearTimeout(stop); console.log(`== ${how}: ended ${code} after ${Date.now() - t} ms, done after ${done}\n${out.split("\n").filter((l) => /^after|ERR|rror/.test(l)).join("\n").slice(0, 1500)}`); ok(); });
});
const trust = Object.fromEntries(trustNames.map((n) => [n, gate.certificates])); const proxy = { HTTP_PROXY: `http://127.0.0.1:${gate.port}`, HTTPS_PROXY: `http://127.0.0.1:${gate.port}` };
await Promise.all([run("straight", {}, false), run("gate", { ...trust, ...proxy }, false), run("gate and node env", { ...trust, ...proxy, NODE_USE_ENV_PROXY: "1" }, false), run("tunnel", { ...trust, NODE_USE_ENV_PROXY: "1" }, true), run("tunnel and links", { ...trust, NODE_USE_ENV_PROXY: "1" }, true, `--require "${links}"`)]);
process.exit();
