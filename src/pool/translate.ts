import { createHash } from "node:crypto";
import { basename } from "node:path";
import { isElsewhere } from "../reach.ts";
import { nameIn } from "./rescue.ts";

// Codex speaks OpenAI's Responses API. Almost every other AI speaks the older Chat Completions. This turns one into the
// other. Codex keeps the whole conversation and sends it each time, so nothing has to be remembered here.

/** A message as Chat Completions has it. An AI can add fields of its own, and some want them back. */
export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string | Part[];
  tool_calls?: Call[];
  tool_call_id?: string;
  [own: string]: unknown;
}
export type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export interface Call {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  [own: string]: unknown;
}
export interface Tool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/** What an AI answered. */
export interface Answer {
  text: string;
  calls: Call[];
  /** Its thoughts, in the fields that it uses for them. Some fail if they don't get these back while they work on one thing. */
  own: Record<string, unknown>;
  /** Whether it reached the length at which the service ends every answer. */
  isCut?: boolean;
}

/** Who answers. What an AI adds of its own goes back only to the same one. */
export interface Listener {
  route: string;
  /** Whether it can look at pictures. */
  sees: boolean;
  asked?: Asked;
}

const text = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.flatMap((part) => (typeof part?.text === "string" ? part.text : [])).join("\n") : "";
const pictures = (content: unknown): string[] => (Array.isArray(content) ? content.flatMap((part) => (typeof part?.image_url === "string" ? part.image_url : [])) : []);

/** Mistral takes nothing but nine letters and digits for this, and all others take that too. */
export const shortId = (id: string): string => createHash("sha256").update(id).digest("base64url").replace(/[-_]/g, "x").slice(0, 9);

// ---------- Files ----------

// Codex changes files with a patch in a format of its own, which only its own models know well. Others get two plain
// tools, and what they ask for becomes such a patch. The way back works from the patch alone, for a job that goes on after
// Teletraan was closed. Until then, we know better what the AI said.

const fileTools: Tool[] = [
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Creates a file, or replaces all of it. Use edit_file to change a part of a file.",
      parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string", description: "Everything that the file should hold." } }, required: ["path", "content"] },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replaces a text in a file. Read the file first.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, old_text: { type: "string", description: "Exactly as it is in the file, with enough lines around it that it is there only once." }, new_text: { type: "string" } },
        required: ["path", "old_text", "new_text"],
      },
    },
  },
];

const [begin, end] = ["*** Begin Patch", "*** End Patch"];
const [add, update] = ["*** Add File: ", "*** Update File: "];
/** Codex then looks for the lines at the end of the file. Here it only comes with all lines of one, and so it tells the way back. */
const toTheEnd = "*** End of File\n";
const marked = (sign: string, lines: string) => lines.split("\n").map((line) => `${sign}${line}\n`).join("");
const withoutLast = (lines: string) => lines.replace(/\n$/, "");

/** A call that can't become a patch. Codex refuses it, and the AI reads what was wrong instead of what Codex said. */
interface Failed {
  name: string;
  given: string;
  problem: string;
}

/** Reads a file of the agent's copy, if it is there. */
export type ReadFile = (path: string) => string | undefined;

/** How AIs asked for changes, by the ids of their calls. */
export type Asked = Map<string, { name: string; given: string }>;

/** The files of an agent. */
export interface Files {
  read: ReadFile;
  asked?: Asked;
  /** Everything that the AI asked its tools until now. Without it, nothing is known about that. */
  before?: string;
}

/** The whole lines around a text, because a patch knows only those. */
function wholeLines(file: string, old: string, fresh: string): { from: number; old: string; fresh: string } {
  const start = file.indexOf(old);
  const from = start === 0 ? 0 : file.lastIndexOf("\n", start - 1) + 1;
  const before = file.slice(from, start);
  const stop = start + old.length;
  // Something that ends with a line end already ends with a whole line.
  const next = old.endsWith("\n") ? stop : file.indexOf("\n", stop);
  const after = file.slice(stop, next < 0 ? undefined : next);
  return { from, old: withoutLast(before + old + after), fresh: withoutLast(before + fresh + after) };
}

/** More than this is a lot for an AI that has little room. */
const mostShown = 12_000;
/**
 * Weaker AIs write a file anew without a look at it, and then everything that was in there is gone. So the first time, they
 * get to see it instead. Whoever really wants to replace it only has to say so again.
 */
