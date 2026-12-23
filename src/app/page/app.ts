import { h, render, type ComponentChild } from "preact";
import type { Entry } from "../../core.ts";
import type { AgentView } from "../view.ts";
import { board, push, pushForm, showBuilds, summary } from "./builds.ts";
import { sendWave, spark, startDisplay } from "./display.ts";
import { metalTile } from "./metal.ts";
import { firstStep, planned, pressNumber, toggleAutopilot } from "./next.ts";
import { approve, panel, refuse, shownRequests } from "./panel.ts";
import { drawPulses, firstLine, icon, iconFor, kick, lookOf, mark, styleOf, wordFor } from "./parts.ts";
import { agents, begin, call, change, coordinator, firstTitle, isAnyReady, isLooking, needy, plural, run, selected, toolName, ui, view } from "./state.ts";
import { toolList } from "./tools.ts";
import { tell, tellBuilds, toggleVoice } from "./voice.ts";

// The console: the hood on top, the agents, the main display and the panel in the middle, and the desk with the keys below.

const isBusy = ({ standing }: AgentView) => ["working", "needs you", "in line"].includes(standing);
const open = (agent: AgentView) => change({ selected: agent.id, armed: undefined, tab: lookOf(agent) === "to look over" ? "changes" : "activity" });

// ---------- The hood ----------

const hood = () =>
  h("header", { class: "hood" },
    h("div", { class: "brand" }, mark(), h("h1", null, "Teletraan I")),
    view.desk && h("button", { class: "cap project", title: `${view.desk.project.path}\nOpen another project`, onClick: () => void openProject() }, h("small", null, "Project"), h("b", null, view.desk.project.name)),
    h("button", { class: "logins screen", title: "Your tools, and how to sign in", onClick: () => change({ dialog: "tools" }) },
      view.tools.filter(({ state }) => state !== "not installed").map(({ id, name, state }) =>
        h("span", { key: id, class: state.replaceAll(" ", "-") }, icon(state === "ready" ? "finished" : state === "looking" ? "working" : "needs you"), name)),
      view.tools.every(({ state }) => state === "not installed") && h("span", null, "No tools found")),
    h("button", { class: "cap", "aria-pressed": view.speaks, title: "Says out loud when an agent needs you", onClick: () => void toggleVoice() }, "Voice"),
    h("button", { class: "cap", onClick: () => change({ dialog: "help" }) }, "Help"));

async function openProject(path?: string): Promise<void> {
  change({ note: (await call("openProject", path)) ?? ui.note });
}

// ---------- The agents ----------

