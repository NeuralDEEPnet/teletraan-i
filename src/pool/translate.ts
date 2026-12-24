import { createHash } from "node:crypto";
import { normalize } from "node:path";
import { isElsewhere } from "../reach.ts";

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
  /** On an older Windows, Codex can write files, but it has no safe way to read one. So it gets each file whole. */
  onlyWhole?: boolean;
  asked?: Asked;
}

/** The whole lines around a text, because a patch knows only those. */
function wholeLines(file: string, old: string, fresh: string): { old: string; fresh: string } | undefined {
  const start = file.indexOf(old);
  if (start < 0) return undefined;
  const before = file.slice(file.lastIndexOf("\n", start - 1) + 1, start);
  const stop = start + old.length;
  // Something that ends with a line end already ends with a whole line.
  const next = old.endsWith("\n") ? stop : file.indexOf("\n", stop);
  const after = file.slice(stop, next < 0 ? undefined : next);
  return { old: withoutLast(before + old + after), fresh: withoutLast(before + fresh + after) };
}

interface Making extends Pick<Files, "onlyWhole"> {
  /** Whether the end of the answer is missing. */
  isCut?: boolean;
  /** Hears what will be in the file. */
  wrote?: (path: string, content: string) => void;
}

/** Turns a call of our two tools into a patch. */
export function toPatch(name: string, given: string, read: ReadFile, { isCut, wrote, onlyWhole }: Making = {}): string {
  const failed = (problem: string) => JSON.stringify({ name, given, problem } satisfies Failed);
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(given);
  } catch {
    return failed(isCut ? "Your answer was too long, so its end was cut off, and nothing was written. Write the file in smaller parts: the beginning with write_file, and then add to it with edit_file." : "The arguments are not valid JSON.");
  }
  const { path, content, old_text: old, new_text: fresh } = input ?? {};
  if (typeof path !== "string" || !path.trim() || path.includes("\n")) return failed("path is missing.");
  if (isElsewhere(path)) return failed("Give the path from your own folder on, such as src/page.txt.");
  const there = read(path);
  const file = there?.replaceAll("\r\n", "\n");
  /** This also takes the place of a file that is there already. */
  const whole = (content: string) => `${begin}\n${add}${path}\n${marked("+", withoutLast(content))}${end}`;
  if (name === "write_file") {
    if (typeof content !== "string") return failed("content is missing.");
    const wanted = content.replaceAll("\r\n", "\n");
    wrote?.(path, wanted);
    // Codex only keeps the line ends of Windows in a file that it changes, and not in one that it writes anew.
    if (file && there!.includes("\r\n") && !onlyWhole) return `${begin}\n${update}${path}\n@@\n${marked("-", withoutLast(file))}${marked("+", withoutLast(wanted))}${toTheEnd}${end}`;
    return whole(wanted);
  }
  if (typeof old !== "string" || typeof fresh !== "string") return failed("old_text or new_text is missing.");
  if (file === undefined) return failed(`There is no file ${path}. To create it, use write_file.`);
  if (!old) return failed("old_text is empty. To replace the whole file, use write_file.");
  const [wanted, better] = [old, fresh].map((lines) => lines.replaceAll("\r\n", "\n")) as [string, string];
  const times = file.split(wanted).length - 1;
  if (times === 0) return failed(`old_text is not in ${path}. Read the file again, and copy the text exactly, with its spaces.`);
  if (times > 1) return failed(`old_text is in ${path} ${times} times. Add more of the lines around it, so that it is there once.`);
  const result = file.replace(wanted, () => better);
  wrote?.(path, result);
  if (onlyWhole) return whole(result);
  const lines = wholeLines(file, wanted, better)!;
  return `${begin}\n${update}${path}\n@@\n${marked("-", lines.old)}${lines.fresh || better ? marked("+", lines.fresh) : ""}${end}`;
}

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
  const linesWith = (sign: string) => lines.filter((line) => line.startsWith(sign) && !line.startsWith("***")).map((line) => line.slice(1)).join("\n");
  const added = lines.find((line) => line.startsWith(add));
  if (added) return { name: "write_file", given: JSON.stringify({ path: added.slice(add.length), content: `${linesWith("+")}\n` }) };
  const path = lines.find((line) => line.startsWith(update))?.slice(update.length) ?? "";
  if (patch.endsWith(`${toTheEnd}${end}`)) return { name: "write_file", given: JSON.stringify({ path, content: `${linesWith("+")}\n` }) };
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