function unread(given: string, { read, before }: Files): string | undefined {
  if (before === undefined) return undefined;
  let path: unknown;
  try {
    ({ path } = JSON.parse(given) ?? {});
  } catch {
    return undefined;
  }
  if (typeof path !== "string" || isElsewhere(path)) return undefined;
  const file = read(path);
  // A command can name it with another way to it, or as a part of a longer one.
  const isKnown = before.includes(basename(path.replaceAll("\\", "/")));
  if (!file?.trim() || isKnown) return undefined;
  const problem = `Nothing was written. ${path} is there already, and you have not read it. Keep what is in it, and change only what the task asks for, with edit_file. Only if all of it has to go, use write_file again.`;
  // It isn't text, or not in UTF-8.
  if (/[\0\ufffd]/.test(file)) return problem;
  const shown = file.length > mostShown ? `${file.slice(0, mostShown)}\n(There is more. Read the rest with a command.)` : file;
  return `${problem} This is in it now:\n${shown}`;
}

/** Turns a call of our two tools into a patch. `isCut` means that the end of the answer is missing. */
export function toPatch(name: string, given: string, read: ReadFile, isCut = false): string {
  const failed = (problem: string) => JSON.stringify({ name, given, problem } satisfies Failed);
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(given);
  } catch {
    return failed(isCut ? "Your answer was too long, so its end was cut off, and nothing was written. Write the file in smaller parts: the beginning with write_file, and then add to it with edit_file." : "The arguments are not valid JSON.");
  }
  const { path, content, old_text: old, new_text: fresh } = input ?? {};
  if (typeof path !== "string" || !path.trim() || path.includes("\n")) return failed("path is missing.");
  // Codex would drop the whole call without a word.
  if (![path, content, old, fresh].every((text) => typeof text !== "string" || text.isWellFormed())) return failed("There is half of a character in it, such as \\ud800. If it belongs into the text, put a second backslash in front of it.");
  if (isElsewhere(path)) return failed("Give the path from your own folder on, such as src/page.txt.");
  const there = read(path);
  const file = there?.replaceAll("\r\n", "\n");
  /** An empty file has no line at all. */
  const lined = (sign: string, content: string) => content && marked(sign, withoutLast(content));
  /** This also takes the place of a file that is there already. */
  const whole = (content: string) => `${begin}\n${add}${path}\n${lined("+", content)}${end}`;
  if (name === "write_file") {
    if (typeof content !== "string") return failed("content is missing.");
    const wanted = content.replaceAll("\r\n", "\n");
    // Codex only keeps the line ends of Windows in a file that it changes, and not in one that it writes anew. It can't
    // change one that has other characters than UTF-8, or a line end of old Macs.
    if (file && there!.includes("\r\n") && !/[\r\ufffd]/.test(file)) return `${begin}\n${update}${path}\n@@\n${lined("-", file)}${lined("+", wanted)}${toTheEnd}${end}`;
    return whole(wanted);
  }
  if (typeof old !== "string" || typeof fresh !== "string") return failed("old_text or new_text is missing.");
  if (file === undefined) return failed(`There is no file ${path} in your folder, or it is too large for this tool. Look whether it is there. If so, change it with a command. If it isn't, create it with write_file.`);
  if (!old) return failed("old_text is empty. To replace the whole file, use write_file.");
  const [wanted, better] = [old, fresh].map((lines) => lines.replaceAll("\r\n", "\n")) as [string, string];
  const times = file.split(wanted).length - 1;
  if (times === 0) return failed(`old_text is not in ${path}. Read the file again, and copy the text exactly, with its spaces.`);
  if (times > 1) return failed(`old_text is in ${path} ${times} times. Add more of the lines around it, so that it is there once.`);
  const lines = wholeLines(file, wanted, better);
  const plus = lines.fresh || better ? marked("+", lines.fresh) : "";
  // Codex takes the first line end of a file for all of them, and this one belongs to an old Mac or a progress bar.
  if (/^[^\r\n]*\r(?!\n)/.test(there!)) {
    if (there!.includes("\r\n")) return failed(`${path} has line ends of several kinds. Change it with a command.`);
    return whole(`${file.slice(0, lines.from)}${plus && `${lines.fresh}\n`}${file.slice(lines.from + lines.old.length + 1)}`);
  }
  return `${begin}\n${update}${path}\n@@\n${marked("-", lines.old)}${plus}${end}`;
}

