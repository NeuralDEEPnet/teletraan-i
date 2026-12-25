import { phonePage, showPhone } from "./phone.ts";
import { h, render, type ComponentChild } from "preact";
import type { Entry } from "../../core.ts";
import type { AgentView, RequestView } from "../view.ts";
import { canStop, open, showNext, stop, stopAll } from "./acts.ts";
import { board, push, pushForm, showBuilds, summary } from "./builds.ts";
import { spark, startDisplay } from "./display.ts";
import { drawer, search, toggleDrawer } from "./drawer.ts";
import { middleView, splitter, switchMiddle, widths } from "./layout.ts";
import { picturePage, turn } from "./gallery.ts";
import { memoryPage, showMemory } from "./memory.ts";
import { metalTile } from "./metal.ts";
import { firstStep, planned, pressNumber, toggleAutopilot } from "./next.ts";
import { poolPage } from "./pool.ts";
import { approve, panel, refuse, shownRequests } from "./panel.ts";
import { drawPulses, firstLine, icon, iconFor, kick, mark, styleOf, wordFor } from "./parts.ts";
import { agents, begin, call, canSignIn, change, coordinator, firstTitle, isAnyReady, isLooking, listed, mainTools, needy, plural, run, selected, toolName, toolNames, ui, view } from "./state.ts";
import { racePage, raceStrip, sentence } from "./race.ts";
import { cancel, press, release } from "./talk.ts";
import { captions, talkKey, talkPage } from "./talk-parts.ts";
import { teamBoard } from "./team.ts";
import { iconOf, toolList } from "./tools.ts";
import { tell, tellBuilds, toggleVoice } from "./voice.ts";
import { newPage } from "./whats-new.ts";

// The console: the hood on top, the agents, the main display and the panel in the middle, and the desk with the keys below.

// ---------- The hood ----------

const hood = () =>
  h("header", { class: "hood" },
    h("div", { class: "brand" }, mark(), h("h1", null, "Teletraan I")),
    view.desk && h("button", { class: "cap project", title: `${view.desk.project.path}\nOpen another project`, onClick: () => void openProject() }, h("small", null, "Project"), h("b", null, view.desk.project.name)),
    h("button", { class: "logins screen", title: "Your tools, and how to sign in", onClick: () => change({ dialog: "tools" }) },
      view.tools.flatMap(({ id, name, state, setUp }) => state === "not installed" || (setUp && state === "signed out") ? [] :
        h("span", { key: id, class: state.replaceAll(" ", "-") }, icon(iconOf(state)), name)),
      view.tools.every(({ state }) => state === "not installed") && h("span", null, "No tools found")),
    h("div", { class: "cap sizes", role: "group", "aria-label": "Size of everything" },
      h("button", { title: "Smaller (Ctrl and -)", "aria-label": "Smaller", onClick: () => void call("setSize", "smaller") }, "A−"),
      h("button", { title: `${view.look.isAutomatic ? "It follows the size of the window" : "Press to have it follow the size of the window"} (Ctrl and 0)`, onClick: () => void call("setSize", "automatic") }, `${Math.round(view.look.zoom * 100)}%`),
      h("button", { title: "Bigger (Ctrl and +)", "aria-label": "Bigger", onClick: () => void call("setSize", "bigger") }, "A+")),
    h("button", { class: "cap", "aria-pressed": view.speaks, title: "Says out loud when an agent needs you", onClick: () => void toggleVoice() }, "Voice"),
    view.desk && h("button", { class: "cap", title: "What Teletraan keeps in mind for later jobs", onClick: showMemory }, "Memory"),
    h("button", { class: "cap", title: "Watch and answer your agents from your phone", onClick: showPhone }, "Phone"),
    h("button", { class: "cap", onClick: () => change({ dialog: "help" }) }, "Help"));

async function openProject(path?: string): Promise<void> {
  change({ note: (await call("openProject", path)) ?? ui.note });
}

// ---------- The agents ----------

