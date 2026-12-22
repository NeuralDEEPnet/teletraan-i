import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Stand-ins for the model services, so the real Claude Code and Codex programs can be driven
 * without an account. The scripted model asks to run one command, then says it is done.
 * With hang set, it starts a reply and never finishes it.
 */
export interface FakeModel {
  url: string;
  /** Resolves when the first model request arrives. */
  called: Promise<void>;
  close(): void;
}

type Reply = (body: any, response: ServerResponse) => void;

async function serve(path: string, reply: Reply): Promise<FakeModel> {
  let markCalled!: () => void;
  const called = new Promise<void>((resolve) => (markCalled = resolve));
  const server = createServer(async (request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    if (request.method !== "POST" || new URL(request.url!, "http://x").pathname !== path) {
      response.writeHead(404, { "content-type": "application/json" }).end("{}");
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    reply(JSON.parse(Buffer.concat(chunks).toString()), response);
    markCalled();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    called,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

const event = (response: ServerResponse, data: { type: string } & Record<string, unknown>) =>
  response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);

export const fakeAnthropic = (command: string, hang = false) =>
  serve("/v1/messages", (body, response) => {
    const answered = JSON.stringify(body.messages).includes('"tool_result"');
    const canRun = body.tools?.some((tool: any) => tool.name === "Bash");
    const block =
      answered || !canRun
        ? { type: "text", text: "" }
        : { type: "tool_use", id: "toolu_test1", name: "Bash", input: {} };
    const delta =
      block.type === "text"
        ? { type: "text_delta", text: "All done." }
        : { type: "input_json_delta", partial_json: JSON.stringify({ command, description: "Test command" }) };
    event(response, {
      type: "message_start",
      message: {
        id: "msg_test", type: "message", role: "assistant", model: body.model, content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
      },
    });
    if (hang) return;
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

export const fakeOpenAI = (command: string, hang = false) =>
  serve("/v1/responses", (body, response) => {
    const answered = body.input.some((item: any) => item.type === "function_call_output");
    const names: string[] = (body.tools ?? []).map((tool: any) => tool.name);
    const name = ["exec_command", "shell_command", "shell"].find((tool) => names.includes(tool));
    const args =
      name === "exec_command" ? { cmd: command } : name === "shell" ? { command: ["sh", "-c", command] } : { command };
    const item =
      answered || !name
        ? { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "All done." }] }
        : { type: "function_call", id: "fc_1", call_id: "call_1", name, arguments: JSON.stringify(args) };
    event(response, { type: "response.created", response: { id: "resp_1" } });
    if (hang) return;
    event(response, { type: "response.output_item.done", output_index: 0, item });
    event(response, {
      type: "response.completed",
      response: { id: "resp_1", usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } },
    });
    response.end();
  });
