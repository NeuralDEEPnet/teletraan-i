import { h, type ComponentChild } from "preact";
import type { BuildsView, UnsentView } from "../view.ts";
import { icon, type IconName } from "./parts.ts";
import { call, change, changeAndThen, listed, plural, run, settling, ui, view } from "./state.ts";

// What GitHub runs for the person's branch: a board of lamps under the agents, a panel with the details, and the way to push.

type Build = BuildsView["list"][number];

const icons: Record<Build["state"], IconName> = { failed: "stuck", running: "working", stopped: "stopped", passed: "finished" };
const words: Record<Build["state"], string> = { failed: "Failed", running: "Running", stopped: "Stopped", passed: "Passed" };

/** How the whole looks to the person. A failure that Teletraan works on is not theirs any more. */
const lookOf = ({ state, isBeingFixed }: BuildsView) => (isBeingFixed ? "running" : state);

/** How far a build is, from 0 to 1, if it is known how long it usually takes. */
const progress = ({ began, usual }: Build) => (began && usual ? Math.min(0.96, (Date.now() - began) / usual) : undefined);

/** A sign for the state of one build. While it runs, a ring around it fills up. */
function lamp(build: Build): ComponentChild {
  const way = build.state === "running" ? progress(build) : undefined;
  return h("span", { class: `lamp ${build.state}`, title: `${build.name}: ${build.about || words[build.state].toLowerCase()}` },
    way === undefined
      ? icon(icons[build.state])
      : h("svg", { class: "ring", viewBox: "0 0 26 26", "aria-hidden": true },
          h("circle", { cx: 13, cy: 13, r: 11 }), h("circle", { cx: 13, cy: 13, r: 11, pathLength: 100, "stroke-dasharray": `${(way * 100).toFixed(1)} 100` })));
}

// ---------- The board ----------

const systems = ["Windows", "macOS", "Linux"] as const;
const systemWords = /\b(windows|win(32|64)|mac-?os|osx|darwin|ubuntu|linux|debian)([-_.]?(latest|slim|arm\d*|x64|x86|\d[\w.]*))*\b/gi;

/** What a build is called without its system. That is the column that it stands in. */
const nameInRow = (name: string) => name.replace(systemWords, "").replace(/([([])[\s,]+/g, "$1").replace(/[\s,]+([)\]])/g, "$1").replace(/\(\)|\[\]/g, "").replace(/\s+/g, " ").replace(/^[\s,/-]+|[\s,/-]+$/g, "") || "build";

/** Sorts builds into rows, with a column for each system. What needs a look first stands on top. */
function rowsOf(list: Build[]): { columns: string[]; rows: Map<string, Map<string, Build>> } {
  const used = new Set(list.map(({ system }) => system));
  const columns: string[] = [...systems.filter((system) => used.has(system)), ...(used.has(undefined) ? [""] : [])];
  const rows = new Map<string, Map<string, Build>>();
  for (const build of list) {
    const name = columns.length > 1 ? nameInRow(build.name) : build.name;
    const row = rows.get(name) ?? new Map<string, Build>();
    rows.set(name, row);
    // They come in the order of urgency, so the first one is the one to show.
    if (!row.has(build.system ?? "")) row.set(build.system ?? "", build);
  }
  return { columns, rows };
}

/** How it stands, in a few words. */
export function summary({ state, list, isBeingFixed }: BuildsView): string {
  const failed = list.filter((build) => build.state === "failed").length;
  if (failed > 0) return `${failed} of ${list.length} failed${isBeingFixed ? ", in repair" : ""}`;
  if (list.length === 0) return "about to start";
  if (state === "running") return `${list.filter((build) => build.state !== "running").length} of ${list.length} done`;
  return state === "stopped" ? "stopped" : list.length === 1 ? "passed" : `all ${list.length} passed`;
}

