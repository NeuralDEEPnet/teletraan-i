import { h, type ComponentChild } from "preact";
import type { Step } from "../../next.ts";
import { askToPush, fix } from "./builds.ts";
import { showPool } from "./pool.ts";
import { agents, call, change, coordinator, run, settling, view } from "./state.ts";

// What the person can do next. The same list as in the command line, with a number key for each.

const steps = (): Step[] => view.desk?.next ?? [];

/** The list on the screen, and since when it stands there. */
let shown = { titles: "", since: 0 };
/** Whether the list has been there for a moment. Right after it changed, a press was meant for what stood in that place before. */
function isSettled(): boolean {
  const titles = steps().map(({ title }) => title).join("\n");
  if (titles !== shown.titles) {
    shown = { titles, since: Date.now() };
    setTimeout(change, settling + 20);
  }
  return Date.now() - shown.since >= settling;
}

/** Picks up what the last run here left. The screen shows what that is, so only a problem is left to say. */
async function carryOn(): Promise<void> {
  const text = await call("run", ["resume"]);
  if (agents().length === 0) change({ note: text });
}

/** Does the step that has this number now, and returns it. */
export function takeStep(number: number): Step | undefined {
  const step = steps()[number - 1];
  if (step) take(step);
  return step;
}

/** Does one of the steps. */
function take({ does }: Step): void {
  if ("message" in does) return void call("say", does.message).then((note) => note && change({ note }));
  const [command, word] = does.command;
  if (command === "resume") return void carryOn();
  if (command === "login") return void call("signIn", word!);
  if (command === "install") return void call("install", word!);
  if (command === "pool") return showPool();
  if (command === "push") return void askToPush();
  if (command === "fix") return void fix();
  if (command !== "changes") return void run(...does.command);
  const agent = word ? agents().find(({ name }) => name.toLowerCase() === word) : coordinator();
  change({ selected: agent?.id, tab: "changes" });
}

const button = (step: Step, index: number) =>
  h("button", { class: index === 0 ? "first" : "", disabled: !isSettled(), onClick: () => take(step) }, h("kbd", null, index + 1), h("span", null, step.title));

/** The whole list. The coordinator's own ideas stand apart, because it can be wrong about what matters. */
export function nextList(title: string): ComponentChild {
  const list = steps();
  if (list.length === 0) return undefined;
  const isIdea = ({ does }: Step) => "message" in does;
  const rows = list.map(button);
  // Both kinds stay in the order of their numbers.
  const firstOther = list.findIndex((step) => isIdea(step) !== isIdea(list[0]!));
  const groups = firstOther < 0 ? [rows] : [rows.slice(0, firstOther), rows.slice(firstOther)];
  return h("section", { class: "next", "aria-label": "What you can do next" },
    h("h3", null, title),
    groups.map((group, index) => (isIdea(list[index === 0 ? 0 : firstOther]!) ? group : h("div", { class: "sure" }, group))));
}

/** The first step alone, for the desk. */
export function firstStep(): ComponentChild {
  const [step] = steps();
  return step && h("button", { class: "go", disabled: !isSettled(), onClick: () => take(step) }, h("span", null, step.title), h("kbd", null, "1"));
}

/** Presses the button that has this number, if it is on the screen. */
export const pressNumber = (number: string): void => [...document.querySelectorAll<HTMLElement>(".next button, .lead .go")].find((button) => button.querySelector("kbd")?.textContent === number)?.click();

/** Whole seconds until then. */
const secondsTo = (at: number) => Math.max(0, Math.ceil((at - Date.now()) / 1000));

/** When autopilot goes on, for a person. */
export function planned(): string | undefined {
  const plan = view.desk?.autopilot?.plan;
  if (!plan) return undefined;
  const seconds = secondsTo(plan.at);
  return seconds < 90 ? `Autopilot goes on in ${seconds} s` : `Autopilot goes on at ${new Date(plan.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

export const toggleAutopilot = (): void => void run("auto", ...(view.desk?.autopilot ? ["off"] : []));

// The time until autopilot goes on runs down on the screen.
setInterval(() => view.desk?.autopilot?.plan && !document.hidden && change(), 1000);
