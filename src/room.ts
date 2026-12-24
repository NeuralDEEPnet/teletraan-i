import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Autopilot } from "./autopilot.ts";
import { BuildWatch, namesOf, outcomeOf, type Builds } from "./builds.ts";
import { createConsole, describeScores, type Console } from "./console.ts";
import { ControlRoom, type Entry, type RoomOptions } from "./core.ts";
import { openLog, resultsIn } from "./log.ts";
import { openMemory, type Memory } from "./memory.ts";
import { outputOf } from "./process.ts";
import { claude } from "./providers/claude.ts";
import { codex } from "./providers/codex.ts";
import { gemini } from "./providers/gemini.ts";
import { perplexity } from "./providers/perplexity.ts";
import { pool as freePool } from "./providers/pool.ts";
import { isOpen, markOpen, readRecords, saveRecord, type EarlierRoom } from "./records.ts";
import type { Provider } from "./types.ts";
import { commonDirsOf } from "./workspace.ts";

export const providers: Provider[] = [claude, codex, gemini, perplexity, freePool];
/** The free AIs of the person, which all windows share. */
export const { pool } = freePool;

/** What Teletraan I keeps on this computer. */
export const folder = join(homedir(), ".teletraan");
export const logFile = join(folder, "audit.jsonl");

export interface OpenOptions extends Pick<RoomOptions, "attended" | "maxAgents" | "maxMinutes" | "camera"> {
  repo: string;
  /** What agents run on unless the person names another tool. */
  tool?: string;
  /** Hears everything that happens, once it is in the log. */
  onEvent: (entry: Entry) => void;
  /** Called when autopilot plans something, and when it no longer does. */
  onPlan?: () => void;
  /** Lets a program use the person's terminal, if there is one. Returns whether it did what it should. */
  runInTerminal?: (about: string, command: string[]) => Promise<boolean>;
  /** Called when the builds on GitHub look different, and when they are over. */
  onBuilds?: () => void;
  onBuildsEnd?: (builds: Builds) => void;
}

export interface OpenRoom {
  room: ControlRoom;
  console: Console;
  autopilot: Autopilot;
  builds: BuildWatch;
  /** The notes about this project. */
  memory: Memory;
  /** Lets another window carry on with what is in here. Stop the agents first. */
  close(): void;
}

const nameOf = (tool: string) => providers.find(({ id }) => id === tool)?.name ?? tool;
const notesOn = (project: string) => openMemory(join(folder, "memory"), project);

/** Opens a control room on one repo, with everything it keeps on disk. The command line and the app both start here. */
export function openRoom({ repo, tool, onEvent, onPlan, onBuilds, onBuildsEnd, runInTerminal, ...options }: OpenOptions): OpenRoom {
  const id = randomUUID();
  const worktrees = join(folder, "worktrees");
  const write = openLog(logFile);
  /** Who won how many races, by project. The log can be long, so this is only counted again after a race. */
  const scores = new Map<string, Promise<string>>();
  const room = new ControlRoom({
    ...options,
    providers,
    worktrees,
    memory: notesOn,
    scores(project) {
      const known = scores.get(project) ?? resultsIn(logFile, project).then((results) => describeScores(results, nameOf));
      scores.set(project, known);
      return known;
    },
    save: (saved) => saveRecord(id, saved),
    record(entry) {
      write(entry);
      if (entry.type === "race" && entry.result) scores.clear();
      autopilot.hear(entry);
      onEvent(entry);
    },
  });
  const builds = new BuildWatch(repo, {
    onChange() {
      onBuilds?.();
      autopilot.look();
    },
    onEnd(ended) {
      if (room.coordinator) room.notice(room.coordinator, outcomeOf(ended));
      onBuildsEnd?.(ended);
    },
  });
  const autopilot = new Autopilot(room, {
    onChange: onPlan,
    urgent: () => (builds.broken.length > 0 ? { title: `Fix what failed: ${namesOf(builds.broken)}`, order: () => builds.askToFix() } : undefined),
    isAwaiting: () => builds.isRunning,
  });
  /** What earlier runs left behind here. Leaves out this one, and those that are still open in another window. */
  const earlier = async (): Promise<EarlierRoom[]> => {
    const rooms = readRecords(worktrees, await commonDirsOf(repo));
    const inUse = await Promise.all(rooms.map((room) => room.id === id || isOpen(folder, room.id)));
    return rooms.filter((_, index) => !inUse[index]);
  };
  const unmark = markOpen(folder, id);
  const close = () => {
    builds.close();
    unmark();
  };
  const memory = notesOn(repo);
  return { room, autopilot, builds, memory, console: createConsole(room, { repo, tool, logFile, autopilot, builds, memory, pool, earlier, runInTerminal }), close };
}

/** Linux needs two packages, and Ubuntu a setting as well, before a program can make a sandbox. */
export async function canMakeSandbox(): Promise<boolean> {
  if (process.platform !== "linux") return true;
  const tries = [["bwrap", "--unshare-all", "--ro-bind", "/", "/", "true"], ["socat", "-V"]].map((command) => outputOf(command, process.env));
  return (await Promise.all(tries)).every(({ ok }) => ok);
}

/** What the person types to give Linux what it needs for that. */
export const sandboxStep = `sh ${fileURLToPath(new URL("../linux-sandbox.sh", import.meta.url))}`;
