// When the first things appear in the installed app's window: by the page's own clock, and by what the screen shows.
import { setTimeout as sleep } from "node:timers/promises"; import { execFileSync, spawn } from "node:child_process"; import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { join } from "node:path";
import { _electron } from "playwright-core"; import { cleanEnv } from "../test/setup.ts";
mkdirSync("shots", { recursive: true }); const home = realpathSync(mkdtempSync(join(homedir(), "paint-"))); const repo = join(home, "lantern"); mkdirSync(repo); writeFileSync(join(repo, "a.txt"), "hi\n");
const env = { ...cleanEnv(home), PATH: process.env.PATH, ANTHROPIC_API_KEY: "t", TELETRAAN_FROM_TERMINAL: "1" }; const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { env: { ...env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@b", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@b" } as any, stdio: "pipe" }); git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "start");
const installed = join(homedir(), "Applications", "Teletraan I.app", "Contents", "MacOS", "Electron");
for (const round of [1, 2]) {
  const t0 = Date.now(); const app = await _electron.launch({ executablePath: installed, args: [`--user-data-dir=${join(home, "app")}`, repo], env: JSON.parse(JSON.stringify(env)) }); const at = () => Date.now() - t0;
  const page = await app.firstWindow(); console.log(round, "window known", at()); const pics: string[] = [];
  for (let i = 0; i < 9; i++) { const n = `r${round}-${String(at()).padStart(5, "0")}`; execFileSync("screencapture", ["-x", "-t", "jpg", `shots/${n}.jpg`]); pics.push(n); await sleep(120); }
  console.log(round, JSON.stringify(await page.evaluate(() => ({ now: Math.round(performance.now()), start: Math.round(performance.timeOrigin), paint: performance.getEntriesByType("paint").map((p) => [p.name, Math.round(p.startTime)]), nav: performance.getEntriesByType("navigation").map((n: any) => [Math.round(n.responseEnd), Math.round(n.domContentLoadedEventEnd), Math.round(n.loadEventEnd)]), files: performance.getEntriesByType("resource").map((r: any) => `${r.name.split("/").at(-1)} ${Math.round(r.startTime)}-${Math.round(r.responseEnd)}`), visible: document.visibilityState }))), "started", t0);
  await Promise.race([app.close(), sleep(4000)]);
}
process.exit(0);
