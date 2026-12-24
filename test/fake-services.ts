import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import type { Keys } from "../src/pool/keys.ts";
import { Pool, type Job } from "../src/pool/pool.ts";
import type { Source } from "../src/pool/sources.ts";
import { openPool } from "../src/providers/pool.ts";
import type { AgentEvent, ApprovalRequest } from "../src/types.ts";
import { findExecutable } from "../src/which.ts";
import { cleanEnv, putFiles, setup } from "./setup.ts";

// Stand-ins for the services of the free pool, and a pool that has them.

/** Keeps keys as the system's keychain does, but only for one test. */
export function memoryKeys(kept: Record<string, string> = {}): Keys & { kept: Record<string, string> } {
  return { kept, get: async (name) => kept[name], set: async (name, key) => void (kept[name] = key), remove: async (name) => void delete kept[name] };
}

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: object;
  say?: string;
  /** What it calls, one after the other. A text goes there as it is, also if it is no JSON. */
  call?: [name: string, given: object | string];
  calls?: [name: string, given: object | string][];
  more?: object;
  breaks?: true;
  /** Why the answer ends. */
  end?: string;
  /** Events in place of an answer. */
  raw?: string;
  /** How long it thinks, in milliseconds. */
  after?: number;
}
/** A service that answers as the test says, and remembers what it was asked. */
export async function service(t: TestContext, reply: (body: any, count: number) => Reply, models: object[] = [{ id: "one", context_length: 64_000 }]) {
  const asked: { body: any; key?: string }[] = [];
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    let text = "";
    for await (const piece of request) text += piece;
    if (request.method === "GET") return void response.end(JSON.stringify({ data: models }));
    asked.push({ body: JSON.parse(text), key: request.headers.authorization?.replace("Bearer ", "") });
    const { status = 200, headers = {}, body, say, call, calls = call ? [call] : [], more, breaks, end = "stop", raw, after } = reply(asked.at(-1)!.body, asked.length);
    if (after) await new Promise((done) => setTimeout(done, after));
    if (status !== 200) return void response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body ?? {}));
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (raw) return void response.end(raw);
    const send = (choice: object) => response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
    if (more) send({ delta: more });
    if (say) send({ delta: { content: say } });
    if (breaks) return void setTimeout(() => response.destroy(), 20);
    calls.forEach(([name, given], index) => send({ delta: { tool_calls: [{ index, id: `x${index}`, type: "function", function: { name, arguments: typeof given === "string" ? given : JSON.stringify(given) } }] } }));
    send({ delta: {}, finish_reason: end });
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, asked };
}

export const free = (id: string, url: string, more: Partial<Source> = {}): Source => ({
  id, name: id.toUpperCase(), kind: "free", url, learns: "no", keyPage: "https://example.com/keys", models: async () => [{ id: "one", room: 64_000 }], ...more,
});
export const question = { input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Do it" }] }], tools: [{ type: "function", name: "exec_command", parameters: { type: "object", properties: { cmd: { type: "string" } } } }] };
export const said = (answered: { items: any[] }) => answered.items.flatMap(({ content = [] }) => content.map(({ text }: any) => text)).join("");

export function openPoolWith(t: TestContext, sources: Source[], more: Partial<Job> = {}) {
  const { home } = setup(t);
  const folder = join(home, ".teletraan");
  putFiles(folder, { "pool.json": JSON.stringify({ sources: Object.fromEntries(sources.map(({ id }) => [id, { isOn: true }])) }) });
  const keys = memoryKeys(Object.fromEntries(sources.map(({ id }) => [id, `key-of-${id}`])));
  const pool = new Pool({ folder, keys, sources });
  const told: string[] = [];
  const job = (extra: Partial<Job> = {}): Job => ({ project: "/code/shop", read: () => undefined, agree: async () => assert.fail("asked for a yes"), tell: (text) => told.push(text), signal: new AbortController().signal, room: 64_000, ...more, ...extra });
  return { pool, told, job, keys, folder, home };
}

/** Has a real agent of the free pool work in a folder with these files. */
export async function work({ pool, folder, home }: Pick<ReturnType<typeof openPoolWith>, "pool" | "folder" | "home">, files: Record<string, string>, { project = "work", prompt = "Do it", allow = false } = {}) {
  const cwd = join(home, project);
  putFiles(cwd, files);
  const [events, asked]: [AgentEvent[], ApprovalRequest[]] = [[], []];
  const run = openPool(pool, folder).start({
    prompt, cwd, readOnly: [join(home, "notes")], executable: findExecutable("codex", resolve("node_modules/.bin")), env: cleanEnv(home),
    approve: async (request) => (asked.push(request), { allow }), onEvent: (event) => events.push(event),
  });
  return { outcome: await run.done, asked, events, cwd, last: JSON.stringify(events.at(-1)) };
}

const { setInterval, clearInterval } = globalThis;
/** Has time go by a thousand times as fast, so that a test doesn't wait for a break of some minutes. */
export function hurry(t: TestContext): void {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  let left = 0;
  const tick = () => {
    if (left <= 0) return;
    t.mock.timers.tick(1000);
    // What waited for this second comes first.
    if (--left > 0) setImmediate(tick);
  };
  // Windows only looks at its clock every 15 milliseconds or so. There, several seconds go by each time.
  const clock = setInterval(() => ((left = process.platform === "win32" ? 4 : 1), tick()), 1);
  t.after(() => (clearInterval(clock), (left = 0)));
}
/** Waits in that time. */
export const pass = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));
/** Waits for something, whatever the clock says. */
export const once = (isTrue: () => boolean) => new Promise<void>((done) => {
  const look = setInterval(() => isTrue() && (clearInterval(look), done()), 5);
});