/** What an AI wanted, but at least an object in JSON. Many services refuse everything after a call that isn't one. */
function asObject(given: string): string {
  try {
    const wanted = JSON.parse(given);
    if (typeof wanted === "object" && wanted !== null && !Array.isArray(wanted)) return given;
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
  /** What the AI added to its calls, in the same order. */
  let pendingCalls: Record<string, unknown>[] = [];
  const call = (id: string, name: string, given: string) => {
    (spoken().tool_calls ??= []).push({ id: shortId(id), type: "function", function: { name, arguments: asObject(given) }, ...pendingCalls.shift() });
    own = undefined;
  };
  /** What our own tools found wrong, by the id of the call. */
  const problems = new Map<string, string>();
  const calls = new Set<string>();

  // Thoughts only matter until the person says something new. An AI leaves out older ones by itself, and they cost.
  const turn = input.findLastIndex((item) => item.type === "message" && item.role === "user");
  for (const [index, item] of input.entries()) {
    if (item.type === "reasoning") {
      const packed = index > turn ? unpack(item.encrypted_content) : {};
      own = packed.route === route ? packed.own : undefined;
      pendingCalls = [...(own?.calls ?? [])];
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

/** Some put more than the name there, such as "functions.exec_command" or a mark of their own format. */
const nameIn = (name: string) => name.replace(/<\|.*$/s, "").replace(/^functions?[.:]/, "").trim();

const marks = /\[TOOL_CALLS\]|<\|?tool_calls?(?:_begin|_start)?\|?>/g;
/** Cuts a text at each such mark that has something like a call after it. An answer can also just speak of these marks. */
function cutAtMarks(text: string, tools: Tool[]): string[] {
  const places: [before: number, after: number][] = [];
  let seen = 0;
  for (const { 0: mark, index } of text.matchAll(marks)) {
    // No AI needs so many, and a hostile one could keep us busy.
    if (++seen > 200) break;
    const next = nameIn(text.slice(index + mark.length, index + mark.length + 200));
    if (text[index - 1] !== "`" && (/^[{[]/.test(next) || tools.some((tool) => next.startsWith(tool.function.name)))) places.push([index, index + mark.length]);
  }
  return [text.slice(0, places[0]?.[0]), ...places.map(([, after], at) => text.slice(after, places[at + 1]?.[0]))];
}
/**
 * Finds calls that ended up in the text, because the program that runs an AI didn't recognize them. Weaker ones do that a lot.
 * Undefined if there is something like that, but nobody can tell what it wants.
 */
export function rescued(answer: Answer, tools: Tool[]): Answer | undefined {
  const [before = "", ...pieces] = cutAtMarks(answer.text, tools);
  if (pieces.length === 0 || answer.calls.length > 0) return answer;
  const calls = pieces.map((piece) => piece.replace(/<\/?\|?\/?tool_calls?(?:_end)?\|?>\s*$/, "").trim()).filter(Boolean).flatMap((piece): (Call | undefined)[] => {
    const [, named, given = piece] = /^([\w.-]+)\s*(?:\[ARGS\]\s*)?(\{[^]*\})$/.exec(piece) ?? [];
    try {
      const said = JSON.parse(given);
      return (named ? [{ name: named, arguments: said }] : [said].flat()).map((call) => {
        const [name, input] = [nameIn(String(call.name)), call.arguments ?? call.parameters ?? {}];
        return tools.some((tool) => tool.function.name === name) ? { id: "", type: "function", function: { name, arguments: typeof input === "string" ? input : JSON.stringify(input) } } : undefined;
      });
    } catch {
      return [undefined];
    }
  });
  return calls.length > 0 && calls.every((call) => call !== undefined) ? { ...answer, text: before.trim(), calls } : undefined;
}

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

/** Turns an answer into what Codex expects. */
export function itemsFor({ text: words, calls, own, isCut }: Answer, route: string, { read, onlyWhole, asked }: Files): Record<string, unknown>[] {
  // Codex carries out all calls one after the other, so each has to count with what those before it change.
  const changed = new Map<string, string>();
  const readNow: ReadFile = (path) => changed.get(normalize(path)) ?? read(path);
  const making = (isLast: boolean): Making => ({ isCut: isCut === true && isLast, onlyWhole, wrote: (path, content) => void changed.set(normalize(path), content) });
  const additions = calls.map(({ id, type, function: called, ...extra }) => extra);
  const hasOwn = Object.keys(own).length > 0 || additions.some((extra) => Object.keys(extra).length > 0);
  const made = (kind: string) => `${kind}_${crypto.randomUUID().replaceAll("-", "")}`;
  return [
    // Only for an answer that goes on, because it is over after any other.
    ...(hasOwn && calls.length > 0 ? [{ type: "reasoning", id: made("rs"), summary: [], encrypted_content: pack(route, { message: own, calls: additions }) }] : []),
    ...(words.trim() ? [{ type: "message", id: made("msg"), role: "assistant", content: [{ type: "output_text", text: words, annotations: [] }] }] : []),
    ...calls.map((call, index) => {
      const name = nameIn(call.function.name);
      // Two calls must not have the same id, and some AIs count from zero each time.
      const ids = { id: made("fc"), call_id: made("call") };
      const given = call.function.arguments || "{}";
      if (name !== "write_file" && name !== "edit_file") return { type: "function_call", ...ids, name, arguments: withReason(name, given) };
      asked?.set(ids.call_id, { name, given });
      return { type: "custom_tool_call", ...ids, name: "apply_patch", input: toPatch(name, given, readNow, making(index === calls.length - 1)) };
    }),
  ];
}
