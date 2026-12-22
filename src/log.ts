import { appendFileSync, createReadStream, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { Entry } from "./core.ts";

/** Adds one JSON line per event. Written straight away, so a crash loses nothing already seen. */
export function openLog(file: string): (entry: Entry) => void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  return (entry) => appendFileSync(file, JSON.stringify(entry) + "\n", { mode: 0o600 });
}

/** Reads the log from the start. Skips lines it can't read, such as one cut short by a crash. */
export async function* readLog(file: string): AsyncGenerator<Entry> {
  if (!existsSync(file)) return;
  for await (const line of createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity })) {
    try {
      yield JSON.parse(line);
    } catch {
      // Keep going.
    }
  }
}

/** The last entries that match, oldest first. */
export async function lastEntries(file: string, matches: (entry: Entry) => boolean, count: number): Promise<Entry[]> {
  const found: Entry[] = [];
  for await (const entry of readLog(file)) {
    if (matches(entry)) found.push(entry);
    if (found.length > count) found.shift();
  }
  return found;
}
