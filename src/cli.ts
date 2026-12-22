#!/usr/bin/env node
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { auditLog } from "./audit.ts";
import { claude } from "./providers/claude.ts";
import { codex } from "./providers/codex.ts";
import type { AgentEvent, Approver, Provider } from "./types.ts";
import { createWorkspace } from "./workspace.ts";

const providers: Record<string, Provider> = { claude, codex };
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { repo: { type: "string", default: "." }, model: { type: "string" } },
});
const [providerId = "", ...words] = positionals;
const provider = Object.hasOwn(providers, providerId) ? providers[providerId] : undefined;

if (!provider || words.length === 0) {
  console.error('Usage: teletraan <claude|codex> "what to do" [--repo path] [--model name]');
  process.exit(2);
}

// Agent output is untrusted. Remove escape codes, control characters and invisible or direction-changing
// characters, so it can't repaint an approval prompt or make a command look like another one.
const clean = (text: string) =>
  stripVTControlCharacters(text)
    .replaceAll("\r\n", "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "?");

const show = (event: AgentEvent) => {
  if (event.type === "started") console.log(`[${provider.id}] started`);
  if (event.type === "text") console.log(clean(event.text));
  if (event.type === "tool") console.log(`[${provider.id}] ${event.name}: ${clean(event.detail)}`);
  if (event.type === "approval") console.log(`[approval] ${event.decision}`);
  if (event.type === "finished") console.log(`[${provider.id}] ${event.outcome}${event.message ? `: ${clean(event.message)}` : ""}`);
};

const terminal = createInterface({ input: process.stdin, output: process.stdout });
let queue: Promise<unknown> = Promise.resolve();
const approve: Approver = (request, signal) => {
  const answer = queue.then(async () => {
    if (!process.stdin.isTTY) return "deny" as const;
    const reply = await terminal.question(
      `\n${request.provider} wants to use ${clean(request.action)} in ${clean(request.cwd)}\n  ${clean(request.detail)}\nAllow once? [y/N] `,
      { signal },
    );
    return reply.trim().toLowerCase() === "y" ? ("allow" as const) : ("deny" as const);
  });
  queue = answer.catch(() => {});
  return answer;
};

const workspace = await createWorkspace(values.repo, provider.id);
console.log(`Working in ${workspace.path} on ${workspace.branch}. Press Ctrl+C to stop.`);
const record = auditLog(join(homedir(), ".teletraan", "audit.jsonl"), { provider: provider.id, workspace: workspace.path });
const run = provider.start({
  prompt: words.join(" "),
  cwd: workspace.path,
  model: values.model,
  approve,
  onEvent: (event) => {
    record(event);
    show(event);
  },
});
const stop = () => void run.stop();
terminal.on("SIGINT", stop);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("SIGHUP", stop);
const outcome = await run.done;
terminal.close();
process.exit(outcome === "completed" ? 0 : 1);