const helping = ({ helpers }: AgentView) => helpers.filter(({ state }) => state === "working").length;

const tile = (agent: AgentView) =>
  h("li", { key: agent.id, class: agent.coordinates ? "wide" : "" },
    h("button", { class: `tile ${styleOf(agent)}`, "aria-pressed": agent === selected(), onClick: () => open(agent) },
      h("span", { class: "top" }, h("b", null, agent.name), h("small", null, toolName(agent.provider))),
      h("span", { class: "now" }, h("span", { class: "standing" }, iconFor(agent), wordFor(agent)), h("canvas", { "data-pulse": agent.id, "aria-hidden": true })),
      h("span", { class: "task" }, firstLine(agent.task)),
      helping(agent) > 0 && h("small", null, `${plural(helping(agent), "helper")} at work`),
      agent.files > 0 && h("small", null, `${plural(agent.files, "file")} changed`)));

function counts(): string {
  const standings = agents().filter(({ coordinates }) => !coordinates).map(({ standing }) => standing);
  return (["needs you", "stuck", "working", "in line", "finished", "stopped"] as const).flatMap((wanted) => {
    const count = standings.filter((standing) => standing === wanted).length;
    return count > 0 ? `${count} ${wanted === "needs you" && count > 1 ? "need you" : wanted}` : [];
  }).join(", ");
}

const bank = () =>
  h("section", { class: "agents", "aria-labelledby": "agents" },
    h("div", { class: "tag" }, h("h2", { id: "agents" }, "Agents"), h("p", null, counts())),
    agents().length > 0
      ? h("ul", { class: "bank" }, agents().map(tile))
      : h("div", { class: "screen empty" }, isAnyReady() ? [h("h3", null, "Who can work for you"), toolList()] : h("p", null, "Your agents appear here. Each one works on its own copy of the project.")),
    board());

// ---------- The main display ----------

/** What the person should do first, or how things are when there is nothing to do. */
function headline(): { text: string; about?: string; agent?: AgentView } {
  const [first] = needy();
  const request = view.desk?.requests.find(({ agent }) => agent === first?.id);
  if (first && request) return { text: `${first.name} needs you`, about: firstLine(request.detail), agent: first };
  if (first?.standing === "stuck") return { text: `${first.name} is stuck`, about: first.message, agent: first };
  const plan = planned();
  if (plan) return { text: plan, about: view.desk!.autopilot!.plan!.title };
  const [clash] = view.desk?.clashes ?? [];
  if (clash) return { text: `${clash.names.join(" and ")} both changed ${clash.file}`, about: "Keep one, or have the other redo it.", agent: agents().find(({ name }) => name === clash.names[1]) };
  if (first) return { text: `${first.name} is finished`, about: `Look over what it changed: ${plural(first.files, "file")}.`, agent: first };
  const builds = view.desk?.builds;
  const broken = builds?.isBeingFixed ? undefined : builds?.list.find(({ state }) => state === "failed");
  if (broken) return { text: "The build failed", about: `${broken.name}${broken.about ? `, ${broken.about}` : ""}` };
  const { race } = view.desk ?? {};
  const runs = race && race.phase !== "over" ? race.lanes.map(sentence).join(" ") : "";
  if (runs) return { text: "The race is on", about: race!.phase === "choosing" ? "Teletraan compares the results now." : runs };
  const working = agents().filter(({ standing }) => standing === "working");
  const left = view.desk?.autopilot?.left;
  const then = left === undefined ? "Nobody needs you." : `Autopilot takes ${plural(left, "more step")} after this.`;
  if (working.length > 0) return { text: "All calm", about: `${working.length === 1 ? `${working[0]!.name} is` : `${working.length} agents are`} working. ${then}` };
  if (builds?.state === "running") return { text: "All calm", about: `The build of ${builds.branch} is running, ${summary(builds)}.${left === undefined ? "" : " Autopilot waits for it."}` };
  if (agents().length > 0) return { text: "All calm", about: "Nobody is working. Say what should happen next." };
  if (isLooking()) return { text: "Getting ready", about: `${firstTitle()}.` };
  return isAnyReady() ? { text: "Ready when you are", about: "Say what you want done." } : { text: "One step to go", about: canSignIn() ? "Sign in to one of your tools." : "Get one of the tools that agents run on." };
}

