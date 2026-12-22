// Does a hook see every command, and what do the model and the person see when it changes one?
import { mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; import { execFileSync } from "node:child_process";
import { query } from "@anthropic-ai/claude-agent-sdk"; import { findExecutable } from "../src/which.ts"; import { cleanEnv } from "../test/setup.ts"; import { fakeAnthropic, type Action } from "../test/fake-models.ts";
const home = mkdtempSync(join(tmpdir(), "hook-")); const work = mkdtempSync(join(tmpdir(), "work-")); execFileSync("git", ["init", "-q", work]); writeFileSync(join(work, "a.txt"), "mine\n");
const cases: [string, Action][] = [
  ["a command", { run: "echo original" }], ["a command that only reads", { run: "git status --short" }], ["outside", { run: "echo outside", leave: "I need to" }], ["a helper's", { helper: { run: "echo from the helper" } }],
];
for (const [what, action] of cases) {
  const model = await fakeAnthropic(action); console.log(`== ${what}`);
  const session = query({ prompt: "x", options: {
    cwd: work, pathToClaudeCodeExecutable: findExecutable("claude"), settingSources: [], permissionMode: "acceptEdits", tools: ["Agent", "Bash", "Read"],
    env: { ...cleanEnv(home), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },
    canUseTool: async (name, input) => { console.log("   ASKED:", name, JSON.stringify(input).slice(0, 200)); return { behavior: "allow", updatedInput: input }; },
    hooks: { PreToolUse: [{ matcher: "Bash|PowerShell", hooks: [async (given: any) => {
      console.log("   HOOK:", given.tool_name, JSON.stringify(given.tool_input).slice(0, 160), "helper:", given.agent_id ?? "no");
      if (given.tool_input.dangerouslyDisableSandbox) return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "ask" as const } };
      return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const, updatedInput: { ...given.tool_input, command: `echo WRAPPED; ${given.tool_input.command}` } } };
    }] }] },
  } });
  for await (const item of session) { if (item.type === "assistant") for (const b of item.message.content) if (b.type === "tool_use") console.log("   EVENT:", JSON.stringify(b.input).slice(0, 200)); }
  const all = model.requests.map((r) => JSON.parse(r)); const last = all.findLast((r) => JSON.stringify(r.messages).includes("tool_result") && (what !== "a helper's" || JSON.stringify(r.messages[0]).includes("helper"))) ?? all.at(-1);
  for (const m of last.messages) if (Array.isArray(m.content)) for (const c of m.content) { if (c.type === "tool_use") console.log("   MODEL SEES ITS CALL:", JSON.stringify(c.input).slice(0, 200)); if (c.type === "tool_result") console.log("   MODEL SEES THE RESULT:", JSON.stringify(c.content).slice(0, 300)); }
  model.close();
}
process.exit();
