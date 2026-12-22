import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { killTree } from "../process.ts";
import type { AgentRun, Outcome, Provider, RunOptions } from "../types.ts";
import { decide } from "../types.ts";
import { findExecutable } from "../which.ts";

type Message = { id?: number | string; method?: string; params?: any; result?: any; error?: { message: string } };

/** Says exactly what an approval covers, or returns undefined when Codex did not tell us. */
function describe(params: any, fileChanges: Map<string, string>): string | undefined {
  if (params.networkApprovalContext) {
    const { protocol, host } = params.networkApprovalContext;
    return `Connect to ${host} over ${protocol}`;
  }
  const detail: string | undefined = params.command ?? fileChanges.get(params.itemId);
  return detail && params.grantRoot ? `${detail}\nand write anywhere in ${params.grantRoot} from now on` : detail;
}

/** Drives the user's own Codex through `codex app-server`. Sign-in stays inside Codex. */
export const codex: Provider = {
  id: "codex",
  start(options: RunOptions): AgentRun {
    const abort = new AbortController();
    const fileChanges = new Map<string, string>();
    const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
    let nextId = 1;
    let threadId: string | undefined;
    let turnId: string | undefined;
    let stopping = false;
    let settled = false;
    let stderr = "";
    let settle!: (outcome: Outcome) => void;
    const done = new Promise<Outcome>((resolve) => (settle = resolve));

    const executable = options.executable ?? findExecutable("codex", (options.env ?? process.env).PATH);
    const [program, ...args] = executable.endsWith(".js") ? [process.execPath, executable] : [executable];
    const child = spawn(program!, [...args, "app-server"], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      // Its own process group on macOS and Linux, so killTree can reach everything it started.
      detached: process.platform !== "win32",
    });

    const send = (message: Message) => {
      if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + "\n");
    };
    const call = (method: string, params: unknown): Promise<any> => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    };

    const finish = (outcome: Outcome, message?: string) => {
      if (settled) return;
      settled = true;
      abort.abort();
      for (const { reject } of pending.values()) reject(new Error("Codex closed"));
      pending.clear();
      const result = stopping ? "stopped" : outcome;
      const report = () => {
        clearTimeout(kill);
        killTree(child);
        options.onEvent({ type: "finished", outcome: result, message: stopping ? undefined : message });
        settle(result);
      };
      // Closing its input asks Codex to exit. Force it if it does not.
      const kill = setTimeout(() => killTree(child), 2000);
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return report();
      child.once("exit", report);
      child.stdin.end();
    };

    const handleRequest = async (message: Message) => {
      const { id, method, params } = message;
      if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
        const detail = describe(params, fileChanges);
        const request = {
          provider: "codex",
          action: method === "item/fileChange/requestApproval" ? "file change" : params.kind === "writeStdin" ? "terminal input" : "command",
          detail: detail ?? "Refused: Codex did not say what this would do",
          cwd: params.cwd ?? options.cwd,
        };
        // Nobody can approve what they cannot see.
        const approve = detail ? options.approve : async () => "deny" as const;
        const decision = await decide({ ...options, approve }, request, abort.signal);
        send({ id, result: { decision: decision === "allow" ? "accept" : "decline" } });
        return;
      }
      // Anything we do not understand is refused, never waved through.
      send({ id, error: { code: -32601, message: `Unsupported request: ${method}` } as any });
    };

    const handleNotification = ({ method, params }: Message) => {
      if (method === "item/completed" && params.item.type === "agentMessage") {
        options.onEvent({ type: "text", text: params.item.text });
      } else if (method === "item/started" && params.item.type === "commandExecution") {
        options.onEvent({ type: "tool", name: "command", detail: params.item.command });
      } else if (method === "item/started" && params.item.type === "fileChange") {
        const detail = params.item.changes.map((change: any) => `${change.kind.type} ${change.path}\n${change.diff}`).join("\n");
        fileChanges.set(params.item.id, detail);
        options.onEvent({ type: "tool", name: "file change", detail });
      } else if (method === "turn/started") {
        turnId = params.turn.id;
      } else if (method === "turn/completed") {
        const { status, error } = params.turn;
        finish(status === "completed" ? "completed" : status === "interrupted" ? "stopped" : "failed", error?.message);
      }
    };

    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: Message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.method && message.id !== undefined) void handleRequest(message);
      else if (message.method) handleNotification(message);
      else if (typeof message.id === "number") {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) waiting?.reject(new Error(message.error.message));
        else waiting?.resolve(message.result);
      }
    });
    child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-2000)));
    child.stdin.on("error", () => {});
    child.on("error", (error) => finish("failed", error.message));
    child.on("exit", () => finish("failed", stderr.trim() || "Codex exited early"));

    void (async () => {
      await call("initialize", { clientInfo: { name: "teletraan_i", title: "Teletraan I", version: "0.0.1" } });
      send({ method: "initialized" });
      const { account, requiresOpenaiAuth } = await call("account/read", { refreshToken: false });
      if (requiresOpenaiAuth && !account) return finish("failed", "Codex is not signed in. Run `codex login`, then try again.");
      const { thread } = await call("thread/start", {
        cwd: options.cwd,
        model: options.model,
        approvalPolicy: "untrusted",
        approvalsReviewer: "user",
        // Asking for write access here makes Codex mark the repo as trusted in the user's own settings, and a
        // trusted repo's .codex folder can start programs without approval. The turn below asks for it instead.
        sandbox: "read-only",
      });
      threadId = thread.id;
      options.onEvent({ type: "started", sessionId: thread.id });
      if (stopping) return finish("stopped");
      const { turn } = await call("turn/start", {
        threadId,
        input: [{ type: "text", text: options.prompt }],
        sandboxPolicy: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
      });
      turnId = turn.id;
    })().catch((error: Error) => finish("failed", error.message));

    return {
      done,
      async stop() {
        stopping = true;
        const deadline = setTimeout(() => finish("stopped"), 3000);
        if (threadId && turnId) await call("turn/interrupt", { threadId, turnId }).catch(() => finish("stopped"));
        else finish("stopped");
        await done;
        clearTimeout(deadline);
      },
    };
  },
};
