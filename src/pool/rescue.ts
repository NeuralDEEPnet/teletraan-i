import type { Answer, Call, Tool } from "./translate.ts";

// Weaker AIs write some calls into their text, and the program that runs them doesn't always recognize that. This finds
// those calls. An answer can also just speak of such marks, and then it is an answer like any other.

/** Some put more than the name there, such as "functions.exec_command" or a mark of their own format. */
export const nameIn = (name: string) => name.replace(/<\|.*$/s, "").replace(/^functions?[.:]/, "").replace(/:\d+$/, "").trim();

const marks = /\[TOOL_CALLS\]|<\|?tool_calls?(?:_begin|_start)?\|?>|<function=/g;
const closing = /<\/tool_calls?>|<\|?\/?tool_calls?_end\|?>|<\/function>/g;
/** What stands after a mark that means a call: JSON, also in a block of code, a name with something in it, or the way of Qwen and MiMo. */
const isCall = /^(?:```\w*\s*)?(?:[{[]|<function=[\w.-]+\s*[>{[])|^[\w.:-]+\s*(?:(?:<\|[^|]{0,40}\|>|\[CALL_ID\][\w-]{0,40})\s*){0,2}(?:```\w*\s*)?(?:\{|\[ARGS\]|<arg_key>)|^function<\|tool_sep\|>/;
const fence = /`{3,}|~{3,}/;
// No AI needs so many, and a hostile one could keep us busy.
const most = 200;

type Said = { name: string; input: unknown };

interface Piece {
  /** What stands after a mark. */
  text: string;
  /** Whether it could also be an example. */
  isUnsure: boolean;
}
interface Pieces {
  before: string;
  pieces: Piece[];
  /** All that is said besides the calls. */
  words: string;
}

/**
 * Cuts a text at each mark that has something like a call after it. Nobody can tell from outside what a call in a block of
 * code is, or between such marks in a line. And weak AIs don't always end a block. So a call is only sure if no such mark
 * comes before it.
 */
function cutAtMarks(text: string): Pieces {
  const places: { before: number; after: number; isUnsure: boolean }[] = [];
  const ends = [...text.matchAll(closing)].slice(0, most * 2).map(({ 0: { length }, index }) => index + length);
  const words: string[] = [];
  /** Up to where it is read, and whether a block began by then. What a call writes to a file can have blocks too, and they don't count. */
  let [out, lastEnd, hasBlocks, seen] = [0, 0, false, 0];
  const readTo = (to: number) => {
    if (to <= out) return;
    words.push(text.slice(out, to));
    hasBlocks ||= fence.test(words.at(-1)!);
    out = to;
  };
  for (const { 0: mark, index } of text.matchAll(marks)) {
    if (++seen > most) break;
    const after = mark === "<function=" ? index : index + mark.length;
    const next = text.slice(after, index + 400).trimStart();
    if (!isCall.test(next)) continue;
    const line = text.slice(Math.max(lastEnd, index - 1000), index).split("\n").at(-1)!;
    readTo(index);
    // One call can have two marks, and the second one is no different.
    const isUnsure = index < lastEnd ? places.at(-1)!.isUnsure : hasBlocks || line.split("`").length % 2 === 0;
    places.push({ before: index, after, isUnsure });
    out = lastEnd = ends.find((end) => end > index) ?? text.length;
  }
  readTo(text.length);
  return { before: text.slice(0, places[0]?.before), pieces: places.map(({ after, isUnsure }, at) => ({ text: text.slice(after, places[at + 1]?.before), isUnsure })).filter(({ text }) => text.trim()), words: words.join("\n").replace(closing, "") };
}

