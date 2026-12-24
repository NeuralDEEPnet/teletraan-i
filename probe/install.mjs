// Runs Perplexity's own installer the way that Teletraan I does, with and without what PowerShell 7 leaves behind.
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { installWith } from "../src/which.ts";
import { perplexity } from "../src/providers/perplexity.ts";
const place = join(process.env.LOCALAPPDATA, "perplexity");
const name = Object.keys(process.env).find((one) => one.toLowerCase() === "psmodulepath");
console.log("PSModulePath:", process.env[name]);
const [program, ...args] = installWith(perplexity.installer).command;
for (const without of [false, true]) {
  const env = { ...process.env };
  if (without) delete env[name];
  const { status, stdout, stderr } = spawnSync(program, args, { env, encoding: "utf8", windowsHide: true });
  console.log(`\n### ${without ? "without" : "with"} it: ended with ${status}, installed: ${existsSync(join(place, "cli", "current", "perplexity.exe"))}\n${stdout.slice(-1500)}\n${stderr.slice(0, 2500)}`);
  if (without) spawnSync("powershell", ["-NoProfile", "-Command", "$env:PSModulePath"], { env, stdio: "inherit" });
}
