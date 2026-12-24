import type { Answer, Call, Tool } from "./translate.ts";

// Weaker AIs write some calls into their text, and the program that runs them doesn't always recognize that. This finds
// those calls. An answer can also just speak of such marks, and then it is an answer like any other.

/** Some put more than the name there, such as "functions.exec_command" or a mark of their own format. */
export const nameIn = (name: string) => name.replace(/<\|.*$/s, "").replace(/^functions?[.:]/, "").trim();

const marks = /\[TOOL_CALLS\]|<\|?tool_calls?(?:_begin|_start)?\|?>|<function=/g;
const closing = /<\/tool_calls?>|<\|?\/?tool_calls?_end\|?>|<\/function>/g;
/** What stands after a mark that means a call: JSON, also in a block of code, a name with something in it, or the way of Qwen and MiMo. */
const isCall = /^(?:```\w*\s*)?(?:[{[]|<function=[\w.-]+>)|^[\w.:-]+\s*(?:(?:<\|[^|]{0,40}\|>|\[CALL_ID\][\w-]{0,40})\s*)?(?:\{|\[ARGS\]|<arg_key>)/;
const fences = /^[ \t]*(?:```|~~~)/gm;
/** Which tool a call names, as far as anybody can tell without reading all of it. */
const named = /^(?:```\w*\s*)?(?:[{[][^]{0,40}?"name"\s*:\s*"([^"]{1,80})"|<function=([\w.-]+)>|([\w.:-]+))/;
// No AI needs so many, and a hostile one could keep us busy.
const most = 200;

type Said = { name: string; input: unknown };

/** Cuts a text at each mark that has something like a call after it. `isUnsure` if one of them could also be an example. */
function cutAtMarks(text: string, isOffered: (name: string) => boolean): { pieces: string[]; isUnsure: boolean } {
  let isUnsure = false;
  const places: [before: number, after: number][] = [];
  let seen = 0;
  /** Where blocks of code begin and end, one after the other. */
  const blocks = [...text.matchAll(fences)].map(({ index }) => index);
  let passed = 0;
  for (const { 0: mark, index } of text.matchAll(marks)) {
    if (++seen > most) break;
    while (blocks[passed]! < index) passed++;
    const isOwnMark = mark === "<function=";
    const next = text.slice(isOwnMark ? index : index + mark.length, index + 400).trimStart();
    const isInline = text.slice(text.lastIndexOf("\n", index) + 1, index).slice(-1000).replace(/^\s*```/, "").split("`").length % 2 === 0;
    if (isInline || !isCall.test(next)) continue;
    if (passed % 2 === 1) {
      // Some put a real call into a block of code. But if they go on speaking after that, it is an example.
      const end = blocks[passed] ?? -1;
      const name = named.exec(next)?.slice(1).find(Boolean) ?? "";
      if (!isOffered(nameIn(name)) || (end >= 0 && text.slice(text.indexOf("\n", end) >>> 0, end + 100_000).trim())) continue;
      // An answer can end with an example, too. Only with nothing before it, it can't be one.
      isUnsure ||= text.slice(0, blocks[passed - 1]).trim() !== "";
    }
    places.push([index, isOwnMark ? index : index + mark.length]);
  }
  return { pieces: [text.slice(0, places[0]?.[0]), ...places.map(([, after], at) => text.slice(after, places[at + 1]?.[0]))], isUnsure };
}