function core(): ComponentChild {
  const asking = view.desk?.requests.length ?? 0;
  const stuck = agents().filter(({ standing, onTeam }) => standing === "stuck" && !onTeam).length;
  const lead = coordinator();
  if (ui.talk) return h("button", { class: "core", title: "Done", onClick: press }, mark(ui.talk !== "listening"), h("span", null, ui.talk === "understanding" ? "One moment" : ui.talk === "starting" ? "Wait" : "Listening"));
  const [look, content] = asking > 0
    ? ["hot", [h("b", null, asking), h("span", null, asking === 1 ? "needs you" : "need you")]]
    : stuck > 0
      ? ["bad", [h("b", null, stuck), h("span", null, "stuck")]]
      : ["", [mark(lead?.standing === "working" || lead?.standing === "leading"), h("span", null, lead ? wordFor(lead) : isAnyReady() ? "Ready" : isLooking() ? "Getting ready" : canSignIn() ? "Sign in" : "Get a tool")]];
  return h("button", { class: `core ${look}`, title: "Show what needs you, or Teletraan I", onClick: () => (isAnyReady() ? showNext() : change({ dialog: "tools" })) }, content);
}

const map = () =>
  h("div", { class: "screen main", key: "map" },
    h("div", { class: "plot", ref: showDisplay },
      h("canvas", { "aria-hidden": true }),
      agents().filter(({ coordinates }) => !coordinates).map((agent) =>
        h("button", { key: agent.id, "data-agent": agent.id, class: `node ${styleOf(agent)}`, "aria-pressed": agent === selected(), tabIndex: -1, onClick: () => open(agent) },
          iconFor(agent), h("span", null, h("b", null, agent.name), h("em", null, `${wordFor(agent)}${helping(agent) > 0 ? `, ${plural(helping(agent), "helper")}` : ""}`)))),
      core(),
      captions() ?? h("p", { class: "how" }, h("span", null, "The closer to the middle, the more an agent needs you."), h("span", null, "Each part of the circle is one of your tools."))),
    raceStrip());

const team = () => h("div", { class: "screen main", key: "team" }, teamBoard(), captions(), raceStrip());

const viewTab = (which: "map" | "team", label: string) =>
  h("button", { "aria-pressed": middleView() === which, title: "Switch with O", onClick: () => void call("setLayout", { middle: which }) }, label);

const middle = () =>
  h("section", { class: "middle", "aria-label": "Main display" },
    h("div", { class: "tag", title: coordinator()?.task }, h("h2", null, coordinator() ? firstLine(coordinator()!.task) : agents().length > 0 ? "Your agents" : "Nothing started yet"),
      h("div", { class: "views", role: "group", "aria-label": "What is in the middle" }, viewTab("map", "Map"), viewTab("team", "Team"))),
    middleView() === "map" ? map() : team());

let shown: HTMLElement | undefined;
function showDisplay(box: HTMLElement | null): void {
  if (!box || box === shown) return;
  shown = box;
  startDisplay(box);
}

// ---------- The desk ----------

function answer(give: (request: RequestView) => void): void {
  const [request] = shownRequests();
  if (request) give(request);
  else if (view.desk?.requests.length) showNext();
}

const key = (label: string, letter: string, press: () => void, isOn = true, look = "") =>
  h("button", { class: `key ${look}`, "aria-disabled": !isOn, onClick: () => isOn && press() }, h("span", null, label), h("kbd", null, letter));

