import { h, type ComponentChild } from "preact";
import type { Entry } from "../../core.ts";
import type { Answer } from "../../types.ts";
import type { AgentView, ChangeView, RequestView } from "../view.ts";
import { buildsPanel } from "./builds.ts";
import { nextList } from "./next.ts";
import { firstLine, icon, pill, written } from "./parts.ts";
import { agents, call, canSignIn, change, coordinator, isAnyReady, listed, plural, requestsOf, run, selected, settling, toolName, trailOf, ui, view } from "./state.ts";
import { toolList } from "./tools.ts";

// The panel on the right: one agent, or the coordinator. What it said and did, its changes, and what it asks.

const time = (at: string | Date) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const nameOf = (id: string) => agents().find((agent) => agent.id === id)?.name ?? "It";

// ---------- Requests ----------

const isSettled = ({ number }: RequestView) => Date.now() - (ui.seen.get(number) ?? Infinity) >= settling;
const isArmed = ({ number }: RequestView) => ui.armed?.number === number;

/** Requests that the open panel shows, oldest first. The coordinator's panel shows those of every agent. */
export function shownRequests(): RequestView[] {
  const agent = selected();
  return !agent || agent.coordinates ? view.desk?.requests ?? [] : requestsOf(agent);
}

/** Notes when the end of a request came on screen, so that nobody approves something they saw only half of. */
const watcher = new IntersectionObserver((marks) => {
  for (const { isIntersecting, target } of marks) {
    const number = Number((target as HTMLElement).dataset.end);
    if (!isIntersecting || ui.seen.has(number)) continue;
    ui.seen.set(number, Date.now());
    setTimeout(change, settling + 20);
  }
});
const watch = (element: HTMLElement | null) => element && watcher.observe(element);

export function approve(request: RequestView): void {
  if (!ui.seen.has(request.number)) return document.querySelector(".ask > div")?.scrollBy({ top: 200, behavior: "smooth" });
  if (!isSettled(request)) return;
  // What can't be undone takes two separate presses.
  if (request.risks.length > 0) {
    if (!isArmed(request)) {
      const armed = { number: request.number, at: Date.now() };
      setTimeout(() => ui.armed === armed && change({ armed: undefined }), 7000);
      return change({ armed });
    }
    if (Date.now() - ui.armed!.at < 500) return;
  }
  change({ armed: undefined });
  void run("approve", String(request.number), ...(request.risks.length > 0 ? ["--yes"] : []));
}

/** Allows it now, and the same command from now on until the job is done. Only offered for one that the person allowed before. */
function approveEveryTime(request: RequestView): void {
  if (isSettled(request)) void run("approve", String(request.number), "--always");
}

export function refuse(request: RequestView): void {
  const why = document.querySelector<HTMLInputElement>("#why");
  void run("refuse", String(request.number), ...(why?.value.trim() ? [why.value.trim()] : []));
  if (why) why.value = "";
  change({ armed: undefined });
}

const wants: Record<string, string> = { "command": "wants to run a command", "file change": "wants to change a file outside its copy", "plan": "has a plan, and waits for your word" };

/** Letters that can pass for Latin ones. The odd parts after a split are these letters. */
const lookAlikes = /([\p{Script=Cyrillic}\p{Script=Greek}]+)/u;

function requestCard(request: RequestView, more: number): ComponentChild {
  const { number, agent, action, detail, reason, risks, isRepeat, asksFirst, until } = request;
  const canApprove = isSettled(request);
  return h("section", { class: "ask", key: number, "aria-labelledby": "asks" },
    h("div", null,
      risks.length > 0 && h("p", { class: "risks" }, risks.map((risk) => h("span", null, icon(risk), risk[0]!.toUpperCase() + risk.slice(1)))),
      h("h3", { id: "asks" }, `${nameOf(agent)} ${wants[action] ?? `wants to use ${action}`}${action === "command" && !asksFirst ? " outside its limits" : ""}`),
      h("pre", null, detail.split(lookAlikes).map((part, index) => (index % 2 ? h("mark", null, part) : part))),
      h("i", { "data-end": number, ref: watch }),
      reason && h("p", null, h("b", null, "It says: "), reason),
      risks.length > 0 && h("p", null, "Look twice. To approve this, you press twice."),
      isRepeat && h("p", null, "You allowed this before. With “Every time”, it runs without asking until this job is done, even if the agent changes the files behind it."),
      until && h("p", null, `Autopilot refuses this at ${time(new Date(until))} and goes on, unless you answer before.`),
      more > 0 && h("p", { class: "more" }, `${plural(more, "more request")} after this one.`)),
    h("div", { class: "actions" },
      h("button", { class: `go ${isArmed(request) ? "armed" : ""}`, disabled: !canApprove, onClick: () => approve(request) },
        isArmed(request) ? "Press again" : canApprove || ui.seen.has(number) ? "Approve once" : "Read to the end"),
      isRepeat && h("button", { disabled: !canApprove, onClick: () => approveEveryTime(request) }, "Every time"),
      h("button", { onClick: () => refuse(request) }, "Refuse"),
      h("input", { id: "why", placeholder: "Why not?", "aria-label": "Reason, if you refuse", autocomplete: "off" })));
}

