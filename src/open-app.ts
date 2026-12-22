import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { folder } from "./room.ts";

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
  const helper = text.match(/make sure that (\S*chrome-sandbox) is owned by root/)?.[1];
  // Its windows need a sandbox of their own, and some Linux systems only let root set that up.
  return helper ? `Your system needs one more step before the app can open:\n  sudo chown root ${helper} && sudo chmod 4755 ${helper}` : `The app did not open.\n${text.slice(-1000)}`;
}
