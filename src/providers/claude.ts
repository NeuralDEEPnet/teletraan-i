import { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentRun, Outcome, Provider, RunOptions } from "../types.ts";
import { decide } from "../types.ts";
import { findExecutable } from "../which.ts";

/** Shows a plain command as is, and everything else in full so that no option goes unseen. */
function describe(input: Record<string, unknown>): string {
  const { command, description: _description, ...rest } = input;
  if (typeof command !== "string") return JSON.stringify(input);
  return Object.keys(rest).length === 0 ? command : `${command}\n${JSON.stringify(rest)}`;
}

/** Drives the user's own, unmodified Claude Code. Sign-in stays inside Claude Code. */
export const claude: Provider = {
  id: "claude",
  start(options: RunOptions): AgentRun {
    const abort = new AbortController();
    let stopping = false;
    let release!: () => void;
    const finishedInput = new Promise<void>((resolve) => (release = resolve));

    // Streaming input keeps the session open, which interrupt() needs.
    async function* input() {
      yield {
        type: "user" as const,
        message: { role: "user" as const, content: options.prompt },
        parent_tool_use_id: null,
      };
      await finishedInput;
    }

    const session = query({
      prompt: input(),
      options: {
        cwd: options.cwd,
        model: options.model,
        abortController: abort,
        pathToClaudeCodeExecutable: options.executable ?? findExecutable("claude"),
        env: options.env ?? process.env,
        // Only the user's own settings: a repo must not be able to pre-approve commands.
        settingSources: ["user"],
        permissionMode: "default",
        // There is no way to answer its questions yet.
        disallowedTools: ["AskUserQuestion"],
        canUseTool: async (name, toolInput, { signal }) => {
          const request = {
            provider: "claude",
            action: name,
            detail: describe(toolInput),
            cwd: options.cwd,
          };
          const decision = await decide(options, request, AbortSignal.any([signal, abort.signal]));
          return decision === "allow"
            ? { behavior: "allow", updatedInput: toolInput }
            : { behavior: "deny", message: "Denied in Teletraan I." };
        },
      },
    });

    const done = (async (): Promise<Outcome> => {
      let outcome: Outcome = "failed";
      let message: string | undefined;
      let started = false;
      try {
        for await (const item of session) {
          if (item.type === "system" && item.subtype === "init" && !started) {
            started = true;
            options.onEvent({ type: "started", sessionId: item.session_id });
          } else if (item.type === "assistant") {
            for (const block of item.message.content) {
              if (block.type === "text") options.onEvent({ type: "text", text: block.text });
              if (block.type === "tool_use") {
                options.onEvent({ type: "tool", name: block.name, detail: JSON.stringify(block.input) });
              }
            }
          } else if (item.type === "result") {
            const ok = item.subtype === "success" && !item.is_error;
            outcome = ok ? "completed" : "failed";
            if (!ok) message = item.subtype === "success" ? item.result : item.errors.join("\n");
            break;
          }
        }
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      } finally {
        release();
        session.close();
      }
      if (stopping) {
        outcome = "stopped";
        message = undefined;
      }
      options.onEvent({ type: "finished", outcome, message });
      return outcome;
    })();

    return {
      done,
      async stop() {
        stopping = true;
        const deadline = setTimeout(() => abort.abort(), 3000);
        try {
          await session.interrupt();
        } catch {
          abort.abort();
        }
        await done;
        clearTimeout(deadline);
      },
    };
  },
};