/** A step in which nothing happens, for a moment when Codex has to sum up. No AI ever hears of it. */
const pauseName = "teletraan_pause";
/** How the ids of those calls begin that were given to Codex after another one of the same answer. */
const nextId = "next_";
export const pause = () => ({ type: "function_call", id: `fc_${crypto.randomUUID()}`, call_id: `call_${crypto.randomUUID()}`, name: pauseName, arguments: "{}" });

/** Finds out which call such a patch came from. */
export function fromPatch(patch: string): { name: string; given: string; problem?: string } {
  if (!patch.startsWith(begin)) {
    try {
      const { name, given, problem } = JSON.parse(patch) as Failed;
      return { name, given, problem };
    } catch {
      return { name: "edit_file", given: JSON.stringify({ patch }) };
    }
  }
  const lines = patch.split("\n").slice(1, -1);
  const all = (sign: string) => lines.filter((line) => line.startsWith(sign) && !line.startsWith("***")).map((line) => line.slice(1));
  const linesWith = (sign: string) => all(sign).join("\n");
  const content = all("+").map((line) => `${line}\n`).join("");
  const added = lines.find((line) => line.startsWith(add));
  if (added) return { name: "write_file", given: JSON.stringify({ path: added.slice(add.length), content }) };
  const path = lines.find((line) => line.startsWith(update))?.slice(update.length) ?? "";
  if (patch.endsWith(`${toTheEnd}${end}`)) return { name: "write_file", given: JSON.stringify({ path, content }) };
  return { name: "edit_file", given: JSON.stringify({ path, old_text: linesWith("-"), new_text: linesWith("+") }) };
}

// ---------- What Codex asks ----------

/**
 * What Codex's own tools say to an AI that doesn't know them. The fewer tools and words there are, the better a smaller one uses
 * them, and the less of a free limit goes. What isn't named here is left out.
 */
const simpler: Record<string, { about: string; properties: Record<string, string> }> = {
  exec_command: {
    about: "Runs a command in your folder, and returns what it printed. One that is still running after yield_time_ms gives you a session_id. With that, write_stdin waits for more.",
    properties: {
      cmd: "The command.",
      workdir: "Another folder to run it in.",
      yield_time_ms: "How long to wait for it, up to 30000.",
      sandbox_permissions: "Leave this out. Use require_escalated only after the command failed because it could not reach the network or a file outside of your folder. The person is then asked.",
      justification: "Only with require_escalated: why the command needs that.",
    },
  },
  write_stdin: {
    about: "Waits for more from a command that is still running, or types something into it.",
    properties: { session_id: "From exec_command.", chars: "What to type. Leave it out to only wait.", yield_time_ms: "How long to wait, up to 300000." },
  },
};

/** Some AIs refuse a tool because of these. */
function plain(schema: any): any {
  if (Array.isArray(schema)) return schema.map(plain);
  if (typeof schema !== "object" || schema === null) return schema;
  const { $schema, additionalProperties, ...rest } = schema;
  // A property can have the name of one of these.
  return Object.fromEntries(Object.entries(rest).map(([name, value]) => [name, name === "properties" ? Object.fromEntries(Object.entries(value as object).map(([key, inner]) => [key, plain(inner)])) : plain(value)]));
}

export function toolsFor(tools: any[] = [], sees: boolean): Tool[] {
  return tools.flatMap((tool): Tool[] => {
    if (tool.type === "custom" && tool.name === "apply_patch") return fileTools;
    if (tool.type !== "function" || (tool.name === "view_image" && !sees)) return [];
    const { name, description = "", parameters = { type: "object", properties: {} } } = tool;
    const { properties = {}, ...schema } = parameters;
    const words = simpler[name];
    const kept = words ? Object.fromEntries(Object.entries(words.properties).flatMap(([property, description]) => (properties[property] ? [[property, { ...properties[property], description }]] : []))) : properties;
    return [{ type: "function", function: { name, description: words?.about ?? description, parameters: plain({ ...schema, properties: kept }) } }];
  });
}

/** What an AI said of its own, packed into the one field that Codex keeps without looking into it. */
const pack = (route: string, own: object) => Buffer.from(JSON.stringify({ route, own })).toString("base64");
function unpack(packed: unknown): { route?: string; own?: { message?: Record<string, unknown>; calls?: Record<string, unknown>[] } } {
  try {
    return JSON.parse(Buffer.from(String(packed), "base64").toString());
  } catch {
    // Not from here.
    return {};
  }
}

