import { existsSync, readFileSync } from "node:fs";
import { Agent as PlainAgent, request as plainly, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { Agent, request as safely, type AgentOptions } from "node:https";
import { createSecureContext, getCACertificates } from "node:tls";
import { trustNames } from "../gate.ts";
import type { Answer, Call, Message, Part, Tool } from "./translate.ts";

// Asks one AI one question, over the web or on this computer.

/** An AI said no, or nothing. */
export class NoAnswer extends Error {
  /** The code of HTTP, or 0 if there was no answer at all. */
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
  /** Some repeat the key that they were given. It has no place on a screen or in the log. */
  constructor(status: number, headers: IncomingHttpHeaders, body: string, key?: string) {
    const withoutKey = (text: string) => (key ? text.replaceAll(key, "…") : text);
    super(plain(withoutKey(sentenceIn(body))) || `code ${status}`);
    [this.status, this.headers, this.body] = [status, headers, withoutKey(body)];
  }
}

/** Without anything that could change the screen of a terminal, or turn a line around. */
const plain = (text: string) => text.slice(0, 1000).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 400);

/** The sentence for people in an error. Each service puts it somewhere else. */
function sentenceIn(body: string): string {
  try {
    const all = JSON.parse(body);
    const said = Array.isArray(all) ? all[0] : all;
    const words = said?.error?.message ?? said?.message ?? said?.errors?.[0]?.message ?? said?.error ?? said?.detail ?? said?.title;
    return typeof words === "string" ? words : "";
  } catch {
    // A whole web page is no sentence.
    return /^\s*</.test(body) ? "" : body;
  }
}

let agent: Agent | undefined;
/** Goes through the proxy that this computer has to use, if any, and trusts what the person's own settings trust. */
function agentHere(): Agent {
  const own = [...new Set(trustNames.flatMap((name) => process.env[name] ?? []))].flatMap((file) => (existsSync(file) ? readFileSync(file, "utf8") : []));
  const ca = [...new Set([...getCACertificates("default"), ...getCACertificates("system"), ...own])];
  return (agent ??= new Agent({ keepAlive: true, secureContext: createSecureContext({ ca }), proxyEnv: process.env } as AgentOptions));
}

/** For this computer and the person's own network, where no proxy has a part in it. */
const near = new PlainAgent();

export interface Question {
  url: string;
  key?: string;
  /** Asks with this. Without it, only fetches. */
  body?: unknown;
  signal?: AbortSignal;
  /** How long it may say nothing. */
  patience?: number;
}

/** Sends a request. A key goes to exactly this address: this follows no redirect, because that could lead anywhere. */
export const send = ({ url, key, body, signal, patience = 20_000 }: Question): Promise<IncomingMessage> =>
  new Promise((resolve, reject) => {
    const isSafe = url.startsWith("https:");
    const headers = {
      accept: "application/json, text/event-stream",
      "user-agent": "teletraan-i",
      ...(key && { authorization: `Bearer ${key}` }),
      ...(body !== undefined && { "content-type": "application/json" }),
    };
    const request = (isSafe ? safely : plainly)(url, { method: body === undefined ? "GET" : "POST", headers, signal, agent: isSafe ? agentHere() : near }, resolve);
    const fail = ({ message, code }: NodeJS.ErrnoException) => reject(new NoAnswer(0, {}, message || String(code)));
    request.on("error", fail).setTimeout(patience, () => request.destroy(new Error(`It said nothing for ${Math.round(patience / 1000)} seconds.`)));
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });

/** Everything in an answer, as far as anybody would want to read it. */
export async function all(answer: IncomingMessage, most = 20_000_000): Promise<string> {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const piece of answer as AsyncIterable<Buffer>) {
    pieces.push(piece);
    if ((size += piece.length) > most) break;
  }
  return Buffer.concat(pieces).toString();
}