const most = 5;
function lamps(builds: BuildsView): ComponentChild {
  const { columns, rows } = rowsOf(builds.list);
  const shown = [...rows].slice(0, rows.size > most ? most - 1 : most);
  return h("span", { class: "lamps", style: { gridTemplateColumns: `minmax(0, 1fr) repeat(${columns.length}, ${columns.length > 1 ? 64 : 34}px)` } },
    columns.length > 1 && [h("small", null), columns.map((column) => h("small", null, column || "Other"))],
    shown.map(([name, row]) => [h("b", null, name), columns.map((column) => (row.has(column) ? lamp(row.get(column)!) : h("span", null)))]),
    rows.size > shown.length && h("small", { class: "rest" }, `and ${rows.size - shown.length} more`));
}

/** Copies the code that GitHub asks for, and shows the page to paste it on. */
async function goToGitHub(code: string): Promise<void> {
  await navigator.clipboard.writeText(code).catch(() => {});
  void call("openPage", "sign in", "github");
}

/** Leads a person to their builds who can't see them yet. */
function connect(missing: "signed out" | "not installed" = "signed out"): ComponentChild {
  const button = (label: string, press: () => void) => h("button", { class: "small", onClick: press }, label);
  const signIn = view.gitHubSignIn;
  const [text, ...buttons] = signIn
    ? signIn.code
      ? [["GitHub asks for this code: ", h("strong", null, signIn.code)], button("Copy it, and open GitHub", () => void goToGitHub(signIn.code!)), button("Cancel", () => void call("cancelSignIn", "github"))]
      : ["Asking GitHub for a code.", button("Cancel", () => void call("cancelSignIn", "github"))]
    : missing === "signed out"
      ? ["See here how your builds go. It works with GitHub’s own program, and Teletraan I never sees that login.", button("Sign in to GitHub", () => void call("signIn", "github"))]
      : ["See here how your builds go. It works with GitHub’s own program, called gh.", button("Get it", () => void call("openPage", "get", "github"))];
  return h("div", { class: "screen board" }, h("p", null, text), h("div", { class: "buttons" }, buttons));
}

/** The board under the agents. Only for a project that has something running on GitHub. */
export function board(): ComponentChild {
  const { buildsMissing, builds } = view.desk!;
  if (!builds && !buildsMissing && !view.gitHubSignIn) return undefined;
  return h("section", { class: "builds", "aria-labelledby": "builds" },
    h("div", { class: "tag" }, h("h2", { id: "builds" }, "Builds"), builds && h("p", null, `${builds.branch}: ${summary(builds)}`)),
    builds && !view.gitHubSignIn
      ? h("button", { class: `screen board ${lookOf(builds)}`, "aria-pressed": ui.selected === "builds", title: "Show the details", onClick: showBuilds },
          builds.list.length > 0 ? lamps(builds) : h("p", null, "GitHub is about to start them."))
      : connect(buildsMissing));
}

/** Opens the panel with the builds, if there are any. */
export function showBuilds(): void {
  if (view.desk?.builds) change({ selected: "builds", tab: "activity" });
}

// ---------- The panel ----------

/** Why builds failed, by GitHub's number for them. Undefined while the log is on its way. */
const reasons = new Map<number, string | undefined>();
function loadReason(job: number): void {
  if (reasons.has(job)) return;
  reasons.set(job, undefined);
  void call("reason", job).then((text) => {
    if (text === undefined) reasons.delete(job);
    else reasons.set(job, text);
    change();
  });
}

function row(build: Build, isFirst: boolean): ComponentChild {
  const { name, state, about, job } = build;
  const head = [lamp(build), h("span", { class: "about" }, h("b", null, name), h("span", null, about || words[state]))];
  if (state !== "failed" || job === undefined) return h("li", { key: name, class: state }, h("div", { class: "head" }, head));
  // The first one is open from the start, because why it failed is what the person wants to know.
  if (isFirst) loadReason(job);
  return h("li", { key: name, class: state },
    h("details", { open: isFirst, onToggle: (event: Event) => (event.currentTarget as HTMLDetailsElement).open && loadReason(job) },
      h("summary", { class: "head" }, head),
      h("pre", null, reasons.get(job) ?? "Getting its log from GitHub.")));
}