function desk(): ComponentChild {
  const { text, about, agent } = headline();
  const [request] = shownRequests();
  const current = selected();
  const { autopilot } = view.desk!;
  // While someone asks something, answering that comes first.
  const step = view.desk!.requests.length === 0 && !autopilot?.plan && firstStep();
  return h("footer", { class: "desk" },
    h("div", { class: "screen lead" },
      h("div", null, h("b", null, text), about && h("span", null, about)),
      step || (agent && agent !== selected() && h("button", { class: "go", onClick: () => open(agent) }, h("span", null, "Show"), h("kbd", null, "N")))),
    h("div", { class: "keys" },
      talkKey(),
      key(request && ui.armed?.number === request.number ? "Confirm" : "Approve", "A", () => answer(approve), Boolean(view.desk?.requests.length), request && ui.armed?.number === request.number ? "all" : "yes"),
      key("Refuse", "R", () => answer(refuse), Boolean(request)),
      key("Stop", "S", () => stop(), current && canStop(current)),
      key("Auto", autopilot ? `P, ${autopilot.left} left` : "P", toggleAutopilot, true, autopilot ? "down" : ""),
      key("Launch", "L", () => change({ dialog: "launch" })),
      key("Log", "G", () => toggleDrawer("log"), true, ui.drawer === "log" ? "down" : ""),
      key("Command", "C", () => toggleDrawer("command"), true, ui.drawer === "command" ? "down" : ""),
      key("Stop all", "Shift S", stopAll, agents().some(canStop), "all")));
}

// ---------- Dialogs ----------

const shut = () => {
  if (ui.dialog === "new") void call("sawNew");
  change({ dialog: ui.dialog === "picture" ? ui.picture?.from : undefined, ...((ui.dialog === "memory" || ui.dialog === "pool") && { note: "" }) });
};

const modelBox = (form: HTMLFormElement) => form.elements.namedItem("model") as HTMLInputElement;
/** The person can name another model or choose another tool now. */
const asIfNew = (event: Event) => modelBox((event.currentTarget as HTMLInputElement).form!).setCustomValidity("");

function launch(event: Event): void {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const { task, tool, model } = Object.fromEntries(new FormData(form)) as Record<string, string>;
  if (!task?.trim()) return;
  if (ui.kind === "several") return void launchSeveral(task, tool!);
  const names = view.tools.find(({ id }) => id === tool)?.byName;
  if (ui.kind === "one" && names && !model?.trim()) {
    modelBox(form).setCustomValidity(`This only works with one that you name here, such as ${names[0]}.`);
    return void form.reportValidity();
  }
  shut();
  if (ui.kind === "race") {
    change({ selected: undefined, tab: "activity" });
    return void call("say", task.trim(), { isRace: true }).then((note) => note && change({ note }));
  }
  void run("launch", "--tool", tool!, ...(model?.trim() ? ["--model", model.trim()] : []), "--", task.trim());
}

/** One agent for each line. Without a tool, they take turns, so that no plan runs out before the others. */
async function launchSeveral(tasks: string, tool: string): Promise<void> {
  const tools = tool ? [tool] : mainTools().filter(({ isLast }) => !isLast).map(({ id }) => id);
  if (tools.length === 0) tools.push(view.desk!.tool ?? "claude");
  const lines = tasks.split("\n").map((line) => line.trim()).filter(Boolean);
  shut();
  void call("setLayout", { middle: "team" });
  // One after the other, so that they keep the order of their lines.
  for (const [index, line] of lines.entries()) await run("launch", "--tool", tools[index % tools.length]!, "--", line);
}

/** Which tools a race runs on, for a person who thinks about one. */
function aboutRacers(): string {
  const ready = mainTools().filter(({ isLast }) => !isLast).map(({ name }) => name);
  if (ready.length > 1) return `Each result is tested by the other tool, because another model finds other faults.`;
  return `Only ${ready[0] ?? "one tool"} is ready, so it races against itself. With a second tool, each result would be tested by the other one.`;
}

