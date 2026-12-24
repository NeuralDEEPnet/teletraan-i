import type { Answer, Call, Tool } from "./translate.ts";

// Weaker AIs write some calls into their text, and the program that runs them doesn't always recognize that. This finds
// those calls. An answer can also just speak of such marks, and then it is an answer like any other.

/** Some put more than the name there, such as "functions.exec_command" or a mark of their own format. */
export const nameIn = (name: string) => name.replace(/<\|.*$/s, "").replace(/^functions?[.:]/, "").trim();

const marks = /\[TOOL_CALLS\]|<\|?tool_calls?(?:_begin|_start)?\|?>|<function=/g;
const closing = /<\/tool_calls?>|<\|?\/?tool_calls?_end\|?>|<\/function>/g;
/** What stands after a mark that means a call: JSON, also in a block of code, a name with something in it, or the way of Qwen and MiMo. */
const isCall = /^(?:```\w*\s*)?(?:[{[]|<function=[\w.-]+>)|^[\w.:-]+\s*(?:(?:<\|[^|]{0,40}\|>|\[CALL_ID\][\w-]{0,40})\s*)?(?:\{|\[ARGS\]|<arg_key>)/;
/** Which tool a call names, as far as anybody can tell without reading all of it. */
const named = /^(?:```\w*\s*)?(?:[{[][^]{0,40}?"name"\s*:\s*"([^"]{1,80})"|<function=([\w.-]+)>|([\w.:-]+))/;
// No AI needs so many, and a hostile one could keep us busy.
const most = 200;

type Said = { name: string; input: unknown };

/** Where blocks of code begin and end, one after the other. One can stand in another, if that one has longer marks. */
function blocksIn(text: string): number[] {
  const places: number[] = [];
  let open = "";
  for (const { 0: line, index } of text.matchAll(/^.*(?:```|~~~).*$/gm)) {
    if (open) {
      const [, end = ""] = /^[ \t>]*(`{3,}|~{3,})(?!\w)/.exec(line) ?? [];
      if (!end.startsWith(open)) continue;
      places.push(index);
      open = "";
      continue;
    }
    const marks = [...line.matchAll(/`{3,}|~{3,}/g)];
    const last = marks.at(-1)!;
    if (marks.length % 2 === 1) {
      places.push(index + last.index);
      open = last[0];
      // Otherwise, all of it is in this line.
    } else places.push(index + marks[0]!.index, index + last.index);
  }
  return places;
}

interface Piece {
  /** What stands after a mark. */
  text: string;
  /** Whether it could also be an example. */
  isUnsure: boolean;
}
/** Cuts a text at each mark that has something like a call after it. */
function cutAtMarks(text: string, isOffered: (name: string) => boolean): { before: string; pieces: Piece[] } {
  const places: { before: number; after: number; isUnsure: boolean }[] = [];
  let seen = 0;
  const blocks = blocksIn(text);
  const ends = [...text.matchAll(closing)].slice(0, most).map(({ index }) => index);
  let passed = 0;
  for (const { 0: mark, index } of text.matchAll(marks)) {
    if (++seen > most) break;
    while (blocks[passed]! < index) passed++;
    const isOwnMark = mark === "<function=";
    const next = text.slice(isOwnMark ? index : index + mark.length, index + 400).trimStart();
    const isInline = text.slice(text.lastIndexOf("\n", index) + 1, index).slice(-1000).split("`").length % 2 === 0;
    if (!isCall.test(next)) continue;
    let isUnsure = false;
    if (passed % 2 === 1) {
      // Some put a real call into a block of code. But if they go on speaking after that, it is an example.
      // What it writes to a file can have such blocks of its own, and they don't end this one.
      const over = ends.find((at) => at > index) ?? index;
      const end = blocks.find((at) => at > over) ?? -1;
      const name = named.exec(next)?.slice(1).find(Boolean) ?? "";
      if (!isOffered(nameIn(name)) || (end >= 0 && text.slice(text.indexOf("\n", end) >>> 0, end + 100_000).trim())) continue;
      // An answer can end with an example, too. Only with nothing before it, it can't be one.
      const [begin, last] = [blocks[passed - 1]!, places.at(-1)];
      isUnsure = last && last.before > begin ? last.isUnsure : text.slice(0, begin).trim() !== "" || !/^(?:`+|~+)[\w-]*\s*$/.test(text.slice(begin, index));
    } else if (isInline) continue;
    places.push({ before: index, after: isOwnMark ? index : index + mark.length, isUnsure });
  }
  return { before: text.slice(0, places[0]?.before), pieces: places.map(({ after, isUnsure }, at) => ({ text: text.slice(after, places[at + 1]?.before), isUnsure })).filter(({ text }) => text.trim()) };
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
  const { before, pieces } = cutAtMarks(answer.text, isOffered);
  if (pieces.length === 0 || answer.calls.length > 0) return answer;
  // After a real one, the work goes on in any case, and then nobody has to know what an example was for.
  const sure = pieces.filter(({ isUnsure }) => !isUnsure);
  const isUnsure = sure.length === 0;
  const calls: Call[] = [];
  for (const { text } of isUnsure ? pieces : sure) {
    const said = readPiece(text, tools);
    if (!said?.every(({ name }) => isOffered(nameIn(name)))) return undefined;
    calls.push(...said.map(({ name, input }): Call => ({ id: "", type: "function", function: { name: nameIn(name), arguments: typeof input === "string" ? input : JSON.stringify(input) } })));
  }
  return calls.length > 0 ? { ...answer, text: before.replace(/(?:(?:```+|~~~+)\w*|<\|tool_calls_begin\|>)\s*$/, "").trim(), calls, ...(isUnsure && { isUnsure }) } : undefined;
}

/** What to ask an AI whose answer is unsure. Only it can tell. */
export const didYouMean = "Your answer has a tool call in a block of code, so it did not run. Did you mean to run it? Then make that tool call again now, as a real one. If it was only an example, say only: example";

/** What it means by its answer to that. Undefined if that is still not clear: a job could end before its work is done. */
export function clearedUp(unsure: Answer, second: Answer, tools: Tool[]): Answer | undefined {
  // Small ones say it in more words than they should. But a word of this kind can also be in the name of a file.
  const saysExample = /^\W*(?:(?:yes|no|sorry)\W+)?(?:(?:it|this|that|these|they)(?: was| is|['’]s| were| are) )?(?:only |just )?(?:an )?examples?(?=[.,:;!*"'`]*(?:\s|$))/i;
  if (second.calls.length === 0 && saysExample.test(second.text.replace(/^\s*<think>[^]*?<\/think>/, ""))) return { ...unsure, calls: [] };
  const meant = rescued(second, tools);
  return meant?.calls.length ? { ...meant, text: rescued(unsure, tools)?.text ?? "" } : undefined;
}