// ---------- What it said and did ----------

/** Commands and file changes that follow each other, folded into one line. */
function steps(entries: Extract<Entry, { type: "tool" }>[], isLast: boolean): ComponentChild {
  const last = entries.at(-1)!;
  return h("details", { class: "steps", key: entries[0]!.at },
    h("summary", null, h("span", null, isLast ? "Now" : plural(entries.length, "step")), h("code", null, firstLine(last.detail) || last.tool)),
    h("ol", null, entries.map(({ at, tool, detail }) => h("li", null, h("small", null, `${time(at)} ${tool}`), h("pre", null, detail)))));
}

const decided = (answer: Answer) =>
  !answer.allow ? "Refused" : answer.as === "every time" ? "Approved, as every time" : answer.as === "our own" ? "Written by Teletraan I, so it didn’t ask" : "Approved";

function saying(entry: Entry, agent: AgentView): ComponentChild {
  switch (entry.type) {
    case "launched": return h("div", { class: "you" }, h("small", null, `${entry.by ?? "You"}, ${time(entry.at)}`), written(entry.task));
    case "told":
      // The rest of that message explains autopilot to the coordinator.
      if (entry.by === "Autopilot") return h("div", { class: "you" }, h("small", null, `Autopilot, ${time(entry.at)}`), written(firstLine(entry.text)));
      // What its agents report is long, and the coordinator sums it up.
      if (agent.coordinates && entry.by) return h("details", { class: "report" }, h("summary", null, h("span", null, entry.by), firstLine(entry.text)), written(entry.text));
      return h("div", { class: "you" }, h("small", null, `${entry.by ?? "You"}, ${time(entry.at)}`), written(entry.text));
    case "text": return h("div", { class: "said" }, written(entry.text));
    case "notice": return h("p", { class: "notice" }, entry.text);
    case "approval": return h("p", { class: "event" }, icon(entry.answer.allow ? "finished" : "stuck"), h("span", null, `${decided(entry.answer)}: `, h("code", null, firstLine(entry.request.detail)), !entry.answer.allow && entry.answer.reason && ` ${entry.answer.reason}`));
    case "finished": return h("p", { class: `event ${entry.outcome}` }, icon({ completed: "finished", stopped: "stopped", failed: "stuck" }[entry.outcome] as "finished"),
      h("span", null, { completed: "Finished", stopped: "Stopped", failed: "Stuck" }[entry.outcome], entry.message ? `: ${entry.message}` : ".", entry.files ? ` ${plural(entry.files, "file")} changed so far.` : ""));
    default: return undefined;
  }
}

function activity(agent: AgentView): ComponentChild {
  const trail = trailOf(agent.id).slice(-400);
  const shown: ComponentChild[] = [];
  let group: Extract<Entry, { type: "tool" }>[] = [];
  const close = (isLast: boolean) => {
    if (group.length > 0) shown.push(steps(group, isLast));
    group = [];
  };
  for (const entry of trail) {
    if (entry.type === "tool") group.push(entry);
    // The coordinator ends its turn each time it waits for its agents. Only the last time does that mean anything.
    if (entry.type === "finished" && entry.outcome === "completed" && agent.coordinates && (entry !== trail.at(-1) || agent.standing !== "finished")) continue;
    const said = saying(entry, agent);
    if (!said) continue;
    close(false);
    shown.push(said);
  }
  close(agent.standing === "working");
  if (agent.standing === "leading") shown.push(h("p", { class: "event" }, icon("working"), h("span", null, `Waits for ${listed(agents().filter(({ onTeam, standing }) => onTeam && ["working", "in line", "needs you"].includes(standing)).map(({ name }) => name))}.`)));
  return h("div", { class: "activity" }, shown);
}

// ---------- What it changed ----------

/** Changes that were asked for, by agent. */
const changes = new Map<string, { of: string; view?: ChangeView; diffs: Map<string, string> }>();