const tile = (agent: AgentView) =>
  h("li", { key: agent.id, class: agent.coordinates ? "wide" : "" },
    h("button", { class: `tile ${styleOf(agent)}`, "aria-pressed": agent === selected(), onClick: () => open(agent) },
      h("span", { class: "top" }, h("b", null, agent.name), h("small", null, toolName(agent.provider))),
      h("span", { class: "now" }, h("span", { class: "standing" }, iconFor(agent), wordFor(agent)), h("canvas", { "data-pulse": agent.id, "aria-hidden": true })),
      h("span", { class: "task" }, firstLine(agent.task)),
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
  const working = agents().filter(({ standing }) => standing === "working");
  const left = view.desk?.autopilot?.left;
  const then = left === undefined ? "Nobody needs you." : `Autopilot takes ${plural(left, "more step")} after this.`;
  if (working.length > 0) return { text: "All calm", about: `${working.length === 1 ? `${working[0]!.name} is` : `${working.length} agents are`} working. ${then}` };
  if (builds?.state === "running") return { text: "All calm", about: `The build of ${builds.branch} is running, ${summary(builds)}.${left === undefined ? "" : " Autopilot waits for it."}` };
  if (agents().length > 0) return { text: "All calm", about: "Nobody is working. Say what should happen next." };
  if (isLooking()) return { text: "Getting ready", about: `${firstTitle()}.` };
  return isAnyReady() ? { text: "Ready when you are", about: "Say what you want done." } : { text: "One step to go", about: view.tools.some(({ state }) => state === "signed out") ? "Sign in to one of your tools." : "Get one of the tools that agents run on." };
}

function core(): ComponentChild {
  const asking = view.desk?.requests.length ?? 0;
  const stuck = agents().filter(({ standing, onTeam }) => standing === "stuck" && !onTeam).length;
  const lead = coordinator();
  const [look, content] = asking > 0
    ? ["hot", [h("b", null, asking), h("span", null, asking === 1 ? "needs you" : "need you")]]
    : stuck > 0
      ? ["bad", [h("b", null, stuck), h("span", null, "stuck")]]
      : ["", [mark(lead?.standing === "working" || lead?.standing === "leading"), h("span", null, lead ? wordFor(lead) : isAnyReady() ? "Ready" : isLooking() ? "Getting ready" : view.tools.some(({ state }) => state === "signed out") ? "Sign in" : "Get a tool")]];
  return h("button", { class: `core ${look}`, title: "Show what needs you, or Teletraan I", onClick: () => (isAnyReady() ? showNext() : change({ dialog: "tools" })) }, content);
}

const middle = () =>
  h("section", { class: "middle", "aria-label": "Main display" },
    h("div", { class: "tag", title: coordinator()?.task }, h("h2", null, coordinator() ? firstLine(coordinator()!.task) : "Nothing started yet")),
    h("div", { class: "screen main" },
      h("div", { class: "plot", ref: showDisplay },
        h("canvas", { "aria-hidden": true }),
        agents().filter(({ coordinates }) => !coordinates).map((agent) =>
          h("button", { key: agent.id, "data-agent": agent.id, class: `node ${styleOf(agent)}`, "aria-pressed": agent === selected(), tabIndex: -1, onClick: () => open(agent) },
            iconFor(agent), h("span", null, h("b", null, agent.name), h("em", null, wordFor(agent))))),
        core()),
      h("p", { class: "how" }, h("span", null, "The closer to the middle, the more an agent needs you."), h("span", null, "Each part of the circle is one of your tools."))));

let shown: HTMLElement | undefined;
function showDisplay(box: HTMLElement | null): void {
  if (!box || box === shown) return;
  shown = box;
  startDisplay(box);
}

/** Goes to the next agent that needs the person, or to the coordinator. */
function showNext(): void {
  const list = needy();
  const next = list[(list.findIndex((agent) => agent === selected()) + 1) % list.length] ?? coordinator();
  if (next) open(next);
}

// ---------- The drawer: the log, or the command line ----------

let found: { at: string; text: string }[] = [];
async function search(words = ""): Promise<void> {
  found = (await call("searchLog", words)) ?? [];
  change();
}

const typedBefore: string[] = [];
let back = 0;
async function type(event: Event): Promise<void> {
  event.preventDefault();
  const box = (event.currentTarget as HTMLFormElement).querySelector("input")!;
  const line = box.value.trim();
  if (!line) return;
  box.value = "";
  typedBefore.push(line);
  back = 0;
  change({ lines: [...ui.lines, { typed: true, text: line }] });
  const login = line.match(/^\/?login\b\s*(\S*)/);
  if (login) {
    const isGitHub = login[1] === "github";
    if (isGitHub) void call("signIn", "github");
    else view.tools.filter(({ id, state }) => (login[1] ? id === login[1] : state === "signed out")).forEach(({ id }) => void call("signIn", id));
    return change({ lines: [...ui.lines, { typed: false, text: isGitHub ? "The code for GitHub is on the screen called Builds." : "Finish signing in, in your browser." }] });
  }
  const text = (await call("type", line)) ?? "";
  change({ lines: [...ui.lines, ...(text ? [{ typed: false, text }] : [])] });
}
/** Brings back what was typed before, with the arrow keys. */
function recall(event: KeyboardEvent): void {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  back = Math.max(0, Math.min(typedBefore.length, back + (event.key === "ArrowUp" ? 1 : -1)));
  (event.currentTarget as HTMLInputElement).value = back > 0 ? typedBefore.at(-back)! : "";
}

const drawer = () =>
  h("section", { class: "screen drawer", key: ui.drawer, "aria-label": ui.drawer === "log" ? "Log" : "Command line" },
    h("header", null,
      h("h2", null, ui.drawer === "log" ? "Log" : "Command line"),
      ui.drawer === "log" && h("input", { id: "search", placeholder: "Search everything that ever happened", "aria-label": "Search the log", spellcheck: false, onInput: (event: Event) => void search((event.currentTarget as HTMLInputElement).value) }),
      h("button", { class: "small", onClick: () => change({ drawer: undefined }) }, "Close")),
    ui.drawer === "log"
      ? h("div", { class: "lines", "data-follow": true }, found.map(({ at, text }) => h("p", null, h("time", null, new Date(at).toLocaleString()), text)), found.length === 0 && h("p", null, "Nothing in the log matches that."))
      : [
          h("div", { class: "lines", "data-follow": true }, ui.lines.length === 0 && h("p", null, "Everything the app can do works here too, with the same commands as in your terminal. Type /help to see them."), ui.lines.map(({ typed, text }) => h("p", { class: typed ? "typed" : "" }, text))),
          h("form", { onSubmit: type }, h("span", null, "teletraan"), h("input", { id: "command", "aria-label": "Command", spellcheck: false, autocomplete: "off", onKeyDown: recall })),
        ]);

function toggle(which: "log" | "command"): void {
  change({ drawer: ui.drawer === which ? undefined : which });
  if (ui.drawer === "log") void search();
  requestAnimationFrame(() => document.querySelector<HTMLElement>(".drawer input")?.focus());
}

// ---------- The desk ----------

function stop(): void {
  const agent = selected();
  if (agent && (isBusy(agent) || agent.standing === "leading")) void run("stop", agent.name);
}
function stopAll(): void {
  if (!agents().some((agent) => isBusy(agent) || agent.standing === "leading")) return;
  sendWave();
  void run("stop", "all");
}
function answer(give: typeof approve): void {
  const [request] = shownRequests();
  if (request) give(request);
  else if (view.desk?.requests.length) showNext();
}

const key = (label: string, letter: string, press: () => void, isOn = true, look = "") =>
  h("button", { class: `key ${look}`, "aria-disabled": !isOn, onClick: () => isOn && press() }, h("span", null, label), h("kbd", null, letter));

function desk(): ComponentChild {
  const { text, about, agent } = headline();
  const [request] = shownRequests();
  const isAnyBusy = agents().some((agent) => isBusy(agent) || agent.standing === "leading");
  const current = selected();
  const canStop = current && (isBusy(current) || current.standing === "leading");
  const { autopilot } = view.desk!;
  // While someone asks something, answering that comes first.
  const step = view.desk!.requests.length === 0 && !autopilot?.plan && firstStep();
  return h("footer", { class: "desk" },
    h("div", { class: "screen lead" },
      h("div", null, h("b", null, text), about && h("span", null, about)),
      step || (agent && agent !== selected() && h("button", { class: "go", onClick: () => open(agent) }, h("span", null, "Show"), h("kbd", null, "N")))),
    h("div", { class: "keys" },
      key(request && ui.armed?.number === request.number ? "Confirm" : "Approve", "A", () => answer(approve), Boolean(view.desk?.requests.length), request && ui.armed?.number === request.number ? "all" : "yes"),
      key("Refuse", "R", () => answer(refuse), Boolean(request)),
      key("Stop", "S", stop, Boolean(canStop)),
      key("Auto", autopilot ? `P, ${autopilot.left} left` : "P", toggleAutopilot, true, autopilot ? "down" : ""),
      key("Launch", "L", () => change({ dialog: "launch" })),
      key("Log", "G", () => toggle("log"), true, ui.drawer === "log" ? "down" : ""),
      key("Command", "C", () => toggle("command"), true, ui.drawer === "command" ? "down" : ""),
      key("Stop all", "Shift S", stopAll, isAnyBusy, "all")));
}

// ---------- Dialogs ----------

const shut = () => change({ dialog: undefined });

function launch(event: Event): void {
  event.preventDefault();
  const { task, tool, model } = Object.fromEntries(new FormData(event.currentTarget as HTMLFormElement)) as Record<string, string>;
  if (!task?.trim()) return;
  shut();
  void run("launch", "--tool", tool!, ...(model?.trim() ? ["--model", model.trim()] : []), "--", task.trim());
}

const launchForm = () =>
  h("form", { onSubmit: launch },
    h("h2", null, "Launch an agent yourself"),
    h("p", { class: "quiet" }, "It works on one task, apart from Teletraan and its agents."),
    h("label", { for: "task" }, "What should it do?"), h("textarea", { id: "task", name: "task", rows: 3, autofocus: true }),
    h("label", { for: "tool" }, "Which tool?"),
    h("select", { id: "tool", name: "tool" }, view.tools.map(({ id, name, state }) => h("option", { value: id, disabled: state !== "ready", selected: state === "ready" && id === view.desk?.tool }, state === "ready" ? name : `${name} (${state})`))),
    h("label", { for: "model" }, "Which model? Leave this empty for the tool’s own choice."), h("input", { id: "model", name: "model", spellcheck: false, autocomplete: "off" }),
    h("div", { class: "actions" }, h("button", { class: "go" }, "Launch"), h("button", { type: "button", onClick: shut }, "Cancel")));

const keySheet = [
  ["N", "Show the next agent that needs you"], ["A, R", "Approve or refuse. What can’t be undone takes a second press."], ["S", "Stop the open agent. Its files stay."], ["Shift S", "Stop every agent at once"],
  ["1 to 9", "Do one of the next steps on the list"], ["P", "Autopilot: Teletraan goes on with its own best idea, for 5 steps"],
  ["T", "Write to the open agent"], ["H", "Back to Teletraan"], ["B", "Your builds on GitHub"], ["J, K", "Next or previous agent"], ["V", "Activity, changes or limits of the open agent"], ["L, G, C", "Launch, log, command line"], ["M", "Turn the voice on or off. It says when an agent needs you."], ["Esc", "Leave a text box, or close what is open"],
] as const;
const help = () => [
  h("h2", null, "Keys"),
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
const dialog = () => h("dialog", { class: "screen", key: ui.dialog, ref: (dialog: HTMLDialogElement | null) => showDialog(dialog), onClose: shut }, { launch: launchForm, tools: toolsPage, help, push: pushForm }[ui.dialog!]());

// ---------- Everything together ----------

/** The top of a drive has no name of its own. */
const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** What a window shows before the person has chosen a project, or while it opens. */
const start = () => {
  // Until that is known, everything is where it is for most people, so that nothing moves under the finger.
  const isReady = isAnyReady() || isLooking();
  const tools = h("section", { class: "screen" },
    h("h2", null, isAnyReady() ? "Your tools" : firstTitle()),
    !isReady && h("p", null, "Teletraan I has no account of its own. It runs on the tools of your own subscriptions, and one is enough. Each signs in with its own program, in your browser. Teletraan I never sees a password."),
    toolList());
  const folder = h("section", { class: "screen" },
    isReady && mark(true),
    h("h2", null, isReady ? "Which folder shall we work on?" : "Then, choose a folder"),
    h("p", null, "Any folder will do: a project, an empty one, or a whole drive. Agents work on copies. Your own files change only when you say so, and you can take that back."),
    h("div", { class: "actions" }, h("button", { class: isReady ? "go" : "", onClick: () => void openProject() }, "Choose a folder")),
    view.recent.length > 0 && h("ul", null, view.recent.map((path) => h("li", null, h("button", { onClick: () => void openProject(path) }, h("b", null, nameOf(path)), h("small", null, path))))));
  return view.opening ? h("main", { class: "start opening" }, h("section", { class: "screen" }, mark(true), h("h2", null, `Opening ${nameOf(view.opening)}`))) :
    h("main", { class: "start" }, isReady ? [folder, tools] : [tools, folder]);
};

const note = () => ui.note && h("div", { class: "screen note", role: "status" }, h("p", null, ui.note), h("button", { class: "small", onClick: () => change({ note: "" }) }, "Close"));

const everything = () => [
  hood(),
  view.desk ? h("main", { class: ui.drawer ? "with-drawer" : "" }, bank(), middle(), panel()) : start(),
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
  a: () => answer(approve), r: () => answer(refuse), s: stop, S: stopAll, n: showNext, j: () => step(1), k: () => step(-1),
  l: () => change({ dialog: "launch" }), g: () => toggle("log"), c: () => toggle("command"), h: () => change({ selected: undefined, tab: "activity" }),
  t: () => document.querySelector<HTMLElement>("#message")?.focus(), "?": () => change({ dialog: "help" }), p: toggleAutopilot, m: () => void toggleVoice(), b: showBuilds,
  v: () => change({ tab: ({ activity: "changes", changes: "limits", limits: "activity" } as const)[ui.tab] }),
};

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  const isTyping = target.matches("input, textarea, select");
  if (event.key === "Escape" && !ui.dialog) {
    if (isTyping) target.blur();
    else change(ui.armed ? { armed: undefined } : ui.note ? { note: "" } : { drawer: undefined });
  }
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  // Enter says no here, because somebody can press that before a slow computer shows the question.
  if (ui.dialog === "push" && event.key === "y") return void push();
  if (isTyping || ui.dialog || !view.desk) return;
  const press = /^[1-9]$/.test(event.key) ? () => pressNumber(event.key) : Object.hasOwn(keys, event.key) ? keys[event.key] : undefined;
  if (!press) return;
  event.preventDefault();
  press();
});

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
  if (ui.drawer === "log") void search(document.querySelector<HTMLInputElement>("#search")?.value);
}

document.documentElement.style.setProperty("--metal-tile", `url(${metalTile()})`);
begin(draw, onEntry, tellBuilds);
setInterval(() => document.hidden || drawPulses(agents()), 110);
