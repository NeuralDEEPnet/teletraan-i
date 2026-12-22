import type { Agent, Standing } from "./core.ts";
import type { Readiness } from "./types.ts";

/** Something the person can do next. */
export interface Step {
  /** In a few words, starting with a verb. */
  title: string;
  /** What a model thought of is always a message to the coordinator. So no model can have a command run. */
  does: { command: string[] } | { message: string };
}

/** An agent that answers to the person: the coordinator, or one they started themselves. */
export interface Lead extends Pick<Agent, "name" | "provider" | "coordinates" | "usedUp" | "ideas"> {
  standing: Standing;
  /** Where its changes are, as long as the person's branch doesn't have them. */
  changes: "none" | "new" | "looked at";
}

export interface Situation {
  /** Whether Git doesn't keep this folder yet. */
  isNew?: boolean;
  tools: { id: string; name: string; state: Readiness["state"]; canInstall?: boolean; helperOnly?: boolean }[];
  leads: Lead[];
  /** What the last run here was about, if it left something to carry on with. */
  lastTime?: string;
  /** The branch that the person is on, if any. */
  branch?: string;
}

const lookAround: Step = {
  title: "Look around, and suggest what to do",
  does: { message: "Look around in this project, and suggest what to do next. Don't change anything yet." },
};

/** What the person can do next, the most useful first. Empty while there is nothing to do but wait. */
export function nextSteps({ isNew, tools, leads, lastTime, branch = "your branch" }: Situation): Step[] {
  if (isNew) return [{ title: "Get this folder ready for agents", does: { command: ["begin"] } }];
  // Teletraan can't run on a tool that only helps, so that is nothing to start with or to go on with.
  const main = tools.filter(({ helperOnly }) => !helperOnly);
  const signIns = (from: Situation["tools"]) => from.filter(({ state }) => state === "signed out").map(({ id, name }): Step => ({ title: `Sign in to ${name}`, does: { command: ["login", id] } }));
  const ready = main.filter(({ state }) => state === "ready");
  const installs = main.filter(({ state, canInstall }) => state === "not installed" && canInstall).map(({ id, name }): Step => ({ title: `Install ${name}`, does: { command: ["install", id] } }));
  if (ready.length === 0) return [...signIns(main), ...installs];
  if (leads.length === 0) return [...(lastTime ? [{ title: `Carry on with: ${lastTime}`, does: { command: ["resume"] } }] : []), lookAround, ...signIns(tools)];

  const steps = leads.flatMap(({ name, provider, coordinates, usedUp, ideas = [], standing, changes }): Step[] => {
    const word = coordinates ? [] : [name.toLowerCase()];
    const tell = (text: string) => (coordinates ? { message: text } : { command: ["tell", ...word, text] });
    const see: Step = { title: coordinates ? "See what changed" : `See what ${name} changed`, does: { command: ["changes", ...word] } };
    const merge: Step = { title: coordinates ? `Merge it into ${branch}` : `Merge what ${name} did into ${branch}`, does: { command: ["merge", ...word] } };
    const review = { "none": [], "new": [see, merge], "looked at": [merge, see] }[changes];
    if (standing === "finished") return [...review, ...ideas.map((idea) => ({ title: idea, does: { message: idea } }))];
    if (standing === "stopped") return [{ title: coordinates ? "Go on where it stopped" : `Have ${name} go on`, does: tell("Go on where you stopped.") }, ...review];
    if (standing !== "stuck") return [];
    const again: Step = { title: coordinates ? "Try again" : `Have ${name} try again`, does: tell("Try again.") };
    const others = ready.filter(({ id }) => coordinates && id !== provider).map(({ id, name }): Step => ({ title: `Go on with ${name}`, does: { command: ["use", id] } }));
    return usedUp ? [...others, again] : [again, ...others];
  });
  if (steps.length > 0) return steps.slice(0, 9);
  return leads.every(({ standing }) => standing === "finished") ? [lookAround] : [];
}