/** Loads an agent's changes, again when it did something since. */
export function loadChanges(agent: AgentView): void {
  const of = `${trailOf(agent.id).length} ${agent.changes} ${agent.files}`;
  const known = changes.get(agent.id);
  if (known?.of === of) return;
  const next = { of, view: known?.view, diffs: new Map<string, string>() };
  changes.set(agent.id, next);
  void call("changes", agent.id).then(async (found) => {
    next.view = found;
    // Those that the person has open.
    await Promise.all([...(known?.diffs.keys() ?? [])].map((file) => loadDiff(agent.id, file)));
    change();
  });
}

async function loadDiff(agent: string, file: string): Promise<void> {
  changes.get(agent)?.diffs.set(file, (await call("diff", agent, file)) ?? "");
  change();
}

/** Leaves out what Git writes above the first change, because the file's name stands there already. */
const diffLines = (diff: string) => diff.slice(Math.max(0, diff.search(/^@@/m))).trimEnd().split("\n");

function changesTab(agent: AgentView): ComponentChild {
  loadChanges(agent);
  const { view: found, diffs } = changes.get(agent.id)!;
  if (!found) return h("p", { class: "quiet" }, "Looking at its copy.");
  if (found.files.length === 0) return h("p", { class: "quiet" }, "It has not changed anything.");
  const isBusy = agent.standing === "working" || agent.standing === "needs you";
  const about = {
    "none": agent.onTeam ? "Teletraan takes these over when they are good." : "",
    "to look over": "Only in its own copy so far. Your files are as you left them.",
    "kept": `Kept on branch ${found.branch}, and not in yours yet.`,
    "merged": "Merged into your branch.",
  }[agent.changes];
  return h("div", { class: "changes" },
    h("p", { class: "quiet" }, about),
    agent.changes !== "merged" && found.advice && h("p", { class: "advice" }, found.advice),
    found.files.map(({ file, added, removed }) =>
      h("details", { key: file, onToggle: (event: Event) => (event.currentTarget as HTMLDetailsElement).open && !diffs.has(file) && void loadDiff(agent.id, file) },
        h("summary", null, h("code", null, file), h("span", null, added === undefined ? "not text" : `+${added} −${removed}`)),
        h("pre", { class: "diff" }, diffLines(diffs.get(file) ?? "").map((line) => h("span", { class: { "+": "added", "-": "removed", "@": "place" }[line[0] ?? ""] ?? "" }, line || " "))))),
    !agent.onTeam && agent.changes !== "merged" && h("div", { class: "actions" },
      h("button", { class: "go", disabled: isBusy, onClick: () => void run("merge", agent.name) }, "Merge into my branch"),
      agent.changes !== "kept" && h("button", { disabled: isBusy, onClick: () => void run("keep", agent.name) }, "Keep on a branch")));
}

// ---------- What it may do ----------

const ownCopy = "Read and change the files in its own copy of the project";
const tools = "Read your development tools and downloaded packages";
const othersKeys = "See the keys of other services";
const behindWalls = ["Change your own files or your Git branches", "Look into the rest of your home folder", othersKeys];

const limitsOf = {
  sandbox: {
    may: [ownCopy, "Run commands in there", "Download public packages, such as with npm", tools],
    asks: ["Uses the network for anything else", "Does anything outside its copy"],
    cant: behindWalls,
  },
  // That one has no gate for packages.
  sandboxOnWindows: {
    may: [ownCopy, "Run commands in there", tools],
    asks: ["Uses the network", "Does anything outside its copy"],
    cant: behindWalls,
  },
  bare: {
    may: [ownCopy, "Read files on this computer"],
    asks: ["Runs any command", "Uses the network", "Does anything outside its copy"],
    cant: ["Change your own files or your Git branches", othersKeys],
  },
  // A command that the person approves has all of their rights.
  ask: {
    may: ["Read the files in its own copy of the project, and change all but hidden ones", "Search the web"],
    asks: ["Runs any command, which then has your own rights", "Downloads packages", "Reads or changes anything outside its copy"],
    cant: [othersKeys],
  },
  elsewhere: {
    may: ["Work on a question that you approved, in its maker’s cloud"],
    asks: ["Gets a question, because each one leaves this computer and uses your plan or credits"],
    cant: ["Read or change anything on this computer", othersKeys],
  },
} satisfies Record<string, { may: string[]; asks: string[]; cant: string[] }>;

