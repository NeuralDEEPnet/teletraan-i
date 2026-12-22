import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { folder, sandboxStep } from "./room.ts";

/** Opens the desktop app on a project, and lets it run on by itself. Returns what went wrong, if anything did. */
export async function openApp(project: string): Promise<string | undefined> {
  // The first time, this downloads Electron, which the app runs on.
  const program: string = createRequire(import.meta.url)("electron");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const said = join(folder, "app.log");
  const child = spawn(program, [fileURLToPath(new URL("..", import.meta.url)), project], { detached: true, stdio: ["ignore", "ignore", openSync(said, "w", 0o600)] });
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve).once("error", () => resolve(1)));
  const code = await Promise.race([ended, sleep(2500)]);
  child.unref();
  if (!code) return undefined;
  const text = readFileSync(said, "utf8").trim();
  return text.includes("chrome-sandbox") ? `Your Linux needs one more step before the app can open. Do this once:\n  ${sandboxStep}` : `The app did not open.\n${text.slice(-1000)}`;
}
