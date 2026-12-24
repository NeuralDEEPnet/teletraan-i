import type { AgentView } from "../view.ts";
import { open, showNext, stop, stopAll, canStop, bring } from "./acts.ts";
import { agentAloud, allAloud, buildsAloud, requestAloud, sayable, stepsAloud } from "./aloud.ts";
import { askToPush, fix, push, showBuilds } from "./builds.ts";
import { search, toggleDrawer } from "./drawer.ts";
import { showNewest } from "./gallery.ts";
import { memoryAloud } from "./memory.ts";
import { takeStep, toggleAutopilot } from "./next.ts";
import { lead, understand, type Order } from "./orders.ts";
import { approve, refuse, shownRequests } from "./panel.ts";
import { raceAloud } from "./race.ts";
import { agents, call, change, coordinator, isAnyReady, listed, plural, selected, ui, view } from "./state.ts";
import { awaitAnswer, hush, say, toggleVoice } from "./voice.ts";

// Does what the person said, and answers. Everything here goes the same way as a key or a button, with the same questions
// before something that can't be undone.

/** What was on the screen when the person began to talk. Only that can be what they mean. */
export interface Seen {
  request?: number;
  /** The request that they said yes to already, where it takes two. */
  armed?: number;
  steps: string[];
  isPushing: boolean;
}

const titles = () => (view.desk?.next ?? []).map(({ title }) => title);
export const lookAround = (): Seen => ({ request: shownRequests()[0]?.number, armed: ui.armed?.number, steps: titles(), isPushing: ui.dialog === "push" });

const nameOf = (id: string) => agents().find((agent) => agent.id === id)?.name ?? "It";
const find = (name: string | undefined) => (name === lead ? coordinator() : name ? agents().find((agent) => agent.name === name) : selected());
const nobody = "Nobody asks for anything right now.";

function yes(seen: Seen): string {
  const [request] = shownRequests();
  if (!request) {
    if (!view.desk!.requests.length) return nobody;
    showNext();
    return what();
  }
  if (request.number !== seen.request) return `This is another one. ${requestAloud(request, nameOf(request.agent))}`;
  // The second of two only counts from somebody who knew about the first when they began to talk.
  const isEarly = ui.armed?.number === request.number && seen.armed !== request.number;
  return {
    "not read": "There is more of it than you can see. I scrolled down. Say approve again when you have read it.",
    "too soon": "That was quick. Look at it, and say it again.",
    "look twice": `Look twice: this ${listed([...request.risks])}. If you are sure, say approve once more.`,
    "approved": "Approved.",
  }[isEarly ? "look twice" : approve(request, 25_000)];
}

/** Reads what the open request is about. */
function what(): string {
  const request = shownRequests()[0] ?? view.desk!.requests[0];
  return request ? requestAloud(request, nameOf(request.agent)) : nobody;
}

function step(number: number, seen: Seen): string {
  const now = titles();
  const title = seen.steps[number - 1];
  if (!title) return now.length > 0 ? `There is no number ${number}. ${stepsAloud(now)}` : stepsAloud(now);
  // The list can change while somebody talks.
  if (now[number - 1] !== title) return `That list is new. ${stepsAloud(now)}`;
  const { does } = takeStep(number)!;
  if ("message" in does) awaitAnswer(lead);
  return "command" in does && does.command[0] === "push" ? pushing : `${sayable(title)}. On it.`;
}
const pushing = "Here is what goes out. If that is right, say: yes, push it.";

async function merge(command: "merge" | "undo", agent: AgentView | undefined): Promise<string> {
  if (command === "merge" && !agent) return "There is nothing to merge yet.";
  const text = await bring(command, ...(agent && command === "merge" ? [agent.name] : []));
  // It only offers the way back when something was merged.
  if (text.includes("/undo")) return `${view.desk!.project.isPlain ? "It is in your folder" : "It is merged into your branch"} now. If you want it out again, say: undo the merge.`;
  return sayable(text.split("\n")[0]!);
}

function changes(agent: AgentView | undefined): string {
  if (!agent) return "Nothing has changed yet.";
  open(agent);
  change({ tab: "changes" });
  const who = agent.coordinates ? "I" : agent.name;
  return agent.files > 0 ? `${who} changed ${plural(agent.files, "file")}. Here they are.` : `${who} changed nothing.`;
}