/** Whether there can be half of a character in this JSON. Many services refuse that. */
const hasHalves = (json: string) => /\\u[dD][89a-fA-F]/.test(json);
/** What an AI wanted, but at least an object in JSON. Many services refuse everything after a call that isn't one. */
function asObject(given: string): string {
  try {
    const wanted = JSON.parse(given);
    if (typeof wanted === "object" && wanted !== null && !Array.isArray(wanted)) return hasHalves(given) ? JSON.stringify(wanted, (_, value) => (typeof value === "string" ? value.toWellFormed() : value)) : given;
  } catch {
    // It was cut off, or a weaker AI wrote it. The answer to the call already says what was wrong.
  }
  return JSON.stringify({ invalid: given });
}

/** Turns the conversation that Codex sends into messages. */
export function messagesFor(input: any[], { route, sees, asked }: Listener): Message[] {
  const messages: Message[] = [];
  /** Pictures that tools answered with. Only the person can show one, and only after all answers. */
  let seen: string[] = [];
  let own: ReturnType<typeof unpack>["own"];
  const lastOf = (role: Message["role"]) => (messages.at(-1)?.role === role ? messages.at(-1) : undefined);

  const say = (words: string, shown: string[] = []) => {
    const parts: Part[] = [...(words ? [{ type: "text" as const, text: words }] : []), ...(sees ? shown : []).map((url) => ({ type: "image_url" as const, image_url: { url } }))];
    if (!sees && shown.length > 0) parts.push({ type: "text", text: "(There was a picture here, which you can't see.)" });
    if (parts.length === 0) return;
    const last = lastOf("user");
    const all = [...(last ? (typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : last.content) : []), ...parts];
    const content = all.every((part) => part.type === "text") ? all.map((part) => (part as { text: string }).text).join("\n\n") : all;
    if (last) last.content = content;
    else messages.push({ role: "user", content });
  };
  const show = () => {
    if (seen.length > 0) say("This is the picture.", seen);
    seen = [];
  };
  /** The message of the AI that this belongs to. A new one starts after it got an answer. */
  const spoken = (): Message => {
    show();
    if (!lastOf("assistant") || own) messages.push({ role: "assistant", content: "", ...own?.message });
    return messages.at(-1)!;
  };
  /** What the AI added to its calls, in the same order, and whether the first of them is still to come. */
  let [pendingCalls, isFirst]: [Record<string, unknown>[], boolean] = [[], false];
  const call = (id: string, name: string, given: string) => {
    const before = id.startsWith(nextId) ? messages.findLast(({ role }) => role !== "tool") : undefined;
    // An answer before this one can have added something to calls that were never made.
    if (!before && !isFirst) pendingCalls = [];
    isFirst = false;
    // The AI said all calls of an answer at once, before it got the answer to any of them.
    ((before?.tool_calls ? before : spoken()).tool_calls ??= []).push({ id: shortId(id), type: "function", function: { name, arguments: asObject(given) }, ...pendingCalls.shift() });
    own = undefined;
  };
  /** What our own tools found wrong, by the id of the call. */
  const problems = new Map<string, string>();
  const calls = new Set<string>();
  const pauses = new Set<string>();

  // Thoughts only matter until the person says something new. An AI leaves out older ones by itself, and they cost.
  const turn = input.findLastIndex((item) => item.type === "message" && item.role === "user");
  for (const [index, item] of input.entries()) {
    if (item.type === "reasoning") {
      const packed = index > turn ? unpack(item.encrypted_content) : {};
      own = packed.route === route ? packed.own : undefined;
      [pendingCalls, isFirst] = [[...(own?.calls ?? [])], true];
    } else if (item.type === "message" && item.role === "assistant") {
      const words = text(item.content);
      const message = spoken();
      own = undefined;
      message.content = [message.content, words].filter(Boolean).join("\n\n");
    } else if (item.type === "message") {
      show();
      [own, pendingCalls] = [undefined, []];
      // Only what comes first is an order for all of it. Many take no such message later.
      if (item.role !== "user" && messages.every(({ role }) => role === "system")) {
        const first = messages[0];
        if (first) first.content = `${first.content as string}\n\n${text(item.content)}`;
        else messages.push({ role: "system", content: text(item.content) });
      } else say(text(item.content), pictures(item.content));
    } else if (item.type === "function_call" && item.name === pauseName) {
      pauses.add(item.call_id);
    } else if (item.type === "function_call_output" && pauses.has(item.call_id)) {
      continue;
    } else if (item.type === "function_call") {
      calls.add(item.call_id);
      call(item.call_id, item.name, item.arguments || "{}");
    } else if (item.type === "custom_tool_call") {
      const { name, given, problem } = { ...fromPatch(item.input), ...asked?.get(item.call_id) };
      calls.add(item.call_id);
      if (problem) problems.set(item.call_id, problem);
      call(item.call_id, name, given);
    } else if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
      const said = problems.get(item.call_id) ?? text(item.output);
      seen.push(...pictures(item.output));
      if (calls.delete(item.call_id)) messages.push({ role: "tool", tool_call_id: shortId(item.call_id), content: said });
      else say(`An earlier answer: ${said}`);
    }
  }
  show();
  // Every call needs an answer, also one that the person stopped.
  for (const id of [...calls].map(shortId)) {
    const at = messages.findIndex(({ tool_calls }) => tool_calls?.some((call) => call.id === id));
    let place = at + 1;
    while (messages[place]?.role === "tool") place++;
    messages.splice(place, 0, { role: "tool", tool_call_id: id, content: "Stopped before it was done." });
  }
  return messages;
}