/** What is in a block of code, if there is nothing else. */
function insideOf(text: string): string | undefined {
  const all = text.trim();
  const [begin] = /^(?:`{3,}|~{3,})[\w-]*\s*/.exec(all) ?? [];
  if (!begin) return undefined;
  let end = all.length;
  while (end > begin.length && all[end - 1] === all[0]) end--;
  return all.slice(begin.length, end);
}

/** What is said before a call, without what only belongs to the call. */
const withoutEnd = (before: string) => before.replace(/(?:(?<!`)`{3,}[\w-]*|(?<!~)~{3,}[\w-]*|<\|tool_calls_begin\|>)\s*$/, "").trim();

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
  // Llama forgets the end of the first tag at times.
  const [begin = "", name] = /^<function=([\w.-]+)\s*>?/.exec(piece) ?? [];
  if (!name) return undefined;
  const properties = (tools.find((tool) => tool.function.name === nameIn(name))?.function.parameters.properties ?? {}) as Record<string, { type?: unknown }>;
  const input: Record<string, unknown> = {};
  const [inside = "", ...parts] = piece.slice(begin.length).split("<parameter=");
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
  const [, before, given = piece] = /^(?:function<\|tool_sep\|>)?([\w.:-]+)(?:<\|[^|]{0,40}\|>|\[CALL_ID\][\w-]{0,40}|\[ARGS\]|\s|```(?:json)?)*(\{[^]*\})$/.exec(piece) ?? [];
  try {
    const said = JSON.parse(given);
    if (before) return [{ name: before, input: said }];
    return [said].flat().map((call) => {
      const { name, arguments: input, parameters } = typeof call.function === "object" ? call.function : { name: call.function, ...call };
      return { name: String(name), input: input ?? parameters ?? {} };
    });
  } catch {
    return undefined;
  }
}

/** What is said after a mark. Words can follow after the end of a call, and they don't belong to it. */
function readPiece(piece: string, tools: Tool[]): Said[] | undefined {
  const ends = [...piece.matchAll(closing)].slice(0, 20).map(({ index }) => index);
  for (const end of [...ends, piece.length]) {
    const call = piece.slice(0, end).trim().replace(/^```\w*\s*/, "").replace(/(?<!\s)\s*```$/, "");
    const said = call.startsWith("<function=") ? fromTags(call, tools) : /^[\w.:-]+\s*<arg_key>/.test(call) ? fromPairs(call, tools) : fromJson(call);
    if (said) return said;
  }
  return undefined;
}

/** DeepSeek writes its marks with characters of its own. */
const withPlainMarks = (text: string) => text.replace(/<｜[^<>\n]{0,40}｜>/g, (mark) => mark.replaceAll("｜", "|").replaceAll("▁", "_"));

/** What an AI says after its thoughts. The mark where they begin is missing at times. What a call writes to a file can have these marks too. */
function afterThoughts(text: string): string {
  const [thoughts = "", ...rest] = text.split("</think>");
  return rest.length > 0 && (/^\s*<think>/.test(thoughts) || thoughts.search(marks) < 0) ? rest.join("</think>") : text;
}

/** Something that no answer says about a tool, unless it is a call or an example of one. There are more ways to write one than anybody can know. */
const smells = (text: string, tools: Tool[]) => {
  // No tool that one could have has other characters.
  const names = tools.map(({ function: { name } }) => name.replace(/[^\w-]/g, ".")).join("|");
  return names !== "" && new RegExp(`(?:"(?:name|function)"\\s*:\\s*"|\\b(?:name|function)="|<function=|\\bto=|\\|>)(?:functions?[.:])?(?:${names})(?![\\w-])`).test(text);
};