function limitsTab(agent: AgentView): ComponentChild {
  const { detail, commands } = view.tools.find(({ id }) => id === agent.provider) ?? {};
  const isWindows = navigator.userAgent.includes("Windows");
  const { may, asks, cant } = limitsOf[commands ?? (agent.asksFirst ? "bare" : isWindows ? "sandboxOnWindows" : "sandbox")];
  const known = commands === "elsewhere" ? [] : view.desk?.everyTime ?? [];
  const list = (title: string, items: ComponentChild[]) => [h("h4", null, title), h("ul", null, items.map((item) => h("li", null, item)))];
  return h("div", { class: "limits" },
    list("It may, without asking", may),
    known.length > 0 && [
      list("It may, because you said “every time”", known.map((command) => h("code", null, firstLine(command)))),
      h("button", { class: "small", onClick: () => void run("forget") }, "Ask me again about these"),
    ],
    list("It must ask you before it", asks),
    list("It can’t", cant),
    h("h4", null, "Sign-in"),
    h("p", null, `It uses your own ${toolName(agent.provider)}${detail ? ` (${detail})` : ""}. Teletraan I never sees the password.`));
}

// ---------- The panel ----------

/** Sends what is in a message box, and empties it. */
function send(event: Event): void {
  event.preventDefault();
  const box = (event.currentTarget as HTMLElement).closest("form")!.querySelector("textarea")!;
  const text = box.value.trim();
  if (!text) return;
  box.value = "";
  const agent = selected();
  if (agent && !agent.coordinates) return void run("tell", agent.name, text);
  if (ui.selected === "builds") change({ selected: undefined });
  void call("say", text).then((note) => change({ note: note ?? ui.note }));
}

const messageBox = (label: string) =>
  h("form", { class: "message", onSubmit: send },
    h("textarea", {
      id: "message", rows: 1, placeholder: label, "aria-label": label, spellcheck: false,
      onKeyDown: (event: KeyboardEvent) => event.key === "Enter" && !event.shiftKey && !event.isComposing && send(event),
    }),
    h("button", { title: "Enter sends, Shift+Enter starts a new line" }, "Send"));

const examples = ["Find out why a test fails, and fix it", "Explain how this project is built and where to start", "Review my last commit for mistakes"];
/** Puts a text in the message box, for the person to change and send. */
function fill(text: string): void {
  const box = document.querySelector<HTMLTextAreaElement>("#message")!;
  box.value = text;
  box.focus();
}

function welcome(): ComponentChild {
  const isReady = isAnyReady();
  return h("div", { class: "scroll welcome" },
    h("h2", null, isReady ? "What do you want done?" : canSignIn() ? "First, sign in once" : "First, get a tool"),
    h("p", null, isReady ? "Say it in your own words. Teletraan I plans the work, runs the agents, checks what they did, and asks you before anything leaves their copies." : "Teletraan I runs on the coding tools of your own subscriptions. Each one signs in with its own program, in your browser. Teletraan I never sees a password."),
    !isReady && toolList(),
    isReady && nextList("Or start with one of these"),
    isReady && h("div", { class: "examples" }, h("h3", null, "You could also write"), examples.map((text) => h("button", { onClick: () => fill(text) }, text))));
}

const tabs = { activity: "Activity", changes: "Changes", limits: "Limits" } as const;

export function panel(): ComponentChild {
  const agent = selected();
  const requests = shownRequests();
  const ask = requests[0] && requestCard(requests[0], requests.length - 1);
  const { builds } = view.desk!;
  if (ui.selected === "builds" && builds) return h("aside", { class: "screen panel", key: "builds", "aria-label": "Builds" }, buildsPanel(builds), ask, messageBox("Tell Teletraan something"));
  if (!agent) return h("aside", { class: "screen panel", "aria-label": "Teletraan I" }, welcome(), ask, messageBox("What do you want done?"));
  const isBusy = ["working", "needs you", "in line", "leading"].includes(agent.standing);
  return h("aside", { class: "screen panel", key: agent.id, "aria-label": agent.name },
    h("header", null,
      h("div", null, h("h2", null, agent.name), pill(agent), !agent.coordinates && coordinator() && h("button", { class: "small", onClick: () => change({ selected: undefined, tab: "activity" }) }, "Back to Teletraan")),
      h("p", { class: "quiet" }, `${toolName(agent.provider)}${agent.onTeam ? ", for Teletraan" : ""}${agent.branch ? `, on ${agent.branch}` : ""}`),
      h("nav", { role: "tablist" }, Object.entries(tabs).map(([tab, label]) =>
        h("button", { role: "tab", "aria-selected": ui.tab === tab, onClick: () => change({ tab: tab as typeof ui.tab }) }, label, tab === "changes" && agent.files > 0 && h("small", null, agent.files))))),
    h("div", { class: "scroll", key: ui.tab, "data-follow": ui.tab === "activity" }, { activity, changes: changesTab, limits: limitsTab }[ui.tab](agent)),
    agent.coordinates && !ask && ui.tab === "activity" && nextList("What next?"),
    ask,
    messageBox(!agent.coordinates ? `Tell ${agent.name} something` : isBusy ? "Tell Teletraan something" : "What should happen next?"));
}