/** Why there is no answer. Without its text, which can break off too, the number still says a lot. */
const problemIn = async (answer: IncomingMessage, { key }: Question) => new NoAnswer(answer.statusCode!, answer.headers, await all(answer, 100_000).catch(() => ""), key);

/** Fetches something and reads it. */
export async function read(question: Question): Promise<any> {
  const answer = await send(question);
  if (answer.statusCode !== 200) throw await problemIn(answer, question);
  const body = await all(answer).catch(({ message }: Error) => {
    throw new NoAnswer(0, {}, `The answer broke off: ${message}`);
  });
  try {
    return JSON.parse(body);
  } catch {
    // Such as a page to sign in to a hotel's network, or a service that ended.
    throw new NoAnswer(0, {}, "What came back is not from this service.");
  }
}

/** More than any AI says at once, in letters. */
const longestAnswer = 30_000_000;
/** The lines of an answer that comes in piece by piece. */
async function* linesOf(answer: IncomingMessage): AsyncGenerator<string> {
  let [rest, size] = ["", 0];
  answer.setEncoding("utf8");
  for await (const piece of answer as AsyncIterable<string>) {
    if ((size += piece.length) > longestAnswer) throw new Error("it never ended");
    const lines = piece.split("\n");
    lines[0] = rest + lines[0];
    rest = lines.pop()!;
    yield* lines;
  }
  if (rest) yield rest;
}

/** Asks, and makes sure that an answer begins. */
async function begin(question: Question): Promise<IncomingMessage> {
  const answer = await send(question);
  if (answer.statusCode !== 200) throw await problemIn(answer, question);
  return answer;
}

/** An answer that breaks off, or that comes with an error in the middle. */
async function whole<T>(headers: IncomingHttpHeaders, listen: () => Promise<T>): Promise<T> {
  try {
    return await listen();
  } catch (error) {
    throw error instanceof NoAnswer ? error : new NoAnswer(0, headers, `The answer broke off: ${(error as Error).message}`);
  }
}

/** Where AIs put their thoughts. */
const thoughts = ["reasoning", "reasoning_content", "reasoning_details"];

/** Puts the calls of an answer together from their pieces. */
function collect(calls: Call[]) {
  const byNumber = new Map<unknown, Call>();
  return (piece: any): void => {
    const { index, id, type, function: called = {}, ...own } = piece;
    // Some give no number, and then each piece is a whole call.
    let call = (index ?? undefined) === undefined ? undefined : byNumber.get(index);
    // One of them counts every call as the first one.
    if (call && id && call.id && id !== call.id && called.name) call = undefined;
    if (!call) {
      call = { id: id ?? "", type: "function", function: { name: "", arguments: "" } };
      calls.push(call);
      byNumber.set(index, call);
    }
    if (id) call.id = id;
    if (called.name && call.function.name !== called.name) call.function.name += called.name;
    if (called.arguments) call.function.arguments += typeof called.arguments === "string" ? called.arguments : JSON.stringify(called.arguments);
    for (const [name, value] of Object.entries(own)) if (value !== null && value !== undefined) call[name] = value;
  };
}

const statusOf = (error: any) => {
  const code = Number(error?.code ?? error?.status);
  // Z.ai has numbers of its own from 1000 on, and most of them are about limits.
  return code >= 400 && code < 600 ? code : code >= 1000 ? 429 : 502;
};