/** A value between two tags. Without JSON around it, only the tool can tell what a word is. */
function valueOf(text: string, type: unknown): unknown {
  // The line ends next to the tags belong to them.
  const value = text.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  if (type === "string" || type === undefined) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Reads the way of Qwen and MiMo, with a tag for the tool and one for each value. Undefined if its end is missing. */
function fromTags(piece: string, tools: Tool[]): Said[] | undefined {
  const [, name] = /^<function=([\w.-]+)>/.exec(piece) ?? [];
  if (!name) return undefined;
  const properties = (tools.find((tool) => tool.function.name === nameIn(name))?.function.parameters.properties ?? {}) as Record<string, { type?: unknown }>;
  const input: Record<string, unknown> = {};
  const [inside = "", ...parts] = piece.slice(piece.indexOf(">") + 1).split("<parameter=");
  // Llama has JSON there.
  if (parts.length === 0 && inside.trim()) return fromJson(`${name}${inside.trim()}`);
  for (const part of parts) {
    const [from, to] = [part.indexOf(">"), part.lastIndexOf("</parameter>")];
    if (from < 0 || to < from) return undefined;
    const key = part.slice(0, from).trim();
    input[key] = valueOf(part.slice(from + 1, to), properties[key]?.type);
  }
  return [{ name, input }];
}

/** Reads the way of GLM, with a tag for each name and each value. */
function fromPairs(piece: string, tools: Tool[]): Said[] | undefined {
  const [name = "", ...parts] = piece.split("<arg_key>");
  const properties = (tools.find((tool) => tool.function.name === nameIn(name))?.function.parameters.properties ?? {}) as Record<string, { type?: unknown }>;
  const pairs = parts.map((part) => /^([^<]+)<\/arg_key>\s*<arg_value>([^]*)<\/arg_value>\s*$/.exec(part));
  // A value with such a tag in it is more likely two values that lost what stands between them.
  if (!pairs.every((pair) => pair !== null) || pairs.some((pair) => /<\/?arg_/.test(pair![2]!))) return undefined;
  return [{ name: name.trim(), input: Object.fromEntries(pairs.map(([, key = "", value = ""]) => [key.trim(), valueOf(value, properties[key.trim()]?.type)])) }];
}

/** Reads the ways that have JSON in them. */
function fromJson(piece: string): Said[] | undefined {
  const [, before, given = piece] = /^([\w.:-]+)(?:<\|[^|]{0,40}\|>|\[CALL_ID\][\w-]{0,40}|\[ARGS\]|\s)*(\{[^]*\})$/.exec(piece) ?? [];
  try {
    const said = JSON.parse(given);
    return before ? [{ name: before, input: said }] : [said].flat().map((call) => ({ name: String(call.name), input: call.arguments ?? call.parameters ?? {} }));
  } catch {
    return undefined;
  }
}

/** What is said after a mark. Words can follow after the end of a call, and they don't belong to it. */
function readPiece(piece: string, tools: Tool[]): Said[] | undefined {
  const ends = [...piece.matchAll(closing)].slice(0, 20).map(({ index }) => index);
  for (const end of [...ends, piece.length]) {
    const call = piece.slice(0, end).trim().replace(/^```\w*\s*/, "").replace(/\s*```$/, "");
    const said = call.startsWith("<function=") ? fromTags(call, tools) : /^[\w.:-]+\s*<arg_key>/.test(call) ? fromPairs(call, tools) : fromJson(call);
    if (said) return said;
  }
  return undefined;
}

/**
 * Finds calls that ended up in the text. Undefined if there is something like that, but nobody can tell what it wants. Then
 * the AI has to be asked again, because its answer would look like the end of its work. `isUnsure` if they could also be an
 * example, so that nobody may just do what they say.
 */
export function rescued(answer: Answer, tools: Tool[]): (Answer & { isUnsure?: true }) | undefined {
  const isOffered = (name: string) => tools.some((tool) => tool.function.name === name);
  const { pieces: [before = "", ...pieces], isUnsure } = cutAtMarks(answer.text, isOffered);
  if (pieces.length === 0 || answer.calls.length > 0) return answer;
  const calls: Call[] = [];
  for (const piece of pieces.filter((piece) => piece.trim())) {
    const said = readPiece(piece, tools);
    if (!said?.every(({ name }) => isOffered(nameIn(name)))) return undefined;
    calls.push(...said.map(({ name, input }): Call => ({ id: "", type: "function", function: { name: nameIn(name), arguments: typeof input === "string" ? input : JSON.stringify(input) } })));
  }
  return calls.length > 0 ? { ...answer, text: before.replace(/(?:```\w*|<\|tool_calls_begin\|>)\s*$/, "").trim(), calls, ...(isUnsure && { isUnsure }) } : undefined;
}