// ---------- What the AI answered ----------

/** A command only leaves the sandbox if the AI can say why. Without a reason, weaker ones ask for that all the time, and the person would have to say no each time. */
function withReason(name: string, given: string): string {
  if (name !== "exec_command" || !given.includes("require_escalated")) return given;
  try {
    const { sandbox_permissions, justification, ...rest } = JSON.parse(given);
    return typeof justification === "string" && justification.trim() ? given : JSON.stringify(rest);
  } catch {
    return given;
  }
}

/**
 * Turns an answer into what Codex expects, one call after the other. Codex starts all commands that it gets at the same time,
 * and then a build could begin before the cleaning up is done. So it gets the next call when it has done the one before, and
 * a change of a file is made from what is in there by then.
 */
export function* itemsFor({ text: words, calls, own, isCut }: Answer, route: string, files: Files): Generator<Record<string, unknown>[], undefined> {
  const { read, asked } = files;
  let before = files.before;
  const additions = calls.map(({ id, type, function: called, ...extra }) => extra);
  const hasOwn = Object.keys(own).length > 0 || additions.some((extra) => Object.keys(extra).length > 0);
  const made = (kind: string) => `${kind}_${crypto.randomUUID().replaceAll("-", "")}`;
  const first = [
    // Only for an answer that goes on, because it is over after any other.
    ...(hasOwn && calls.length > 0 ? [{ type: "reasoning", id: made("rs"), summary: [], encrypted_content: pack(route, { message: own, calls: additions }) }] : []),
    ...(words.trim() ? [{ type: "message", id: made("msg"), role: "assistant", content: [{ type: "output_text", text: words.toWellFormed(), annotations: [] }] }] : []),
  ];
  if (calls.length === 0) yield first;
  for (const [index, call] of calls.entries()) {
    const name = nameIn(call.function.name).toWellFormed();
    // Two calls must not have the same id, and some AIs count from zero each time.
    const ids = { id: made("fc"), call_id: index === 0 ? made("call") : `${nextId}${made("call")}` };
    const given = (call.function.arguments || "{}").toWellFormed();
    const isChange = name === "write_file" || name === "edit_file";
    if (isChange) asked?.set(ids.call_id, { name, given });
    const problem = name === "write_file" ? unread(given, { read, before }) : undefined;
    if (before !== undefined) before += `\n${given}`;
    yield [...(index === 0 ? first : []), isChange ? { type: "custom_tool_call", ...ids, name: "apply_patch", input: problem ? JSON.stringify({ name, given, problem } satisfies Failed) : toPatch(name, given, read, isCut && index === calls.length - 1) } : { type: "function_call", ...ids, name, arguments: withReason(name, given) }];
  }
  return undefined;
}

/** The id of the call that this was the answer to, if nothing else happened since and it is really done. */
export function doneNow(input: any[]): string | undefined {
  const last = input.at(-1);
  if (last?.type !== "function_call_output" && last?.type !== "custom_tool_call_output") return undefined;
  // Codex doesn't wait for a command that takes long.
  return /^Process running with session ID/m.test(text(last.output)) ? undefined : last.call_id;
}