const choice = (kind: typeof ui.kind, title: string, about: string) =>
  h("label", { class: "choice" },
    h("input", { type: "radio", name: "kind", checked: ui.kind === kind, onChange: () => change({ kind }) }), h("span", null, h("b", null, title), about));

const launchForm = () => {
  const isRace = ui.kind === "race";
  const isSeveral = ui.kind === "several";
  return h("form", { onSubmit: launch },
    h("h2", null, "Launch"),
    h("div", { class: "choices", role: "radiogroup", "aria-label": "What to launch" },
      choice("one", "One agent", "It works on one task, apart from Teletraan and its agents."),
      choice("several", "Several agents", "Each line is a task for an agent of its own. Four work at once, and the rest wait in line."),
      choice("race", "A race", "Two agents do the same task. Others try to break each result, and Teletraan takes the better one. It uses several times as much of your plans.")),
    h("label", { for: "task" }, isRace ? "What should they do?" : isSeveral ? "Their tasks, one to a line" : "What should it do?"), h("textarea", { id: "task", name: "task", rows: isSeveral ? 5 : 3, autofocus: true }),
    isRace ? h("p", { class: "hint" }, aboutRacers()) : [
      h("label", { for: "tool" }, "Which tool?"),
      h("select", { id: "tool", name: "tool", key: ui.kind, onChange: asIfNew },
        isSeveral && h("option", { value: "" }, "Take turns between your tools"),
        view.tools.map(({ id, name, state, setUp, byName }) => h("option", { value: id, disabled: state !== "ready" && !(byName && !isSeveral), selected: !isSeveral && state === "ready" && id === view.desk?.tool }, state === "ready" ? name : `${name} (${byName ? `only ${listed(byName)}` : setUp && state === "signed out" ? "not set up" : state})`))),
      !isSeveral && [h("label", { for: "model" }, "Which model? Leave this empty for the tool’s own choice."), h("input", { id: "model", name: "model", spellcheck: false, autocomplete: "off", onInput: asIfNew })],
    ],
    h("div", { class: "actions" }, h("button", { class: "go" }, isRace ? "Start the race" : isSeveral ? "Launch them" : "Launch"), h("button", { type: "button", onClick: shut }, "Cancel")));
};

const keySheet = [
  ["Space", "Hold it and talk, or tap it and then talk. Say “help” to hear what you can say."], ["N", "Show the next agent that needs you"], ["A, R", "Approve or refuse. What can’t be undone takes a second press."], ["S", "Stop the open agent. Its files stay."], ["Shift S", "Stop every agent at once"],
  ["1 to 9", "Do one of the next steps on the list"], ["P", "Autopilot: Teletraan goes on with its own best idea, for 5 steps"],
  ["O", "The map or the team board in the middle"], ["F", "Give the panel on the right the whole width, and back"], ["Ctrl + −", "Make everything bigger or smaller. Ctrl 0 has it follow the window."], ["T", "Write to the open agent"], ["H", "Back to Teletraan"], ["B", "Your builds on GitHub"], ["J, K", "Next or previous agent"], ["V", "Activity, changes or limits of the open agent"], ["L, G, C", "Launch an agent or a race, log, command line"], ["I", "What Teletraan keeps in mind for later jobs"], ["M", "Turn the voice on or off. It says when an agent needs you."], ["Esc", "Forget what you said, leave a text box, or close what is open"],
] as const;
const help = () => [
  h("h2", { tabIndex: -1, autofocus: true }, "Keys"),
  h("dl", null, keySheet.map(([keys, about]) => h("div", null, h("dt", null, keys), h("dd", null, about)))),
  h("h3", null, "The main display"),
  h("p", null, "Teletraan I is in the middle. The closer an agent is to it, the more it needs you. Each part of the circle is one of your tools, and its rim shows how much is left of your plan with it, if the tool says. A dashed line is an agent that works for Teletraan. A dotted red line means that two agents changed the same file."),
  h("div", { class: "actions" }, h("button", { class: "go", onClick: shut }, "Close")),
];

