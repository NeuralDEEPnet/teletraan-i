import { appendFileSync, chmodSync, createReadStream, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { Entry } from "./core.ts";
import type { Result } from "./race.ts";

/**
 * Adds one JSON line per event. Written straight away, so a crash loses nothing already seen. Nobody else on this
 * computer can look into its folder, which also holds the copies.
 */
export function openLog(file: string): (entry: Entry) => void {
  const folder = dirname(file);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(folder, 0o700);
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

/** What came of the races in a project so far. */
export const resultsIn = async (file: string, repo: string): Promise<Result[]> =>
  (await lastEntries(file, (entry) => entry.type === "race" && entry.result?.repo === repo, 200)).flatMap((entry) => (entry.type === "race" ? entry.result ?? [] : []));