/** Hands on what the person said, word for word. */
async function pass(text: string, name: string | undefined, isRace = false): Promise<void> {
  if (!isAnyReady()) {
    change({ dialog: "tools" });
    return say("First, sign in to one of your tools. Then tell me again.");
  }
  const open = selected();
  const to = name ?? (open && !open.coordinates && ui.selected !== "builds" ? open.name : lead);
  const isBusy = agents().find((agent) => agent.name === to)?.standing === "working";
  if (to === lead) change({ selected: undefined, tab: "activity" });
  awaitAnswer(to);
  const answer = await call("say", text, { isSpoken: true, isRace, ...(to === lead ? {} : { to }) });
  if (answer === undefined) return;
  // What goes wrong here comes back as a text, such as when no tool can be used.
  if (answer && !isBusy) return say(sayable(answer));
  if (to === lead) say(isBusy ? "I will get to that as soon as I can." : isRace ? "A race it is." : "One moment.");
  else say(isBusy ? "Got it. I finish this first." : "Got it.", to);
}

/** Does what these words mean. */
export async function obey(text: string, seen: Seen): Promise<void> {
  const { requests } = view.desk!;
  const names = agents().filter(({ coordinates }) => !coordinates).map(({ name }) => name);
  const order = understand(text, { names, isAsked: requests.length > 0, isPushing: seen.isPushing, steps: seen.steps.length });
  if (order.does === "tell") return pass(order.text, order.name);
  if (order.does === "race" && order.task) return pass(order.task[0]!.toUpperCase() + order.task.slice(1), lead, true);
  say(await follow(order, seen));
}

/** Does it, and returns what to say to that. */
async function follow(order: Exclude<Order, { does: "tell" }>, seen: Seen): Promise<string> {
  const desk = view.desk!;
  const agent = "name" in order ? find(order.name) : undefined;
  switch (order.does) {
    case "approve": return yes(seen);
    case "refuse": {
      const [request] = shownRequests();
      if (!request) return nobody;
      if (request.number !== seen.request) return `This is another one. ${requestAloud(request, nameOf(request.agent))}`;
      refuse(request, order.why);
      return order.why ? "Refused, and I said why." : "Refused.";
    }
    case "request": return what();
    case "next":
      change({ selected: undefined, tab: "activity" });
      return stepsAloud(titles());
    case "step": return step(order.number, seen);
    case "stop all":
      if (!agents().some(canStop)) return "Nobody is at work.";
      stopAll();
      return "Everyone stops.";
    case "stop":
      if (!agent || !canStop(agent)) return agent ? agentAloud(agent) : "Nobody is at work.";
      stop(agent);
      return agent.coordinates ? "I stop." : `${agent.name} stops.`;
    case "status":
      if (!order.name) return allAloud(desk);
      if (!agent) return allAloud(desk);
      open(agent);
      return agentAloud(agent);
    case "open":
      if (order.name === lead && !agent) return stepsAloud(titles());
      if (!agent) return allAloud(desk);
      open(agent);
      return order.name === lead ? "I am here." : agentAloud(agent);
    case "changes": return changes(agent);
    case "pictures": return showNewest(order.name ? agent : [selected(), ...agents()].find((one) => one !== undefined && one.pictures.length > 0));
    case "merge":
    case "undo": return merge(order.does, agent);
    case "push":
      if (seen.isPushing && order.isSure) return (await push()) ?? "";
      if (seen.isPushing) return pushing;
      return (await askToPush()) ? pushing : "Everything is pushed already.";
    case "builds":
      showBuilds();
      return buildsAloud(desk);
    case "fix":
      if (desk.builds?.state !== "failed") return buildsAloud(desk);
      awaitAnswer(lead);
      void fix();
      return "On it.";
    case "autopilot":
      if (order.isOn === Boolean(desk.autopilot)) return `Autopilot is ${order.isOn ? "on" : "off"} already.`;
      toggleAutopilot();
      return order.isOn ? "Autopilot is on, for 5 steps. I never approve anything by myself." : "Autopilot is off.";
    case "voice":
      if (order.isOn !== view.speaks) await toggleVoice();
      return order.isOn ? "" : "I am quiet now.";
    case "race":
      if (desk.race) change({ dialog: "race" });
      return raceAloud();
    case "log":
      if (ui.drawer !== "log") toggleDrawer("log");
      if (order.words) void search(order.words);
      return "Here is the log.";
    case "memory": return memoryAloud();
    case "remember": {
      const text = order.text[0]!.toUpperCase() + order.text.slice(1);
      // What was heard is said again, so that the person knows if a word is wrong.
      return (await call("remember", text)) ? `I keep that in mind: ${sayable(text)}` : sayable(ui.note);
    }
    case "help":
      change({ dialog: "talk" });
      return "Here is what you can say. Anything else, I take as a message.";
    case "close":
      hush();
      change({ dialog: undefined, drawer: undefined, note: "", armed: undefined });
      return "";
  }
}