const toolsPage = () => [h("h2", null, "Your tools"), h("p", { class: "quiet" }, "Each tool signs in with its own program, in your browser. Teletraan I never sees a password."), toolList(), h("div", { class: "actions" }, h("button", { onClick: shut }, "Close"))];

/** Each drawing calls this, because one that was closed a moment ago can be asked for again before it is gone. */
function showDialog(dialog: HTMLDialogElement | null): void {
  if (dialog && !dialog.open) dialog.showModal();
}
const dialog = () => h("dialog", { class: "screen", key: ui.dialog, ref: (dialog: HTMLDialogElement | null) => showDialog(dialog), onClose: shut }, { launch: launchForm, race: racePage, tools: toolsPage, help, push: pushForm, picture: () => picturePage(shut), talk: talkPage, memory: () => memoryPage(shut), pool: () => poolPage(shut), new: () => newPage(shut), phone: () => phonePage(shut) }[ui.dialog!](), captions());

// ---------- Everything together ----------

/** The top of a drive has no name of its own. */
const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** What a window shows before the person has chosen a project, or while it opens. */
const start = () => {
  // Until that is known, everything is where it is for most people, so that nothing moves under the finger.
  const isReady = isAnyReady() || isLooking();
  const tools = h("section", { class: "screen" },
    h("h2", null, isAnyReady() ? "Your tools" : firstTitle()),
    !isReady && h("p", null, `Teletraan I has no account of its own. It runs on ${toolNames("disjunction", false)}, with your own subscription, and one is enough. ${toolNames("conjunction", true)} can help it then. Each signs in with its own program, in your browser. Teletraan I never sees a password. Without a subscription, it can work with free AIs.`),
    toolList());
  const folder = h("section", { class: "screen" },
    isReady && mark(true),
    h("h2", null, isReady ? "Which folder shall we work on?" : "Then, choose a folder"),
    h("p", null, "Any folder will do: a project, an empty one, or a whole drive. Agents work on copies. Your own files change only when you say so, and you can take that back."),
    h("div", { class: "actions" }, h("button", { class: isReady ? "go" : "", onClick: () => void openProject() }, "Choose a folder")),
    view.recent.length > 0 && h("ul", null, view.recent.map((path) => h("li", null, h("button", { onClick: () => void openProject(path) }, h("b", null, nameOf(path)), h("small", null, path))))));
  return view.opening ? h("main", { class: "start opening" }, h("section", { class: "screen" }, mark(true), h("h2", null, `Opening ${nameOf(view.opening)}`))) :
    // A new one starts at its top, where the next thing to do is.
    h("main", { class: "start", key: isReady ? "folder" : "tools" }, isReady ? [folder, tools] : [tools, folder]);
};

/** These pages show it themselves, because they lie on top of this. */
const note = () => ui.note && ui.dialog !== "memory" && ui.dialog !== "pool" && h("div", { class: "screen note", role: "status" }, h("p", null, ui.note), h("button", { class: "small", onClick: () => change({ note: "" }) }, "Close"));

const everything = () => [
  hood(),
  view.desk ? h("main", { class: `${ui.drawer ? "with-drawer" : ""} ${ui.isWide ? "wide-panel" : ""}`, style: widths() }, bank(), splitter("left"), middle(), splitter("right"), panel()) : start(),
  view.desk && ui.drawer && drawer(),
  note(),
  view.desk && desk(),
  ui.dialog && dialog(),
];

/** Whether the console is still powering up. That happens once per window. */
let isWaking = true;
let wakesUntil: number | undefined;

