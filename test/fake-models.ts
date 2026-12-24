import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { howToSee } from "../src/providers/codex.ts";

/**
 * Stand-ins for the model services, so the real Claude Code, Codex and Antigravity programs can be driven
 * without an account. The scripted model asks for one action, then says it is done.
 */
export type Action =
  /** Run a command, if `leave` is set outside the sandbox. With `insist`, try again after a no. */
  | { run: string; leave?: string; insist?: boolean }
  /** Create this file with the given content, through the provider's own editing tool. */
  | { write: string; content: string }
  /** Read this file through the provider's own tool for that. */
  | { read: string }
  /** Look for this text in all files below a folder, through Claude Code's own tool for that. */
  | { find: string; below: string }
  /** Start a subagent that does this. */
  | { helper: Action }
  /** Use one of Teletraan I's own tools, or one that only this provider has. It can say how to look at what comes back. */
  | { use: string; with: any; isVisual?: boolean }
  /** Start a reply and never finish it. */
  | "hang"
  /** Say that the person's plan has nothing left. */
  | "used up";

/** What to do, which can depend on the last message from the person. */
export type Script = Action | ((prompt: string) => Action);

export interface FakeModel {
  url: string;
  /** Resolves when the first model request arrives. */
  called: Promise<void>;
  /** Every model request so far, as JSON. */
  requests: string[];
  /** The address each of them was sent to. */
  paths: string[];
  /** What each question of any kind showed to be let in. */
  keys: string[];
  close(): void;
}

type Reply = (body: any, response: ServerResponse) => void;

