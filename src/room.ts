import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createConsole, type Console } from "./console.ts";
import { ControlRoom, type Entry, type RoomOptions } from "./core.ts";
import { openLog } from "./log.ts";
import { outputOf } from "./process.ts";
import { claude } from "./providers/claude.ts";
import { codex } from "./providers/codex.ts";
import { gemini } from "./providers/gemini.ts";
import { perplexity } from "./providers/perplexity.ts";
import { isOpen, markOpen, readRecords, saveRecord, type EarlierRoom } from "./records.ts";
import type { Provider } from "./types.ts";
import { commonDirOf } from "./workspace.ts";

export const providers: Provider[] = [claude, codex, gemini, perplexity];

/** What Teletraan I keeps on this computer. */
export const folder = join(homedir(), ".teletraan");
export const logFile = join(folder, "audit.jsonl");

export interface OpenOptions extends Pick<RoomOptions, "attended" | "maxAgents" | "maxMinutes"> {
  repo: string;
  /** What agents run on unless the person names another tool. */
  tool?: string;
  /** Hears everything that happens, once it is in the log. */
  onEvent: (entry: Entry) => void;
}

export interface OpenRoom {
  room: ControlRoom;
  console: Console;
  /** Lets another window carry on with what is in here. Stop the agents first. */
  close(): void;
}

/** Opens a control room on one repo, with everything it keeps on disk. The command line and the app both start here. */
export function openRoom({ repo, tool, onEvent, ...options }: OpenOptions): OpenRoom {
  const id = randomUUID();
  const worktrees = join(folder, "worktrees");
  const write = openLog(logFile);
  const room = new ControlRoom({
    ...options,
    providers,
    worktrees,
    save: (saved) => saveRecord(id, saved),
    record(entry) {
      write(entry);
      onEvent(entry);
    },
  });
  /** What earlier runs left behind here. Leaves out this one, and those that are still open in another window. */
  const earlier = async (): Promise<EarlierRoom[]> => {
    const rooms = readRecords(worktrees, await commonDirOf(repo));
    const inUse = await Promise.all(rooms.map((room) => room.id === id || isOpen(folder, room.id)));
    return rooms.filter((_, index) => !inUse[index]);
  };
  return { room, console: createConsole(room, { repo, tool, logFile, earlier }), close: markOpen(folder, id) };
}

/** Linux needs two packages, and Ubuntu a setting as well, before a program can make a sandbox. */
export async function canMakeSandbox(): Promise<boolean> {
  if (process.platform !== "linux") return true;
  const tries = [["bwrap", "--unshare-all", "--ro-bind", "/", "/", "true"], ["socat", "-V"]].map((command) => outputOf(command, process.env));
  return (await Promise.all(tries)).every(({ ok }) => ok);
}

/** What the person types to give Linux what it needs for that. */
export const sandboxStep = `sh ${fileURLToPath(new URL("../linux-sandbox.sh", import.meta.url))}`;
