import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { PoolEmpty, type Answered, type AskedFor } from "./pool.ts";

// Codex can work with other models than its own, if they speak as OpenAI does. This is a server on this computer that
// does: Codex asks it, and it asks whichever AI can take the job. So Codex never sees a key, and neither does any command.

export interface Switchboard {
  url: string;
  /** Codex has to show this each time, so that nobody else on this computer can use the person's services. */
  token: string;
  close(): Promise<void>;
}

async function bodyOf(request: IncomingMessage): Promise<any> {
  const pieces: Buffer[] = [];
  for await (const piece of request as AsyncIterable<Buffer>) pieces.push(piece);
  return JSON.parse(Buffer.concat(pieces).toString());
}

/** Begins an answer in the pieces that Codex waits for. */
function begin(response: ServerResponse) {
  const id = `resp_${randomBytes(12).toString("hex")}`;
  const send = (event: { type: string; [more: string]: unknown }) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.writeHead(200, { "content-type": "text/event-stream" });
  send({ type: "response.created", response: { id } });
  return { id, send };
}
function deliver(response: ServerResponse, { items, filled }: Answered): void {
  const { id, send } = begin(response);
  items.forEach((item, index) => {
    send({ type: "response.output_item.added", output_index: index, item });
    send({ type: "response.output_item.done", output_index: index, item });
  });
  const usage = { input_tokens: filled, input_tokens_details: null, output_tokens: 0, output_tokens_details: null, total_tokens: filled };
  send({ type: "response.completed", response: { id, usage } });
  response.end();
}

/** When Codex hears it like this while it sums up a conversation, it leaves out the beginning and tries again. */
function sayTooLong(response: ServerResponse, message: string): void {
  const { id, send } = begin(response);
  send({ type: "response.failed", response: { id, status: "failed", error: { code: "context_length_exceeded", message } } });
  response.end();
}

/** Opens one for one agent. `onEnd` hears why it can't go on, in words for the person. */
export async function openSwitchboard(answer: (question: AskedFor) => Promise<Answered>, onEnd: (reason: PoolEmpty) => void): Promise<Switchboard> {
  const token = randomBytes(32).toString("hex");
  const isFromCodex = ({ headers: { authorization = "" } }: IncomingMessage) => {
    const [given, wanted] = [authorization, `Bearer ${token}`].map((text) => Buffer.from(text)) as [Buffer, Buffer];
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  };
  const refuse = (response: ServerResponse, status: number, type: string, message: string) =>
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { type, message } }));

  const server = createServer((request, response) => {
    if (!isFromCodex(request)) return refuse(response, 401, "unauthorized", "Only for Teletraan I's own agents.");
    if (request.method !== "POST" || request.url !== "/v1/responses") return refuse(response, 404, "not_found", "There is nothing here.");
    bodyOf(request).then(answer).then((answered) => deliver(response, answered)).catch((error: Error) => {
      if (response.destroyed) return;
      const reason = error instanceof PoolEmpty ? error : new PoolEmpty(error.message);
      onEnd(reason);
      if (reason.isTooLong) return sayTooLong(response, reason.message);
      // Codex asks again after most errors, and only this server knows whether that would help. It never does after these.
      refuse(response, 400, "invalid_request_error", reason.message);
    });
  });
  // An answer can take as long as it needs.
  server.requestTimeout = 0;
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  server.unref();
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    token,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