function draw(): void {
  if (view.desk) wakesUntil ??= window.setTimeout(() => change(void (isWaking = false)), 2200);
  // Lists that stand at their end stay there when something is added.
  const lists = () => [...document.querySelectorAll<HTMLElement>("[data-follow=true]")];
  const left = new Set(lists().filter(({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight > 40));
  render(h("div", { class: `console ${isWaking ? "waking" : ""}` }, everything()), document.body);
  for (const list of lists()) if (!left.has(list)) list.scrollTop = list.scrollHeight;
}

// ---------- Keys ----------

const step = (by: number) => {
  const list = agents();
  const next = list[(list.indexOf(selected()!) + by + list.length) % list.length];
  if (next) open(next);
};
const keys: Record<string, () => void> = {
  a: () => answer(approve), r: () => answer(refuse), s: () => stop(), S: stopAll, n: showNext, j: () => step(1), k: () => step(-1),
  l: () => change({ dialog: "launch" }), g: () => toggleDrawer("log"), c: () => toggleDrawer("command"), h: () => change({ selected: undefined, tab: "activity" }),
  t: () => document.querySelector<HTMLElement>("#message")?.focus(), "?": () => change({ dialog: "help" }), p: toggleAutopilot, m: () => void toggleVoice(), b: showBuilds, i: showMemory,
  o: switchMiddle, f: () => change({ isWide: !ui.isWide }),
  v: () => change({ tab: ({ activity: "changes", changes: "limits", limits: "activity" } as const)[ui.tab] }),
};

/** Whether the person got to where they are with the Tab key. Then Space presses the button there. */
let isTabbing = false;
/** Whether Space is for talking, and not for a text or a button. */
const isForTalk = (target: HTMLElement) =>
  view.desk !== undefined && !(ui.dialog === "talk" && view.speech.state !== "ready") && (target.matches("textarea#message") ? (target as HTMLTextAreaElement).value === "" : !target.matches("input, textarea, select") && !isTabbing);

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  const isTyping = target.matches("input, textarea, select");
  isTabbing = event.key === "Tab" || (isTabbing && [" ", "Enter", "Shift", "ArrowUp", "ArrowDown"].includes(event.key));
  if (event.key === "Escape" && ui.talk) {
    event.preventDefault();
    return cancel();
  }
  if (event.key === " " && !event.ctrlKey && !event.metaKey && !event.altKey && isForTalk(target)) {
    event.preventDefault();
    if (!event.repeat) press();
    return;
  }
  if (event.key === "Escape" && !ui.dialog) {
    if (isTyping) target.blur();
    else change(ui.armed ? { armed: undefined } : ui.note ? { note: "" } : { drawer: undefined });
  }
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  // Enter says no here, because somebody can press that before a slow computer shows the question.
  if (ui.dialog === "push" && event.key === "y") return void push();
  if (ui.dialog === "picture" && event.key === "ArrowRight") return turn(1);
  if (ui.dialog === "picture" && event.key === "ArrowLeft") return turn(-1);
  if (isTyping || ui.dialog || !view.desk) return;
  const act = /^[1-9]$/.test(event.key) ? () => pressNumber(event.key) : Object.hasOwn(keys, event.key) ? keys[event.key] : undefined;
  if (!act) return;
  event.preventDefault();
  act();
});
document.addEventListener("keyup", (event) => event.key === " " && release());
document.addEventListener("pointerdown", () => (isTabbing = false));

/** Shows on the display what just happened. */
function onEntry(entry: Entry): void {
  kick(entry.agent);
  tell(entry);
  if (entry.type === "launched") requestAnimationFrame(() => spark(entry.agent, true));
  if (entry.type === "told") {
    const from = agents().find(({ name }) => name === entry.by);
    if (from && !from.coordinates) spark(from.id, false);
    else spark(entry.agent, true);
  }
  if (entry.type === "approval") spark(entry.agent, true, !entry.answer.allow);
  if (ui.drawer === "log") void search();
}

document.documentElement.style.setProperty("--metal-tile", `url(${metalTile()})`);
begin(draw, onEntry, (before) => {
  tellBuilds(before);
  if (before.isNew.length === 0 && view.isNew.length > 0) ui.dialog ??= "new";
});
setInterval(() => document.hidden || drawPulses(agents()), 110);