async function serve(path: RegExp, reply: Reply, models?: object[]): Promise<FakeModel> {
  let markCalled!: () => void;
  const called = new Promise<void>((resolve) => (markCalled = resolve));
  const requests: string[] = [];
  const paths: string[] = [];
  const keys: string[] = [];
  const server = createServer(async (request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of request) chunks.push(chunk as Buffer);
    } catch {
      // The program broke off its question, for example because it was stopped.
      return;
    }
    keys.push(request.headers.authorization ?? "");
    if (models && request.url === "/v1/models") return void response.end(JSON.stringify({ data: models }));
    if (request.method !== "POST" || !path.test(new URL(request.url!, "http://x").pathname)) {
      response.writeHead(404, { "content-type": "application/json" }).end("{}");
      return;
    }
    requests.push(Buffer.concat(chunks).toString());
    paths.push(request.url!);
    reply(JSON.parse(requests.at(-1)!), response);
    markCalled();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    called,
    requests,
    paths,
    keys,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

function event(response: ServerResponse, data: { type: string } & Record<string, unknown>): void {
  if (!response.headersSent) response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** When a used up plan has something left again, in seconds. */
const fullAgain = Math.floor(Date.now() / 1000) + 7200;
export const fullAgainAt = new Date(fullAgain * 1000).toISOString();
/** Answers as the real services do when a plan is used up. */
const refuse = (response: ServerResponse, headers: Record<string, string>, error: object) =>
  void response.writeHead(429, { "content-type": "application/json", ...headers }).end(JSON.stringify({ type: "error", error }));

type Doing = Exclude<Action, string>;
const forHelper = "You are the helper.";
let lastId = 0;

/** What Claude Code's model would send to take an action. */
function claudeTool(action: Doing, shell: string): [name: string, input: object] {
  if ("helper" in action) return ["Agent", { description: "Get help", prompt: forHelper, subagent_type: "general-purpose" }];
  if ("use" in action) return [`mcp__teletraan__${action.use}`, action.with];
  if ("write" in action) return ["Write", { file_path: action.write, content: action.content }];
  if ("read" in action) return ["Read", { file_path: action.read }];
  if ("find" in action) return ["Grep", { pattern: action.find, path: action.below, output_mode: "content" }];
  return [shell, { command: action.run, description: action.leave ?? "Test command", ...(action.leave ? { dangerouslyDisableSandbox: true } : {}) }];
}

export const fakeAnthropic = (script: Script) =>
  serve(/^\/v1\/messages$/, (body, response) => {
    // Only what came after the last message from the person counts as an answer.
    const texts = ({ content }: any): string[] => (typeof content === "string" ? [content] : content.flatMap((part: any) => part.text ?? []));
    const isPrompt = (message: any) => message.role === "user" && texts(message).some((text) => !text.startsWith("<"));
    const sincePrompt = body.messages.slice(body.messages.findLastIndex(isPrompt));
    const isAnswer = JSON.stringify(sincePrompt).includes('"tool_result"');
    const action = typeof script === "function" ? script(texts(sincePrompt[0]).join("\n")) : script;
    if (action === "used up") {
      const limit = { "unified-status": "rejected", "unified-reset": String(fullAgain), "unified-representative-claim": "five_hour" };
      return refuse(response, Object.fromEntries(Object.entries(limit).map(([name, value]) => [`anthropic-ratelimit-${name}`, value])), { type: "rate_limit_error", message: "Too many requests" });
    }
    event(response, {
      type: "message_start",
      message: {
        id: `msg_${++lastId}`, type: "message", role: "assistant", model: body.model, content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
      },
    });
    if (action === "hang") return;
    const mine = "helper" in action && JSON.stringify(body.messages[0]).includes(forHelper) ? action.helper : action;
    const has = (name: string) => body.tools?.some((tool: any) => tool.name === name);
    // It has no Bash in a container of Windows.
    const [name, input] = claudeTool(mine as Doing, has("Bash") ? "Bash" : "PowerShell");
    const canAct = has(name);
    const block = isAnswer || !canAct ? { type: "text", text: "" } : { type: "tool_use", id: `toolu_${++lastId}`, name, input: {} };
    const delta =
      block.type === "text"
        ? { type: "text_delta", text: "All done." }
        : { type: "input_json_delta", partial_json: JSON.stringify(input) };
    event(response, { type: "content_block_start", index: 0, content_block: block });
    event(response, { type: "content_block_delta", index: 0, delta });
    event(response, { type: "content_block_stop", index: 0 });
    event(response, {
      type: "message_delta",
      delta: { stop_reason: block.type === "text" ? "end_turn" : "tool_use", stop_sequence: null },
      usage: { output_tokens: 1 },
    });
    event(response, { type: "message_stop" });
    response.end();
  });

/** What Codex's model would send to take an action. It writes JavaScript that calls the tools. */
function codexTool(action: Doing, step: number): object | undefined {
  const call = { id: `call_${++lastId}`, call_id: `call_${lastId}` };
  const code = (input: string) => ({ ...call, type: "custom_tool_call", namespace: "functions", name: "exec", input });
  const helper = (name: string, args: object) => ({ ...call, type: "function_call", namespace: "collaboration", name, arguments: JSON.stringify(args) });
  if ("helper" in action) {
    return [helper("spawn_agent", { task_name: "helper", message: forHelper }), helper("wait_agent", { timeout_ms: 20_000 })][step];
  }
  if (step > 0) return undefined;
  if ("use" in action) {
    const answer = `await tools.${action.use}(${JSON.stringify(action.with)})`;
    return code(action.isVisual ? `const answer = ${answer}; ${howToSee.split("write: ")[1]}` : `text(${answer})`);
  }
  if ("write" in action) {
    const patch = `*** Begin Patch\n*** Add File: ${action.write}\n+${action.content}\n*** End Patch`;
    return code(`text(await tools.apply_patch(${JSON.stringify(patch)}))`);
  }
  // It has no tools of its own for these.
  if ("read" in action) return code(`text(await tools.exec_command(${JSON.stringify({ cmd: `cat ${action.read}` })}))`);
  if ("find" in action) return code(`text(await tools.exec_command(${JSON.stringify({ cmd: `grep -r ${action.find} ${action.below}` })}))`);
  const leaving = action.leave ? { sandbox_permissions: "require_escalated", justification: action.leave } : {};
  return code(`text(await tools.exec_command(${JSON.stringify({ cmd: action.run, ...leaving })}))`);
}

export function fakeOpenAI(script: Script) {
  let mainThread: string | undefined;
  return serve(/^\/v1\/responses$/, (body, response) => {
    // A helper also sees everything its parent did, up to its own task. The reason for a no is not a new task.
    const isPrompt = (item: any) => {
      const text = JSON.stringify(item);
      return (item.type === "message" && item.role === "user" && !text.includes("The person said no")) || text.includes("Message Type: NEW_TASK");
    };
    const sincePrompt = body.input.slice(body.input.findLastIndex(isPrompt));
    const action = typeof script === "function" ? script(sincePrompt[0].content.map((part: any) => part.text).join("\n")) : script;
    if (action === "used up") {
      const limit = { "x-codex-primary-used-percent": "100", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": String(fullAgain) };
      return refuse(response, limit, { type: "usage_limit_reached", plan_type: "plus", resets_at: fullAgain });
    }
    event(response, { type: "response.created", response: { id: "resp_1" } });
    if (action === "hang") return;
    const thread = JSON.parse(body.client_metadata["x-codex-turn-metadata"]).thread_id;
    mainThread ??= thread;
    const mine = "helper" in action && thread !== mainThread ? action.helper : action;
    const step = sincePrompt.filter((item: any) => /_call_output$/.test(item.type)).length;
    const item = codexTool(mine as Doing, step) ?? {
      type: "message", id: `msg_${++lastId}`, role: "assistant", content: [{ type: "output_text", text: "All done." }],
    };
    event(response, { type: "response.output_item.done", output_index: 0, item });
    event(response, {
      type: "response.completed",
      response: {
        id: "resp_1",
        usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 },
      },
    });
    response.end();
  });
}

/** What any other AI would send to take an action, with the tools that the free pool gives it. */
function chatTool(action: Doing): [name: string, args: object] {
  if ("helper" in action) throw new Error("It has no helpers");
  if ("use" in action) return [action.use, action.with];
  if ("write" in action) return ["write_file", { path: action.write, content: action.content }];
  const command = "read" in action ? `cat ${action.read}` : "find" in action ? `grep -r ${action.find} ${action.below}` : action.run;
  return ["exec_command", { cmd: command, ...("run" in action && action.leave && { sandbox_permissions: "require_escalated", justification: action.leave }) }];
}

/** Speaks as almost all services do. */
export const fakeChat = (script: Script, models: object[] = [{ id: "fake-1", context_length: 64_000, supports_vision: true }]) =>
  serve(/^\/v1\/chat\/completions$/, (body, response) => {
    const textOf = ({ content }: any): string => (typeof content === "string" ? content : content.map((part: any) => part.text ?? "").join("\n"));
    // Neither the reason for a no nor a picture from a tool is a new task.
    const isPrompt = (message: any) => message.role === "user" && !/^(The person said no|This is the picture)/.test(textOf(message));
    const sincePrompt = body.messages.slice(body.messages.findLastIndex(isPrompt));
    const action = typeof script === "function" ? script(textOf(sincePrompt[0])) : script;
    if (action === "used up") return refuse(response, { "x-ratelimit-reset": String(fullAgain * 1000) }, { code: 429, message: "Rate limit exceeded: free-models-per-day" });
    const say = (piece: object, finish_reason: string | null = null) => response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: piece, finish_reason }] })}\n\n`);
    response.writeHead(200, { "content-type": "text/event-stream" });
    say({ role: "assistant", content: "" });
    if (action === "hang") return;
    if (sincePrompt.some(({ role }: any) => role === "tool")) say({ content: "All done." }, "stop");
    else {
      const [name, args] = chatTool(action);
      const given = JSON.stringify(args);
      say({ tool_calls: [{ index: 0, id: "call_0", type: "function", function: { name, arguments: given.slice(0, 5) } }] });
      say({ tool_calls: [{ index: 0, function: { arguments: given.slice(5) } }] }, "tool_calls");
    }
    response.end("data: [DONE]\n\n");
  }, models);

/** What Antigravity's model would send to take an action. */
function googleTool(action: Doing): [name: string, args: object] {
  if ("helper" in action) return ["invoke_subagent", { TypeName: "self", Role: "Helper", Prompt: forHelper }];
  if ("use" in action) return [action.use, action.with];
  if ("write" in action) return ["write_file", { Path: action.write, Content: action.content, Overwrite: true }];
  if ("read" in action) return ["read_file", { Path: action.read }];
  // It has no tool to search files, so it runs a command.
  const [command, why] = "find" in action ? [`grep -r ${action.find} ${action.below}`] : [action.run, action.leave];
  return ["run_command", { CommandLine: command, WaitMsBeforeAsync: 10_000, toolSummary: why ?? "Test command" }];
}

export const fakeGoogle = (script: Script) =>
  serve(/:streamGenerateContent$/, (body, response) => {
    const texts = (content: any): string[] => content.parts.flatMap((part: any) => part.text ?? []);
    const insists = typeof script === "object" && "run" in script && script.insist;
    // The reason for a no is not a new task.
    const isPrompt = (content: any) => content.role === "user" && texts(content).length > 0 && (insists || !texts(content).some((text) => text.includes("The person said no")));
    const sincePrompt = body.contents.slice(body.contents.findLastIndex(isPrompt));
    const action = typeof script === "function" ? script(texts(sincePrompt[0]).join("\n")) : script;
    // It also asks a small model for a title, without any tools.
    const names: string[] = (body.tools ?? []).flatMap((tool: any) => (tool.functionDeclarations ?? []).map(({ name }: any) => name));
    if (action === "hang" && names.length > 0) return;
    const mine = typeof action === "object" && "helper" in action && JSON.stringify(body.contents).includes(forHelper) && !JSON.stringify(body.contents).includes("invoke_subagent") ? action.helper : action;
    const [name, args] = googleTool(typeof mine === "string" ? { run: "exit" } : (mine as Doing));
    const acts = names.includes(name) && !JSON.stringify(sincePrompt).includes('"functionResponse"');
    const part = acts ? { functionCall: { id: `call_${++lastId}`, name, args }, thoughtSignature: "AAAA" } : { text: "All done." };
    const reply = {
      candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP", index: 0 }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      modelVersion: "fake",
      responseId: `response_${++lastId}`,
    };
    response.end(`data: ${JSON.stringify(reply)}\r\n\r\n`);
  });