/** Asks in the way that almost all of them understand. */
export async function askChat(question: Omit<Question, "body">, model: string, messages: Message[], tools: Tool[], extra: Record<string, unknown> = {}): Promise<Answer> {
  const body = { model, messages, ...(tools.length > 0 && { tools }), stream: true, ...extra };
  const answer = await begin({ ...question, url: `${question.url}/chat/completions`, body });
  const { headers } = answer;
  return whole(headers, async () => {
    const result: Answer = { text: "", calls: [], own: {} };
    const addCall = collect(result.calls);
    let isOver = false;
    const hear = (said: any) => {
      if (said.error) throw new NoAnswer(statusOf(said.error), headers, JSON.stringify(said), question.key);
      const choice = said.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) isOver = true;
      if (choice.finish_reason === "error") throw new NoAnswer(502, headers, JSON.stringify(choice.error ?? "It ended with an error."), question.key);
      if (choice.finish_reason === "length") result.isCut = true;
      const piece = choice.delta ?? choice.message ?? {};
      result.text += typeof piece.content === "string" ? piece.content : Array.isArray(piece.content) ? piece.content.map((part: any) => part.text ?? "").join("") : "";
      for (const name of thoughts) {
        const more = piece[name];
        if (typeof more === "string") result.own[name] = `${result.own[name] ?? ""}${more}`;
        else if (Array.isArray(more)) ((result.own[name] ??= []) as unknown[]).push(...more);
      }
      if (piece.extra_content) result.own.extra_content = piece.extra_content;
      for (const call of piece.tool_calls ?? []) addCall(call);
    };
    if (headers["content-type"]?.includes("json")) {
      hear(JSON.parse(await all(answer)));
    } else {
      for await (const line of linesOf(answer)) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") isOver = true;
        else if (data) hear(JSON.parse(data));
      }
    }
    if (!isOver) throw new Error("it ended too soon");
    return { ...result, calls: result.calls.filter((call) => call.function.name) };
  });
}

const [picture, words] = [
  (part: Part) => (part.type === "image_url" ? part.image_url.url.replace(/^data:[^,]*,/, "") : []),
  (content: Message["content"]) => (typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? part.text : [])).join("\n\n")),
];
const parsed = (given: string): unknown => {
  try {
    return JSON.parse(given);
  } catch {
    return {};
  }
};

/**
 * Asks Ollama in its own way. In the other way, it cuts off the beginning of a long conversation without a word, and
 * nobody can tell it to hold more. An agent would forget its task like that.
 */
export async function askOllama(question: Omit<Question, "body">, model: string, messages: Message[], tools: Tool[], room: number): Promise<Answer> {
  const names = new Map(messages.flatMap(({ tool_calls }) => tool_calls ?? []).map(({ id, function: { name } }) => [id, name]));
  const body = {
    model,
    messages: messages.map(({ role, content, tool_calls, tool_call_id, thinking }) => ({
      role,
      content: words(content),
      ...(Array.isArray(content) && { images: content.flatMap(picture) }),
      ...(typeof thinking === "string" && { thinking }),
      ...(tool_calls && { tool_calls: tool_calls.map(({ function: { name, arguments: given } }) => ({ function: { name, arguments: parsed(given) } })) }),
      ...(tool_call_id && { tool_name: names.get(tool_call_id) }),
    })),
    ...(tools.length > 0 && { tools }),
    stream: true,
    // Fails if it is too long, and doesn't cut anything off.
    truncate: false,
    options: { num_ctx: room },
    // An agent runs commands in between, and loading it again takes long.
    keep_alive: "15m",
  };
  const answer = await begin({ ...question, url: `${question.url}/api/chat`, body });
  return whole(answer.headers, async () => {
    const result: Answer = { text: "", calls: [], own: {} };
    const addCall = collect(result.calls);
    let isOver = false;
    for await (const line of linesOf(answer)) {
      if (!line.trim()) continue;
      const said = JSON.parse(line);
      if (said.error) throw new NoAnswer(statusOf(said), answer.headers, line, question.key);
      const { content = "", thinking = "", tool_calls = [] } = said.message ?? {};
      result.text += content;
      if (thinking) result.own.thinking = `${result.own.thinking ?? ""}${thinking}`;
      for (const { id, function: called } of tool_calls) addCall({ id, function: { name: called.name, arguments: called.arguments ?? {} } });
      if (said.done) isOver = true;
      if (said.done_reason === "length") result.isCut = true;
    }
    if (!isOver) throw new Error("it ended too soon");
    return result;
  });
}
