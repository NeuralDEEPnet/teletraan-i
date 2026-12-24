import type { DeskView, RequestView } from "../view.ts";
import { lead } from "./orders.ts";

// What Teletraan I says out loud. The voice reads letter by letter what it is given, so everything is written here the way
// that it sounds.

const plural = (count: number, thing: string) => `${count} ${thing}${count === 1 ? "" : "s"}`;
const listed = (names: string[]) => new Intl.ListFormat("en").format(names);

/** Letters one by one, such as "J S O N". */
const spelled = (letters: string) => [...letters.toUpperCase()].join(" ");
/** Words that are glued together in code, as separate ones. */
const loosened = (word: string) => word.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/_+/g, " ").trim();
/** Endings of files that people say as a word. */
const words = /^(lock|config|example|local|toml|java|swift|vue|test|spec|bat|zip|dart)$/i;
/** The last part of a path, which is what a person would call it. */
function fileAloud(path: string): string {
  // One slash between two words, as in "and/or", is no path.
  if (/^[^\\/]+[\\/][^\\/.]+$/.test(path) && !/^[~.@]|:/.test(path)) return /^\d+\/\d+$/.test(path) ? path : path.replace(/[\\/]/, " ");
  const [name = "", ...endings] = (path.split(/[\\/]/).findLast(Boolean) ?? "").split(".");
  return [loosened(name), ...endings.map((ending) => (words.test(ending) ? ending : spelled(ending)))].join(" dot ").trim();
}
const paths = /(?:\b[A-Z]:)?(?:[\p{L}\p{N}_@~.-]*[\\/])+(?:[\p{L}\p{N}_@.-]*[\p{L}\p{N}_])?|\b[\w-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|json|md|html?|s?css|py|rs|go|rb|php|java|kt|swift|sh|ps1|ya?ml|toml|lock|txt|csv|sql|vue|svg|png|jpe?g|pdf|docx?|xlsx?)\b/giu;
/** The part of a piece of code that has only words in it, such as the beginning of a command. */
const codeAloud = (code: string) => loosened(code.split(/\s*[^\w\s./\\@:-]/)[0]!.replace(/(^|\s)-+(\w*)/g, "$1$2"));

