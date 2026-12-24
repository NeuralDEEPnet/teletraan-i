import type { Pool, SourceView } from "./pool.ts";
import { fitting, termsRead } from "./sources.ts";

// What a person reads about the free pool. The app and the command line say the same.

const timeOf = (at: string) => new Date(at).toLocaleString([], { hour: "2-digit", minute: "2-digit", ...(new Date(at).toDateString() !== new Date().toDateString() && { weekday: "long" }) });

/** How to get a model that fits this computer. */
const howToPull = (memory?: number, fits = fitting(memory)) => fits && `ollama pull ${fits.model}. That downloads ${fits.gigabytes} GB, and it fits this computer.`;

/** What somebody can do who has no AI on their own computer yet. Missing if one is there, or if this computer is too small for that. */
export function adviceOn(views: SourceView[], memory?: number): string | undefined {
  const isThere = views.some((view) => view.kind === "here" && placeOf(view) === "in the pool");
  const pull = howToPull(memory);
  return isThere || !pull ? undefined : `If you have none of them, Ollama is the easiest. Get it from https://ollama.com/download, and then type in a terminal: ${pull}`;
}

/** What to expect of them. */
const honestly = "Most are slower and make more mistakes than Claude Code or Codex, so give them small, clear jobs.";

/** How one of them is doing. */
export function standingOf({ id, kind, state, name, model, models, until, trouble, left, isOwn }: SourceView): string {
  const more = models.length > 1 ? `, and ${models.length - 1} more` : "";
  const isHere = kind === "here" && !isOwn;
  return {
    ready: `Ready with ${model}${more}.${left ? ` ${left.of - left.used} of ${left.of} requests left today.` : ""}`,
    resting: trouble ? `Takes a break until ${until && timeOf(until)}. ${trouble}` : `Used up until ${until && timeOf(until)}.`,
    off: isHere ? "Switched off." : "Not connected.",
    silent: isHere ? "Not found." : `${name} doesn't answer${trouble ? `: ${trouble}` : "."}`,
    "key refused": "It no longer takes your key.",
    empty: kind === "here" ? `It has no model that can work as an agent.${id === "ollama" && howToPull() ? ` To get one, type in a terminal: ${howToPull()}` : ""}` : "It has no model for you now.",
  }[state];
}

/** What happens to the things that an agent sends there. */
export const privacyOf = ({ kind, learns, isOwn }: Pick<SourceView, "kind" | "learns" | "isOwn">): string =>
  kind === "here" ? (isOwn ? "Stays in your own network" : "Stays on this computer") : { no: "Doesn't learn from what you send", asks: "Asks you before an AI that may learn from what you send", maybe: "May learn from what you send" }[learns];

/** What a person should know before they connect one, a line for each thing. */
export const beforeYouConnect = ({ gives, about, terms }: Pick<SourceView, "gives" | "about" | "terms">): string[] => [
  ...(gives ? [`For free: ${gives}`] : []),
  ...(about ? [about] : []),
  ...(terms ? [`Its own words on that, last read on ${termsRead}: ${terms}`] : []),
];

/** Whether it gets jobs now, could do that, or only if it is named. A program that isn't running is nowhere. */
export const placeOf = ({ kind, state, isOwn, isOn }: Pick<SourceView, "kind" | "state" | "isOwn" | "isOn">) =>
  kind === "named" ? "named" : !isOn ? "can join" : kind === "here" && state === "silent" && !isOwn ? "missing" : "in the pool";

/** All of them, with what it takes to change that. */
export function describePool(views: SourceView[], clean: (text: string) => string): string {
  const width = Math.max(...views.map(({ id }) => id.length)) + 2;
  const [inPool, canJoin, missing, named] = (["in the pool", "can join", "missing", "named"] as const).map((place) => views.filter((view) => placeOf(view) === place)) as [SourceView[], SourceView[], SourceView[], SourceView[]];
  const row = (view: SourceView, mark = "") => `  ${mark}${view.id.padEnd(width)}${clean(standingOf(view))}\n${" ".repeat(2 + mark.length + width)}${view.state === "off" && view.gives ? `${view.gives} ` : ""}${privacyOf(view)}.`;
  const notYet = named.filter(({ isOn }) => !isOn).map(({ id }) => id);
  return [
    ...(inPool.length > 0 ? ["The free pool. A job goes to the first AI here that can take it, and on to the next when that one is used up.", honestly, ...inPool.map((view, index) => row(view, `${index + 1}  `))] : ["There is nothing in the free pool yet."]),
    ...(canJoin.length > 0 ? ["\nCan join. They cost nothing. A service needs an account of your own.", ...canJoin.map((view) => row(view))] : []),
    ...(missing.length > 0 ? [`\nNot found on this computer: ${missing.map(({ name }) => name).join(", ")}. Start one of these programs, and it joins by itself.`, ...[adviceOn(views) ?? []].flat()] : []),
    "\nThese cost money, or are only for a trial. One of them gets a job only if you name it, such as with --model.",
    ...named.filter(({ isOn }) => isOn).map((view) => row(view)),
    ...(notYet.length > 0 ? [`  Not connected: ${notYet.join(", ")}`] : []),
    "\n/pool add <name>                connect one, with a key of your own",
    "/pool add <new name> <address>  connect any other service that speaks OpenAI's language",
    "/pool remove <name>             take one out, and its key off this computer",
    "/pool first <name>              have every job begin there",
    "/pool model <name> <model>      choose which of its models goes first",
  ].join("\n");
}

/** Does what somebody typed after /pool. What needs a key comes from elsewhere, because a key has no place in a line that is kept. */
export async function changePool(pool: Pool, [what, id, more]: string[], clean: (text: string) => string): Promise<string> {
  if (!what) return describePool(await pool.view(), clean);
  if (!id || !["remove", "first", "model"].includes(what)) return "Type /pool to see every AI in the free pool, and what you can do.";
  if (what === "model") return more ? `${(await pool.choose(id, more)).name} begins with ${clean(more)} from now on.` : `Name a model, such as: /pool model ${clean(id)} <model>`;
  if (what === "first") return `Every job in the free pool begins with ${(await pool.putFirst(id)).name} now.`;
  const { name, kind, url, isOwn } = await pool.remove(id);
  if (isOwn) return `${name} is out, and so is its key, if it had one. To have it back, type: /pool add ${id} ${url}`;
  return kind === "here" ? `${name} gets no more jobs. To change that, type: /pool add ${id}` : `${name} is out, and its key is off this computer. To end the key itself, delete it in your account there.`;
}
