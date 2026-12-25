import type { Entry } from "../../core.ts";
import type { AgentView, Calls, News, RequestView, View } from "../view.ts";

declare global {
  interface Window {
    /** What preload.cjs offers. */
    teletraan: {
      call(name: string, ...args: unknown[]): Promise<{ value?: any; problem?: string }>;
      listen(hear: (news: News) => void): void;
    };
  }
}

/** The app as it is now. */
export let view: View = { tools: [], recent: [], speaks: false, look: { zoom: 1, isAutomatic: true }, speech: { state: "missing", bytes: 0, here: 0 }, isNew: [] };

/** What every agent did, oldest first. */
export const trails = new Map<string, Entry[]>();
export const trailOf = (agent: string) => trails.get(agent) ?? [];

/** What the person is looking at. */
export const ui = {
  /** The agent that is open, or "builds". Without one, this is the coordinator. */
  selected: undefined as string | undefined,
  tab: "activity" as "activity" | "changes" | "limits",
  drawer: undefined as "log" | "command" | undefined,
  dialog: undefined as "launch" | "race" | "tools" | "help" | "push" | "talk" | "picture" | "memory" | "pool" | "new" | "phone" | undefined,
  /** The picture that is open, and where the person goes when they close it. */
  picture: undefined as { agent: string; name: string; from?: "race" } | undefined,
  /** What the person is about to launch: one agent, several with a task each, or a race. */
  kind: "one" as "one" | "several" | "race",
  /** Whether the panel takes the whole width. */
  isWide: false,
  /** The first agent of a race that the person doesn't need to see any more. */
  closedRace: undefined as string | undefined,
  /** Whether something goes into the person's files right now, or out of them again. */
  isMerging: false,
  /** The last answer from the app that the person should read. */
  note: "",
  /** The request that got a first press, where it takes two, and since when the person can see that. */
  armed: undefined as { number: number; at?: number } | undefined,
  /** Requests that the person had on screen up to the end, and since when. */
  seen: new Map<number, number>(),
  /** What the microphone is for right now. */
  talk: undefined as "starting" | "listening" | "understanding" | undefined,
  /** What the person says, or said last. */
  heard: "",
  /** What a voice says, or said last. */
  said: undefined as { who: string; text: string } | undefined,
  /** Why nobody can be heard. */
  trouble: undefined as string | undefined,
  /** The command line's lines. */
  lines: [] as { typed: boolean; text: string }[],
};

/** How long something new must be on screen before a key or a click can do it, in milliseconds. Protects against what appears under the finger. */
export const settling = 700;

let draw = () => {};
let isDrawing = false;

let shownNote: ReturnType<typeof setTimeout> | undefined;

/** Changes what the person looks at, and draws it. */
export function change(part: Partial<typeof ui> = {}): void {
  Object.assign(ui, part);
  if (part.note !== undefined) {
    clearTimeout(shownNote);
    // Long enough to read it twice.
    shownNote = setTimeout(() => change({ note: "" }), 6000 + part.note.length * 120);
  }
  if (isDrawing) return;
  isDrawing = true;
  requestAnimationFrame(() => {
    isDrawing = false;
    draw();
  });
}

/** Changes that, and does something as soon as it is on the screen. A slow computer can take a second for that. */
export function changeAndThen(part: Partial<typeof ui>, act: () => void): void {
  change(part);
  // The page is drawn right before this.
  requestAnimationFrame(act);
}

/** Asks the app for something. If there is a problem, the person reads what it is. */
export async function call<Name extends keyof Calls>(name: Name, ...args: Parameters<Calls[Name]>): Promise<Awaited<ReturnType<Calls[Name]>> | undefined> {
  const { value, problem } = await window.teletraan.call(name, ...args);
  if (problem !== undefined) change({ note: problem });
  return value;
}

/** Does what a command says, and shows what comes back. */
export async function run(...words: string[]): Promise<void> {
  change({ note: (await call("run", words)) ?? ui.note });
}

/** Starts drawing, and draws again each time something happens. */
export function begin(render: () => void, onEntry: (entry: Entry) => void, onView: (before: View) => void): void {
  draw = render;
  window.teletraan.listen((news) => {
    const before = view;
    view = news.view;
    onView(before);
    if (news.isAll) trails.clear();
    for (const entry of news.entries) {
      trails.set(entry.agent, [...trailOf(entry.agent), entry]);
      if (!news.isAll) onEntry(entry);
    }
    change();
  });
  void call("start");
}

export const agents = (): AgentView[] => view.desk?.agents ?? [];
export const coordinator = () => agents().find((agent) => agent.coordinates);
/** The agent whose panel is open. None while the builds are. */
export const selected = () => (ui.selected === "builds" && view.desk?.builds ? undefined : agents().find((agent) => agent.id === ui.selected) ?? coordinator());
export const requestsOf = (agent: AgentView | undefined): RequestView[] => view.desk?.requests.filter((request) => request.agent === agent?.id) ?? [];
/** The tools that Teletraan I itself can run on now. */
export const mainTools = () => view.tools.filter(({ state, helperOnly }) => state === "ready" && !helperOnly);
export const isAnyReady = () => mainTools().length > 0;
/** Whether it is not known yet if there is one. */
export const isLooking = () => !isAnyReady() && (view.tools.length === 0 || view.tools.some(({ state, helperOnly }) => state === "looking" && !helperOnly));
/** Whether a sign-in is all that is missing. */
export const canSignIn = () => view.tools.some(({ state, helperOnly, setUp }) => state === "signed out" && !helperOnly && !setUp);
/** What a person without such a tool has to do. */
export const firstTitle = () => isLooking() ? "Looking for your tools" : canSignIn() ? "First, sign in once" : "First, get a tool";
/** The tools that Teletraan I can run on with a subscription, or those that only help it, by name. */
export const toolNames = (type: "conjunction" | "disjunction", areHelpers: boolean) =>
  new Intl.ListFormat("en", { type }).format(view.tools.filter(({ helperOnly = false, setUp }) => helperOnly === areHelpers && !setUp).map(({ name }) => name));
export const toolName = (id: string) => view.tools.find((tool) => tool.id === id)?.name ?? id;

/** Agents that need the person, the most urgent first. */
export const needy = (): AgentView[] => [
  ...agents().filter(({ standing }) => standing === "needs you"),
  ...agents().filter(({ standing, onTeam }) => standing === "stuck" && !onTeam),
  ...agents().filter(({ standing, changes }) => standing === "finished" && changes === "to look over"),
];

export const plural = (count: number, thing: string) => `${count} ${thing}${count === 1 ? "" : "s"}`;
export const listed = (names: string[]) => new Intl.ListFormat("en").format(names);