/** A text the way a voice should read it: without marks for headings, lists and code, and with names of files that it can say. */
export const sayable = (text: string): string =>
  text
    .replace(/```[^]*?(```|$)/g, " ")
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, (_, code: string) => codeAloud(code))
    .replace(/\bhttps?:\/\/(?:www\.)?([^\s/)]+)\S*/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*•]|\d+[.)])\s+/gm, "")
    .replace(/[*_]{2,}|(?<![\p{L}\p{N}])[*_](?=\S)|(?<=\S)[*_](?![\p{L}\p{N}])/gu, "")
    .replace(/\/(?=(?:second|minute|hour|day|week|month|year)\b)/g, " a ")
    .replace(paths, fileAloud)
    .replace(/\b[a-z]+(?:[A-Z][a-z]+)+\b|\b\w+_\w+\b/g, loosened)
    .replace(/\be\.g\./gi, "for example").replace(/\bi\.e\./gi, "that is")
    .replace(/\s*(?:→|->|=>)\s*/g, " to ").replace(/\s&\s/g, " and ").replace(/(\d)\s?%/g, "$1 percent").replace(/#(?=\d)/g, "number ")
    // Codes of web servers, which people say number by number.
    .replace(/(?<=\b(?:error|status|code|http|a|an|the) )([45])(\d)(\d)\b/gi, "$1 $2 $3")
    .replace(/[^\p{L}\p{N}\p{M}\s.,;:!?'’"()%€$£+/-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Whole sentences, and never more of them than somebody would listen to. */
function atMost(text: string, most: number): string {
  const sentences = text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|[.!?]+(?=\S)[^.!?]*)*[.!?]*\s*/g) ?? [];
  let said = "";
  for (const sentence of sentences) {
    if (said && (said + sentence).length > most) break;
    said += sentence;
  }
  if (said.length <= most) return said.trim();
  // One endless sentence. It stops at a word.
  return `${said.slice(0, most).replace(/[\s,;:]+\S*$/, "")}.`;
}

/** The beginning of what an agent wrote, up to where a list or a new part starts. The rest is on the screen. */
export function beginningOf(text: string): string {
  const blocks = text.replace(/```[^]*?(```|$)/g, "\n\n").split(/\n\s*\n|\n(?=\s*(?:[-*•]|\d+[.)]|#{1,6}|\|)\s)|(?<=^#{1,6} .*)\n/m).map((block) => block.trim()).filter(Boolean);
  const isPlain = (block: string) => !/^([#|]|[-*•]\s|\d+[.)]\s|-{3,}|\*{3,})/.test(block);
  const start = Math.max(0, blocks.findIndex(isPlain));
  const end = blocks.findIndex((block, index) => index > start && !isPlain(block));
  const said = blocks.slice(start, end < 0 ? undefined : end).map(sayable).filter(Boolean).map((part) => (/[.!?:]$/.test(part) ? part : `${part}.`));
  return atMost(said.join(" "), 320);
}

const wants: Record<string, string> = { "command": "to run a command", "file change": "to change a file outside my copy", "copy of your files": "a copy of your files", "plan": "to know if my plan is right", "free AI that may learn from this project": "to use an AI that may learn from this project" };
/** What an agent says when it asks for something. */
export const wantAloud = ({ action, risks }: RequestView): string =>
  `I want ${wants[action] ?? `to use ${sayable(action)}`}.${risks.length > 0 ? ` It ${listed([...risks])}.` : ""}`;

/** What somebody wants, for a person who doesn't look. What can't be undone says so first. */
export function requestAloud({ action, detail, reason, risks }: RequestView, name: string): string {
  const what = sayable(detail.split("\n")[0]!);
  const isLong = detail.trim().includes("\n") || what.length > 160;
  const isLead = name === lead;
  return [
    `${isLead ? "I want" : `${name} wants`} ${(wants[action] ?? `to use ${sayable(action)}`).replace(" my ", isLead ? " my " : " its ")}.`,
    risks.length > 0 && `Careful: this ${listed([...risks])}.`,
    action !== "plan" && (isLong ? "It is long, so read it on the screen." : `${what}.`),
    reason && `The reason: ${atMost(sayable(reason), 160)}`,
  ].filter(Boolean).join(" ").replace(/([.!?])\.+/g, "$1");
}

/** What the person can do next, with the numbers to say. */
export function stepsAloud(titles: string[]): string {
  const numbers = ["One", "Two", "Three", "Four", "Five"];
  if (titles.length === 0) return "Nothing waits for you. Tell me what you want done.";
  return titles.slice(0, numbers.length).map((title, index) => `${numbers[index]}: ${sayable(title)}.`).join(" ");
}

type Agent = DeskView["agents"][number];
const doing = (agent: Agent) => {
  const task = atMost(sayable(agent.task.split("\n")[0]!), 90).replace(/[.!?]+$/, "");
  return task && `: ${task}`;
};

/** How one agent stands. Teletraan speaks about itself as "I". */
export function agentAloud(agent: Agent): string {
  const { coordinates, standing, files, message, changes } = agent;
  const [who, is, has] = coordinates ? ["I", "am", "have"] : [agent.name, "is", "has"];
  switch (standing) {
    case "needs you": return `${who} ${coordinates ? "need" : "needs"} you.`;
    case "stuck": return `${who} ${is} stuck.${message ? ` ${atMost(sayable(message), 160)}` : ""}`;
    case "working": return `${who} ${is} working${doing(agent)}.`;
    case "leading": return `${who} ${has} agents at work${doing(agent)}.`;
    case "in line": return `${who} ${is} next in line.`;
    case "stopped": return `${who} stopped.`;
    case "finished": return `${who} ${is} finished${files > 0 && changes !== "merged" ? `, and ${coordinates ? "my" : "its"} copy holds changes to ${plural(files, "file")}` : ""}.`;
  }
}

/** How everything stands, what matters most first. */
export function allAloud({ agents, requests, builds, autopilot, next }: DeskView): string {
  if (agents.length === 0) return "Nothing is going on yet. Tell me what you want done.";
  const said: string[] = [];
  const asking = agents.filter(({ standing }) => standing === "needs you");
  if (requests.length > 0) said.push(`${asking.length === 1 && asking[0]!.coordinates ? "I need" : asking.length === 1 ? `${asking[0]!.name} needs` : `${asking.length} agents need`} you.`);
  const others = agents.filter((agent) => !asking.includes(agent) && !(agent.onTeam && ["finished", "stopped", "stuck"].includes(agent.standing)));
  const [first, ...more] = others.toSorted((a, b) => rank(a) - rank(b));
  if (first) said.push(agentAloud(first));
  const working = more.filter(({ standing }) => standing === "working" || standing === "in line");
  if (working.length > 0) said.push(`${listed(working.map(({ name }) => name))} ${working.length === 1 ? "is" : "are"} at work too.`);
  if (builds?.state === "failed") said.push(builds.isBeingFixed ? "The build failed, and that is in repair." : "The build failed.");
  if (builds?.state === "running") said.push("The build is running.");
  if (autopilot) said.push(`Autopilot is on, for ${plural(autopilot.left, "more step")}.`);
  const isCalm = requests.length === 0 && others.every(({ standing }) => !["working", "leading", "in line"].includes(standing));
  if (isCalm && next.length > 0) said.push(`Next, you could: ${sayable(next[0]!.title)}.`);
  return said.slice(0, 5).join(" ");
}
const rank = ({ standing, coordinates }: Agent) => ["stuck", "leading", "working", "finished", "in line", "stopped", "needs you"].indexOf(standing) - (coordinates ? 0.5 : 0);

/** What a build says once it is over. */
export const buildsAloud = ({ builds }: DeskView): string => {
  if (!builds) return "There are no builds here.";
  if (builds.state === "running") return "The build is still running.";
  if (builds.state !== "failed") return builds.state === "passed" ? "The build passed." : "The build was stopped.";
  const systems = [...new Set(builds.list.flatMap(({ state, system }) => (state === "failed" && system ? [system] : [])))];
  return `The build failed${systems.length > 0 ? ` on ${listed(systems)}` : ""}.${builds.isBeingFixed ? " I am on it." : " Say: fix the build."}`;
};
