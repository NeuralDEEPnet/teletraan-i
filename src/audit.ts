import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentEvent } from "./types.ts";

/** Appends one JSON line per event. Written synchronously so a crash loses nothing already seen. */
export function auditLog(file: string, context: Record<string, string>) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  return (event: AgentEvent) =>
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...context, ...event }) + "\n", { mode: 0o600 });
}
