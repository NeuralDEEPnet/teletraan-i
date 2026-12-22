import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname, join } from "node:path";
import type { Saved } from "./core.ts";
import { isSamePlace } from "./folder.ts";

/** What one earlier run of Teletraan I left behind in a repo. */
export interface EarlierRoom {
  id: string;
  /** When it last changed, in milliseconds. */
  at: number;
  agents: Saved[];
}

interface Entry extends Saved {
  room: string;
  at: number;
}

const fileOf = ({ agent }: Saved) => `${agent.workspace!.path}.json`;

/** Keeps what is needed to carry on with an agent in a file next to its copy. */
export function saveRecord(room: string, saved: Saved): void {
  const entry: Entry = { room, at: Date.now(), ...saved };
  mkdirSync(dirname(fileOf(saved)), { recursive: true });
  writeFileSync(fileOf(saved), JSON.stringify(entry, null, 2), { mode: 0o600 });
}

export const removeRecord = (saved: Saved): void => rmSync(fileOf(saved), { force: true });

/** Earlier runs in the folder that has its Git data in one of these places, newest first. Leaves out agents whose copy is gone. */
export function readRecords(worktrees: string, commonDirs: string[]): EarlierRoom[] {
  const rooms = new Map<string, EarlierRoom>();
  const folders = existsSync(worktrees) ? readdirSync(worktrees, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : [];
  for (const folder of folders) {
    for (const name of readdirSync(join(worktrees, folder.name)).filter((name) => name.endsWith(".json"))) {
      const { room: id, at, ...saved } = readEntry(join(worktrees, folder.name, name)) ?? {};
      if (!id || !saved.agent?.workspace || !commonDirs.some((place) => isSamePlace(place, saved.agent!.workspace!.commonDir)) || !existsSync(saved.agent.workspace.path)) continue;
      const room = rooms.get(id) ?? { id, at: 0, agents: [] };
      rooms.set(id, { id, at: Math.max(room.at, at!), agents: [...room.agents, saved as Saved] });
    }
  }
  return [...rooms.values()].sort((a, b) => b.at - a.at);
}

function readEntry(file: string): Partial<Entry> | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

const doorOf = (folder: string, room: string) => (process.platform === "win32" ? `\\\\.\\pipe\\teletraan-${room}` : join(folder, `${room}.sock`));

/** Shows other programs that this room is in use, until the returned function is called or this program ends in any way. */
export function markOpen(folder: string, room: string): () => void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const server = createServer((socket) => socket.destroy()).listen(doorOf(folder, room));
  // Without it, all that is lost is this protection.
  server.on("error", () => {});
  server.unref();
  const close = () => void server.close();
  process.once("exit", close);
  return close;
}

/** Whether a program holds this open. Nothing comes back if that can't be told. */
export const seeOpen = (folder: string, room: string): Promise<boolean | undefined> =>
  new Promise((resolve) => {
    const socket = connect(doorOf(folder, room));
    socket.once("connect", () => resolve(true)).once("error", ({ code }: NodeJS.ErrnoException) => resolve(/^(ENOENT|ECONNREFUSED)$/.test(code!) ? false : undefined));
    socket.once("connect", () => socket.destroy());
  });
export const isOpen = async (folder: string, room: string): Promise<boolean> => (await seeOpen(folder, room)) === true;
