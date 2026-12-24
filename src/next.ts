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
  /** Whether this is a plain folder, which Git doesn't keep. */
  isPlain?: boolean;
  /** An extra one is of use, but no agent runs on it. */
  tools: { id: string; name: string; state: Readiness["state"]; canInstall?: boolean; helperOnly?: boolean; isExtra?: boolean; setUp?: string }[];
  leads: Lead[];
  /** What the last run here was about, if it left something to carry on with. */
  lastTime?: string;
  /** The branch that the person is on, if any. */
  branch?: string;
  /** Where that branch goes, if it holds merged work that is not there yet. */
  pushesTo?: string;
  /** Whether the person looked at what goes out, as it is now. */
  hasSeenPush?: boolean;
  /** What failed on GitHub, in a few words, as long as nobody works on it. */
  broken?: string;
}

const lookAround: Step = {
  title: "Look around, and suggest what to do",
  does: { message: "Look around in this project, and suggest what to do next. Don't change anything yet." },
};

/** What the person can do next, the most useful first. Empty while there is nothing to do but wait. */
export function nextSteps({ isPlain, tools, leads, lastTime, branch = "your branch", pushesTo, hasSeenPush, broken }: Situation): Step[] {
  // Teletraan can't run on a tool that only helps, so that is nothing to start with or to go on with.
  const main = tools.filter(({ helperOnly }) => !helperOnly);
  const signIns = (from: Situation["tools"]) => from.filter(({ state, setUp }) => state === "signed out" && !setUp).map(({ id, name, isExtra }): Step => ({ title: `Sign in to ${name}${isExtra ? ", to see your builds" : ""}`, does: { command: ["login", id] } }));
  const ready = main.filter(({ state }) => state === "ready");
  const installs = main.filter(({ state, canInstall }) => state === "not installed" && canInstall).map(({ id, name, setUp }): Step => ({ title: setUp ? "Get what it takes to work with free AIs" : `Install ${name}`, does: { command: ["install", id] } }));
  // For somebody without a subscription. Everybody else finds this among the tools.
  const setUps = main.flatMap(({ state, setUp }): Step[] => (state === "signed out" && setUp ? [{ title: "Work with free AIs", does: { command: [setUp] } }] : []));
  if (ready.length === 0) return [...signIns(main), ...setUps, ...installs];
  // Going ahead takes a look at what goes out first.
  const push: Step = hasSeenPush ? { title: `Yes, push it to ${pushesTo}`, does: { command: ["push", "--yes"] } } : { title: `Push ${branch} to ${pushesTo}`, does: { command: ["push"] } };
  const repairs: Step[] = broken ? [{ title: `Fix what failed: ${broken}`, does: { command: ["fix"] } }] : [];
  if (leads.length === 0) return [...(hasSeenPush ? [push] : []), ...(lastTime ? [{ title: `Carry on with: ${lastTime}`, does: { command: ["resume"] } }] : []), ...repairs, lookAround, ...signIns(tools)];

  const open = leads.flatMap(({ name, provider, coordinates, usedUp, standing, changes }): Step[] => {
    const word = coordinates ? [] : [name.toLowerCase()];
    const tell = (text: string) => (coordinates ? { message: text } : { command: ["tell", ...word, text] });
    const see: Step = { title: coordinates ? "See what changed" : `See what ${name} changed`, does: { command: ["changes", ...word] } };
    const merge: Step = { title: isPlain ? `Put ${coordinates ? "it" : `what ${name} did`} into your folder` : coordinates ? `Merge it into ${branch}` : `Merge what ${name} did into ${branch}`, does: { command: ["merge", ...word] } };
    const review = { "none": [], "new": [see, merge], "looked at": [merge, see] }[changes];
    if (standing === "finished") return review;
    if (standing === "stopped") return [{ title: coordinates ? "Go on where it stopped" : `Have ${name} go on`, does: tell("Go on where you stopped.") }, ...review];
    if (standing !== "stuck") return [];
    const again: Step = { title: coordinates ? "Try again" : `Have ${name} try again`, does: tell("Try again.") };
    const others = ready.filter(({ id }) => coordinates && id !== provider).map(({ id, name }): Step => ({ title: `Go on with ${name}`, does: { command: ["use", id] } }));
    return usedUp ? [...others, again] : [again, ...others];
  });
  const isLeadBusy = leads.some(({ coordinates, standing }) => coordinates && !["finished", "stopped", "stuck"].includes(standing));
  // Once everything is merged. Before that, a push would leave out what the person is about to merge.
  const pushes = pushesTo && open.length === 0 ? [push] : [];
  const ideas = leads.flatMap(({ standing, ideas = [] }) => (standing === "finished" ? ideas : [])).map((idea): Step => ({ title: idea, does: { message: idea } }));
  const steps = isLeadBusy ? open : [...open, ...pushes, ...repairs, ...ideas];
  if (steps.length > 0) return steps.slice(0, 9);
  return leads.every(({ standing }) => standing === "finished") ? [lookAround] : [];
}