export function buildsPanel(builds: BuildsView): ComponentChild[] {
  const { branch, project, commit, title, list, state, isBeingFixed } = builds;
  return [
    h("header", { class: "build-head" },
      h("div", null, h("h2", null, "Builds"), h("span", { class: `standing ${state === "failed" && !isBeingFixed ? "stuck" : ""}` }, icon(isBeingFixed ? "working" : icons[state]), isBeingFixed ? "In repair" : words[state]),
        h("button", { class: "small", onClick: () => change({ selected: undefined, tab: "activity" }) }, "Back to Teletraan")),
      h("p", { class: "quiet" }, `${branch} in ${project}`),
      h("p", null, h("code", null, commit.slice(0, 7)), ` ${title}`)),
    h("ul", { class: "scroll build-list" }, list.length > 0 ? list.map((build, index) => row(build, index === 0)) : h("li", null, "GitHub is about to start them.")),
    h("div", { class: "actions build-actions" },
      state === "failed" && !isBeingFixed && h("button", { class: "go", onClick: fix }, "Fix it"),
      h("button", { onClick: () => void call("openPage", "builds") }, "See it on GitHub")),
  ];
}

/** Hands what failed to the coordinator, and shows how that goes. */
export async function fix(): Promise<void> {
  change({ note: "Getting the logs from GitHub.", selected: undefined, tab: "activity" });
  await run("fix");
}

// The rings fill up on the screen.
setInterval(() => !document.hidden && view.desk?.builds?.list.some((build) => build.state === "running" && progress(build) !== undefined) && change(), 2000);

// ---------- Pushing ----------

/** What the open question is about, and since when it is on the screen. */
let asked: { unsent: UnsentView; at?: number } | undefined;
/** Whether it has been there for a moment. A second press on the button before this one must not push. */
const isAsked = () => Date.now() - (asked!.at ?? Infinity) >= settling;

/** Shows what a push would send, and asks whether to do it. Returns whether there is something. */
export async function askToPush(): Promise<boolean> {
  const unsent = await call("unsent");
  if (!unsent) {
    change({ note: ui.note || "Everything is pushed already." });
    return false;
  }
  const question: typeof asked = (asked = { unsent });
  changeAndThen({ dialog: "push" }, () => {
    question.at = Date.now();
    setTimeout(change, settling + 20);
  });
  return true;
}

/** Pushes, if the person had a moment to look at the question. Returns how that went. */
export async function push(): Promise<string | undefined> {
  if (!isAsked()) return undefined;
  change({ dialog: undefined, note: "Pushing." });
  const text = await call("run", ["push", "--yes"]);
  if (text !== undefined) change({ note: text || "Pushed." });
  return text === "" ? "Pushed." : text;
}

export function pushForm(): ComponentChild {
  const { count, titles, workflows, website, branch, project } = asked!.unsent;
  const more = count - titles.length;
  return h("div", null,
    h("h2", null, `Push ${plural(count, "commit")} to ${website}?`),
    h("p", { class: "quiet" }, `To ${branch}${project ? ` in ${project}` : ""}${count > 1 ? ", newest first" : ""}. You can’t take a push back.`),
    h("ul", { class: "commits" }, titles.map((title) => h("li", null, title)), more > 0 && h("li", null, `and ${more} more`)),
    workflows.length > 0 && h("p", { class: "advice" }, `This changes what ${website} runs with the keys of your project: ${listed(workflows)}.`),
    h("div", { class: "actions" },
      h("button", { class: "go", "aria-disabled": !isAsked(), onClick: () => void push() }, h("span", null, "Push"), h("kbd", null, "Y")),
      h("button", { autofocus: true, onClick: () => change({ dialog: undefined }) }, "Cancel")));
}
