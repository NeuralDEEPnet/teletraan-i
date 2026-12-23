// Stand-in models where a script decides each step from the last prompt and how many tools were used since.
import { createServer } from "node:http";
type Say = { say: string }; type Step = { run: string; leave?: string } | { use: string; with: object } | { write: string; content: string; old?: string } | Say;
export type Script = (prompt: string, step: number, all: string) => Step | Step[];
const start = async (path: string, handle: (body: any, ev: (d: any) => void, end: () => void) => void) => {
  const seen: any[] = []; const s = createServer(async (q, r) => { let b = ""; for await (const c of q) b += c; if (q.method !== "POST" || new URL(q.url!, "http://x").pathname !== path) return void r.writeHead(404).end("{}"); const body = JSON.parse(b); seen.push(body); r.writeHead(200, { "content-type": "text/event-stream" }); handle(body, (d) => r.write(`event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`), () => r.end()); });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok)); return { url: `http://127.0.0.1:${(s.address() as any).port}`, seen, close: () => { s.closeAllConnections(); s.close(); } };
};
const id = () => Math.random().toString(36).slice(2);
export const anthropic = (script: Script) => start("/v1/messages", async (body, ev, end) => {
  const texts = ({ content }: any): string[] => (typeof content === "string" ? [content] : content.flatMap((p: any) => p.text ?? [])); const isPrompt = (m: any) => m.role === "user" && texts(m).some((t) => !t.startsWith("<"));
  const at = body.messages.findLastIndex(isPrompt); const since = body.messages.slice(at); const step = since.filter((m: any) => JSON.stringify(m.content).includes('"tool_result"')).length;
  const prompt = texts(since[0]).filter((t) => !t.startsWith("<")).join("\n"); const real = body.tools?.length > 3; const got = real ? script(prompt, step, JSON.stringify(body.messages)) : { say: "x" }; const list = Array.isArray(got) ? got : [got];
  await new Promise((r) => setTimeout(r, 300));
  ev({ type: "message_start", message: { id: "m" + id(), type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  let tool = false; list.forEach((x, i) => { if ("say" in x) { ev({ type: "content_block_start", index: i, content_block: { type: "text", text: "" } }); ev({ type: "content_block_delta", index: i, delta: { type: "text_delta", text: x.say } }); }
    else { tool = true; const [name, input] = "use" in x ? [`mcp__teletraan__${x.use}`, x.with] : "write" in x ? (x.old ? ["Edit", { file_path: x.write, old_string: x.old, new_string: x.content }] : ["Write", { file_path: x.write, content: x.content }]) : [body.tools.some((t: any) => t.name === "Bash") ? "Bash" : "PowerShell", { command: x.run, description: x.leave ?? "Run it", ...(x.leave ? { dangerouslyDisableSandbox: true } : {}) }];
      ev({ type: "content_block_start", index: i, content_block: { type: "tool_use", id: "toolu_" + id(), name, input: {} } }); ev({ type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }); } ev({ type: "content_block_stop", index: i }); });
  ev({ type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }); ev({ type: "message_stop" }); end();
});
export const openai = (script: Script) => start("/v1/responses", async (body, ev, end) => {
  const isPrompt = (i: any) => i.type === "message" && i.role === "user" && !JSON.stringify(i).includes("The person said no"); const since = body.input.slice(body.input.findLastIndex(isPrompt)); const step = since.filter((i: any) => /_call_output$/.test(i.type)).length;
  const got = script(since[0].content.map((p: any) => p.text).join("\n"), step, JSON.stringify(body.input)); const list = Array.isArray(got) ? got : [got]; await new Promise((r) => setTimeout(r, 300)); ev({ type: "response.created", response: { id: "r" } });
  list.forEach((x, i) => { const c = "c" + id(); const code = "call" in x ? "" : "code" in x ? (x as any).code : "say" in x ? "" : "use" in x ? `text(await tools.${x.use}(${JSON.stringify(x.with)}))` : "write" in x ? `text(await tools.apply_patch(${JSON.stringify(`*** Begin Patch\n*** Add File: ${x.write}\n${x.content.split("\n").map((l) => "+" + l).join("\n")}\n*** End Patch`)}))` : `text(await tools.exec_command(${JSON.stringify({ cmd: x.run, ...(x.leave ? { sandbox_permissions: "require_escalated", justification: x.leave } : {}) })}))`;
    ev({ type: "response.output_item.done", output_index: i, item: "call" in x ? { type: "function_call", id: c, call_id: c, name: (x as any).call, namespace: (x as any).of, arguments: JSON.stringify((x as any).with) } : "say" in x ? { type: "message", id: c, role: "assistant", content: [{ type: "output_text", text: x.say }] } : { type: "custom_tool_call", id: c, call_id: c, name: "exec", namespace: "functions", input: code } }); });
  ev({ type: "response.completed", response: { id: "r", usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } }); end();
});
