import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { terminalMark } from "./app/terminal.ts";
import { folder, sandboxStep } from "./room.ts";

/** The folder that all of Teletraan I is in. */
export const program = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** What the app runs on. The first time, this downloads it. */
export const electron = (): string => createRequire(import.meta.url)("electron");

/** Where the installer puts the app on a Mac. */
export const macApp = join(homedir(), "Applications", "Teletraan I.app");

/** What to start, and what to tell it. On a Mac, only the installed app shows its own name and icon. */
function command(): [program: string, ...args: string[]] {
  const inside = join(macApp, "Contents");
  try {
    if (process.platform === "darwin" && readFileSync(join(inside, "Resources", "app", "start.js"), "utf8").includes(JSON.stringify(join(program, "src", "app", "main.ts")))) return [join(inside, "MacOS", "Electron")];
  } catch {
    // It is not installed, or somebody removed it.
  }
  return [electron(), program];
}

/** Opens the desktop app, on this project if there is one, and lets it run on by itself. Returns what went wrong, if anything did. */
export async function openApp(project?: string): Promise<string | undefined> {
  const [file, ...args] = command();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const said = join(folder, "app.log");
  const child = spawn(file, [...args, ...(project ? [project] : [])], { detached: true, stdio: ["ignore", "ignore", openSync(said, "w", 0o600)], env: { ...process.env, [terminalMark]: "1" } });
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve).once("error", () => resolve(1)));
  const code = await Promise.race([ended, sleep(2500)]);
  child.unref();
  if (!code) return undefined;
  const text = readFileSync(said, "utf8").trim();
  return text.includes("chrome-sandbox") ? `Your Linux needs one more step before the app can open. Do this once:\n  ${sandboxStep}` : `The app did not open.\n${text.slice(-1000)}`;
}
