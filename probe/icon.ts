// What the app gets from the person's shell when it opens from its icon on a Mac, and how it looks from the first moment on.
import { execFileSync, spawn } from "node:child_process"; import { homedir } from "node:os"; import { join } from "node:path"; import { setTimeout as sleep } from "node:timers/promises"; import { writeFileSync } from "node:fs";
import { _electron } from "playwright-core";
const own = join(homedir(), "Applications", "Teletraan I.app", "Contents", "MacOS", "Electron");
const bare = { HOME: homedir(), USER: process.env.USER!, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
writeFileSync("probe/ask.ts", `import { terminalSettings } from "${join(homedir(), ".teletraan/program/src/app/terminal.ts")}"; const at = Date.now(); const got = await terminalSettings(); console.log(Date.now() - at, "ms", Object.keys(got).length, "settings", got.ANTHROPIC_API_KEY, got.PATH?.slice(0, 200));`);
for (const [what, env] of [["no SHELL", bare], ["bash", { ...bare, SHELL: "/bin/bash" }], ["zsh", { ...bare, SHELL: "/bin/zsh" }]] as [string, Record<string, string>][]) {
  try { console.log(what, execFileSync(own, ["probe/ask.ts"], { env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8", timeout: 20_000 })); } catch (error) { console.log(what, "failed", String(error).slice(0, 600)); }
}
const direct = spawn("/bin/bash", ["-ilc", `'${own}' -p '"found " + process.env.PATH'`], { env: { ...bare, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "inherit", "inherit"], detached: true }); await new Promise((r) => direct.on("exit", r));
const app = await _electron.launch({ executablePath: own, args: [], env: bare });
const at = Date.now(); const shot = (n: string) => execFileSync("screencapture", ["-x", `shots/${n}.png`]);
await app.firstWindow(); for (const n of ["a", "b", "c", "d"]) { shot(`1${n}-${Date.now() - at}ms`); await sleep(150); }
await sleep(4000); shot("2-later");
console.log(await app.evaluate(() => ({ key: process.env.ANTHROPIC_API_KEY, path: process.env.PATH, shell: process.env.SHELL, lang: process.env.LANG })));
await app.close();
