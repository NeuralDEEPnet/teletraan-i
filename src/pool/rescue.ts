import type { Answer, Call, Tool } from "./translate.ts";

// Weaker AIs write some calls into their text, and the program that runs them doesn't always recognize that. This finds
// those calls. An answer can also just speak of such marks, and then it is an answer like any other.

/** Some put more than the name there, such as "functions.exec_command" or a mark of their own format. */
export const nameIn = (name: string) => name.replace(/<\|.*$/s, "").replace(/^functions?[.:]/, "").trim();

const marks = /\[TOOL_CALLS\]|<\|?tool_calls?(?:_begin|_start)?\|?>|<function=/g;
const closing = /<\/tool_calls?>|<\|?\/?tool_calls?_end\|?>|<\/function>/g;
/** What stands after a mark that means a call: JSON, also in a block of code, a name with something in it, or the way of Qwen and MiMo. */
const isCall = /^(?:```\w*\s*)?(?:[{[]|<function=[\w.-]+>)|^[\w.:-]+\s*(?:<\|[^|]{0,40}\|>\s*)?(?:\{|\[ARGS\])/;
/** Which tool a call names, as far as anybody can tell without reading all of it. */
const named = /^(?:```\w*\s*)?(?:[{[][^]{0,40}?"name"\s*:\s*"([^"]{1,80})"|<function=([\w.-]+)>|([\w.:-]+))/;
// No AI needs so many, and a hostile one could keep us busy.
const most = 200;

type Said = { name: string; input: unknown };

/** Cuts a text at each mark that has something like a call after it. */
function cutAtMarks(text: string, isOffered: (name: string) => boolean): string[] {
  const places: [before: number, after: number][] = [];
  let seen = 0;
  /** Whether the text up to `looked` ends within a block of code. */
  let [inCode, looked] = [false, 0];
  for (const { 0: mark, index } of text.matchAll(marks)) {
    if (++seen > most) break;
    for (let fence = text.indexOf("\n```", looked - 1); fence >= 0 && fence < index; fence = text.indexOf("\n```", looked - 1)) [inCode, looked] = [!inCode, fence + 4];
    looked = Math.max(looked, index);
    const isOwnMark = mark === "<function=";
    const next = text.slice(isOwnMark ? index : index + mark.length, index + 400).trimStart();
    if (text[index - 1] === "`" || !isCall.test(next)) continue;
    if (inCode) {
      // Some put a real call into a block of code. But if they go on speaking after that, it is an example.
      const end = text.indexOf("\n```", index);
      const name = named.exec(next)?.slice(1).find(Boolean) ?? "";
      if (!isOffered(nameIn(name)) || (end >= 0 && text.slice(text.indexOf("\n", end + 1) >>> 0, end + 100_000).trim())) continue;
    }
    places.push([index, isOwnMark ? index : index + mark.length]);
  }
  return [text.slice(0, places[0]?.[0]), ...places.map(([, after], at) => text.slice(after, places[at + 1]?.[0]))];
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
  for (const part of piece.split("<parameter=").slice(1)) {
    const [from, to] = [part.indexOf(">"), part.lastIndexOf("</parameter>")];
    if (from < 0 || to < from) return undefined;
    const key = part.slice(0, from).trim();
    input[key] = valueOf(part.slice(from + 1, to), properties[key]?.type);
  }
  return [{ name, input }];
}

/** Reads the ways that have JSON in them. */
function fromJson(piece: string): Said[] | undefined {
  const [, before, given = piece] = /^([\w.:-]+)(?:<\|[^|]{0,40}\|>|\[ARGS\]|\s)*(\{[^]*\})$/.exec(piece) ?? [];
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
    const said = call.startsWith("<function=") ? fromTags(call, tools) : fromJson(call);
    if (said) return said;
  }
  return undefined;
}

/**
 * Finds calls that ended up in the text. Undefined if there is something like that, but nobody can tell what it wants. Then
 * the AI has to be asked again, because its answer would look like the end of its work.
 */
export function rescued(answer: Answer, tools: Tool[]): Answer | undefined {
  const isOffered = (name: string) => tools.some((tool) => tool.function.name === name);
  const [before = "", ...pieces] = cutAtMarks(answer.text, isOffered);
  if (pieces.length === 0 || answer.calls.length > 0) return answer;
  const calls: Call[] = [];
  for (const piece of pieces.filter((piece) => piece.trim())) {
    const said = readPiece(piece, tools);
    if (!said?.every(({ name }) => isOffered(nameIn(name)))) return undefined;
    calls.push(...said.map(({ name, input }): Call => ({ id: "", type: "function", function: { name: nameIn(name), arguments: typeof input === "string" ? input : JSON.stringify(input) } })));
  }
  return calls.length > 0 ? { ...answer, text: before.replace(/(?:```\w*|<\|tool_calls_begin\|>)\s*$/, "").trim(), calls } : undefined;
}