/** A call and nothing else, without any mark. */
function onlyCall(text: string, tools: Tool[]): Said[] | undefined {
  const all = text.trim().replace(/^<\|python_tag\|>\s*/, "");
  const said = /^[{[]/.test(all) && /"(?:arguments|parameters)"\s*:/.test(all) ? fromJson(all) : undefined;
  return said?.length && said.every(({ name }) => tools.some((tool) => tool.function.name === nameIn(name))) ? said : undefined;
}

/**
 * Finds calls that ended up in the text. Undefined if there is something like that, but nobody can tell what it wants. Then
 * the AI has to be asked again, because its answer would look like the end of its work. `isUnsure` if they could also be an
 * example, so that nobody may just do what they say. With `isMeant`, that is already known.
 */
export function rescued(answer: Answer, tools: Tool[], isMeant = false): (Answer & { isUnsure?: true }) | undefined {
  if (answer.calls.length > 0) return answer;
  const callsOf = (said: Said[]) => said.map(({ name, input }): Call => ({ id: "", type: "function", function: { name: nameIn(name), arguments: typeof input === "string" ? input : JSON.stringify(input) } }));
  const all = withPlainMarks(answer.text);
  const spoken = afterThoughts(all);
  const text = spoken.trim() ? spoken : all;
  // In its thoughts, an AI can also decide against a call.
  const isThought = !spoken.trim() || text.includes("</think>");
  // Some put their call into a block of code. If they say nothing else at all, that is no example.
  const inside = insideOf(text);
  const only = onlyCall(inside ?? text, tools);
  if (only) return { ...answer, text: "", calls: callsOf(only) };
  const bare = inside === undefined ? undefined : cutAtMarks(inside);
  const { before, pieces } = bare && bare.pieces.length > 0 && !bare.before.trim() && !fence.test(bare.words) ? bare : cutAtMarks(text);
  if (pieces.length === 0) return !smells(text, tools) ? answer : isMeant ? undefined : { ...answer, isUnsure: true };
  // After a real one, the work goes on in any case, and then nobody has to know what an example was for.
  const sure = isMeant ? pieces : pieces.filter(({ isUnsure }) => !isUnsure && !isThought);
  if (sure.length === 0) return { ...answer, isUnsure: true };
  const said = sure.map(({ text }) => readPiece(text, tools));
  if (!said.every((calls) => calls?.every(({ name }) => tools.some((tool) => tool.function.name === nameIn(name))))) return undefined;
  const calls = callsOf(said.flatMap((calls) => calls!));
  return calls.length > 0 ? { ...answer, text: withoutEnd(before), calls } : undefined;
}

/** What to ask an AI whose answer is unsure. Only it can tell. */
export const didYouMean = "Your answer has a tool call in its text, so it did not run. Did you mean to run it? Then make that tool call again now, as a real one. If it was only an example, make no call, and answer with one word: example";

const fill = "(?:only|just|merely|simply|purely|meant|intended|mean|it|this|that|was|as|to|be|for|an?|the)\\s+";
/** Not in the name of a file, and not before what it is an example of, such as in "an example page". */
const example = `(?:${fill}){0,7}(?:examples?|illustrations?|demonstrations?)(?!\\.\\w)(?=[.,:;!?*"'\`)]|\\s*(?:\\n|$)|\\s+(?:of|for|to|that|how|demonstrat\\w*|show\\w*)\\b)`;
const saysExample = new RegExp(`^\\W*(?:(?:yes|no|sorry)\\W+)?${example}|\\b(?:it|this|that|these|those|they|calls?|block|one)(?:\\s+(?:was|is|were|are)|['’]s)\\s+${example}|\\bI\\s+(?:only\\s+|just\\s+)?(?:meant|intended|gave|showed)\\s+${example}`, "i");
const saysOther = new RegExp(`(?:\\bnot|n['’]t|\\bnever)\\s+(?:${fill}){0,7}examples?\\b`, "i");
const saysNo = /^\W*no\b(?! (?:problem|worries))/i;
const saysNotToRun = /^\W*no\W[^.!?\n]{0,20}(?:\bnot|n['’]t)\s+(?:mean|want|intend)\s+(?:to\s+run\s+(?:it|this|that)|(?:it|this|that)\s+to\s+run)(?=\s*[.,:;!?\n]|\s*$)/i;
/** Words of somebody who may not want that it runs. */
const saysDoubt = /\b(?:examples?|illustrat\w*|demonstrat\w*)\b(?!\.\w)(?!\s+\w)|\b(?:the|this|that) format\b|(?:\bnot|n['’]t|\bno need|\bnothing)\b[^.!?\n]{0,40}\b(?:run|execute[ds]?|call)\b/i;

/**
 * What an AI means by its answer to that. Undefined if it is still not clear: a job could end before its work is done, or
 * something could run that nobody wanted.
 */
export function clearedUp(unsure: Answer, second: Answer, tools: Tool[]): Answer | undefined {
  // Thoughts are no answer. Their beginning is missing at times.
  const text = afterThoughts(withPlainMarks(second.text));
  if (second.calls.length === 0) {
    const { pieces, words } = cutAtMarks(text);
    // Only what it says outside of any block.
    const said = words.split(fence).filter((_, index) => index % 2 === 0).join("\n").slice(0, 2000);
    if (!saysOther.test(said)) {
      if (saysExample.test(said) || saysNotToRun.test(said)) return { ...unsure, calls: [] };
      const isNo = saysNo.test(said);
      if (isNo && pieces.length === 0 && !smells(text, tools)) return { ...unsure, calls: [] };
      // "No" and then the call once more can mean anything.
      if (isNo || saysDoubt.test(said)) return undefined;
    }
  }
  const meant = rescued({ ...second, text }, tools, true);
  return meant?.calls.length ? { ...meant, text: withoutEnd(cutAtMarks(afterThoughts(withPlainMarks(unsure.text))).before) } : undefined;
}
