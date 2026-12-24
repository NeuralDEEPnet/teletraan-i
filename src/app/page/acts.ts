import type { AgentView } from "../view.ts";
import { sendWave } from "./display.ts";
import { lookOf } from "./parts.ts";
import { agents, call, change, coordinator, needy, run, selected } from "./state.ts";

// What the person can do from everywhere: with a key, with a button, or with their voice.

export const open = (agent: AgentView) => change({ selected: agent.id, armed: undefined, tab: lookOf(agent) === "to look over" ? "changes" : "activity" });

/** Goes to the next agent that needs the person, or to the coordinator. */
export function showNext(): void {
  const list = needy();
  const next = list[(list.findIndex((agent) => agent === selected()) + 1) % list.length] ?? coordinator();
  if (next) open(next);
}

/** Whether it does something, or will do something by itself. */
export const canStop = ({ standing }: AgentView) => ["working", "needs you", "in line", "leading"].includes(standing);

/** Stops this agent, or the one that is open. */
export function stop(agent = selected()): void {
  if (agent && canStop(agent)) void run("stop", agent.name);
}

export function stopAll(): void {
  if (!agents().some(canStop)) return;
  sendWave();
  void run("stop", "all");
}

/** Brings changes into the person's files, or out of them again. Returns how that went. */
export async function bring(...words: ["merge" | "undo" | "keep", ...string[]]): Promise<string> {
  change({ isMerging: true });
  const text = await call("run", words);
  change({ isMerging: false, note: text });
  return text ?? "";
}
