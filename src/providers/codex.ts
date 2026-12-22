import { realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { endTree, launch, outputOf } from "../process.ts";
import { homeOf, isInside, pathOf, secretNames, showPath, toolFolders, withoutSecrets } from "../reach.ts";
import { ask, type AgentRun, type ApprovalRequest, type Outcome, type Provider, type Readiness, type RunOptions } from "../types.ts";
import { commandFor, findExecutable } from "../which.ts";

type Message = { id?: number | string; method?: string; params?: any; result?: any; error?: { code?: number; message: string } };

const system = (env: NodeJS.ProcessEnv): string[] => process.platform === "win32" ? [env.SystemRoot, env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramData].filter((path) => path !== undefined) : [
  "/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/etc", "/opt", "/nix", "/snap", "/var/lib",
  "/System", "/Library", "/Applications", "/private/etc", "/private/var/db", "/private/var/select",
];

/** What commands may read. Leaves out folders inside another one on the list, which can break Codex's sandbox on Linux. */
function readable(options: RunOptions, env: NodeJS.ProcessEnv, executable: string): string[] {
  const home = homeOf(env);
  // Codex tells the model about the user's own skills, so it must be able to read them.
  const skills = [join(env.CODEX_HOME ?? join(home, ".codex"), "skills"), join(home, ".agents", "skills")];
  const paths = [...system(env), ...toolFolders(env), ...skills, ...options.readOnly, programFolder(executable)];
  return paths.filter((path) => !paths.some((other) => isInside(other, path)));
}

/** What Codex may do without asking. These win over the user's own Codex settings. */
const limits = (options: RunOptions, env: NodeJS.ProcessEnv, executable: string, userConfig: any) => ({
  permissions: {
    teletraan: {
      // This lists what can be read, instead of what can't. After a "deny" entry, Codex would keep even
      // approved commands away from the network and those paths.
      filesystem: {
        ":minimal": "read",
        ":workspace_roots": { ".": "write", ".git": "read" },
        ":tmpdir": "write",
        ":slash_tmp": "write",
        ...Object.fromEntries(readable(options, env, executable).map((path) => [path, "read"])),
      },
      network: { enabled: false },
    },
  },
  // The repo's own .codex folder can start programs, even in a repo the user trusts elsewhere.
  projects: { [options.cwd]: { trust_level: "untrusted" } },
  // MCP servers reach outside the copy.
  mcp_servers: Object.fromEntries(Object.keys(userConfig.mcp_servers ?? {}).map((name) => [name, { enabled: false }])),
  // Search OpenAI's own index. A live search could carry data out.
  web_search: "cached",
  // Keep keys out of the commands it runs.
  shell_environment_policy: { ignore_default_excludes: false, exclude: secretNames(env) },
});

/** Codex starts itself again inside its sandbox. From npm, that program is in a package next to the one on the PATH. */
function programFolder(executable: string): string {
  const program = realpathSync(executable);
  return program.endsWith(".js") ? resolve(program, "../../..") : dirname(program);
}

/** Says exactly what an approval covers, or returns undefined when Codex did not tell us. */
function describe(params: any, fileChanges: Map<string, string>): string | undefined {
  if (params.networkApprovalContext) {
    const { protocol, host } = params.networkApprovalContext;
    return `Connect to ${host} over ${protocol}`;
  }
  const detail: string | undefined = params.command ?? fileChanges.get(params.itemId);
  if (!detail) return undefined;
  const extras = [
    params.grantRoot && `and write anywhere in ${params.grantRoot} from now on`,
    params.additionalPermissions && `with extra permissions: ${JSON.stringify(params.additionalPermissions)}`,
  ];
  return [detail, ...extras.filter(Boolean)].join("\n");
}

// A hook could approve for the user. Apps and plugins reach outside the copy, and Codex starts fetching plugins right away.
const switchedOff = ["hooks", "apps", "plugins"].flatMap((feature) => ["--disable", feature]);

const ownEnv = (env = process.env) => withoutSecrets(env, /^(OPENAI|CODEX)_/);

/** Drives the user's own Codex through `codex app-server`. Sign-in stays inside Codex. */
export const codex: Provider = {
  id: "codex",
  website: "https://learn.chatgpt.com/docs",
  signIn: ["login"],

  async check(from): Promise<Readiness> {
    const env = ownEnv(from);
    try {
      const { ok, text } = await outputOf([...commandFor("codex", pathOf(env)), "login", "status"], env);
      return ok ? { state: "ready", detail: text.replace(/^Logged in using /i, "") } : { state: "signed out" };
    } catch (error) {
      return { state: "not installed", detail: (error as Error).message };
    }
  },

  start(options: RunOptions): AgentRun {
    const env = ownEnv(options.env);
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

    const executable = options.executable ?? findExecutable("codex", pathOf(env));
    const [program, ...args] = commandFor(executable);
    const child = launch(program, [...args, "app-server", ...switchedOff], options.cwd, env);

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

    const finish = async (outcome: Outcome, message?: string) => {
      if (settled) return;
      settled = true;
      abort.abort();
      for (const { reject } of pending.values()) reject(new Error("Codex closed"));
      pending.clear();
      child.stdin.end();
      await endTree(child);
      const result = stopping ? "stopped" : outcome;
      options.onEvent({ type: "finished", outcome: result, message: stopping ? undefined : message });
      settle(result);
    };

    const runHostTool = async ({ tool: name, arguments: given }: any): Promise<{ success: boolean; text: string }> => {
      const tool = options.tools?.find((tool) => tool.name === name);
      if (!tool) return { success: false, text: `There is no tool called ${name}` };
      const input = z.object(tool.input).safeParse(given);
      if (!input.success) return { success: false, text: z.prettifyError(input.error) };
      return tool.run(input.data).then((text) => ({ success: true, text }), (error: Error) => ({ success: false, text: error.message }));
    };

    const handleRequest = async ({ id, method, params }: Message) => {
      if (method === "item/tool/call") {
        const { success, text } = await runHostTool(params);
        return send({ id, result: { success, contentItems: [{ type: "inputText", text }] } });
      }
      if (method !== "item/commandExecution/requestApproval" && method !== "item/fileChange/requestApproval") {
        // Anything we do not understand is refused, never waved through.
        return send({ id, error: { code: -32601, message: `Unsupported request: ${method}` } });
      }
      const detail = describe(params, fileChanges);
      const request: ApprovalRequest = {
        action: method === "item/fileChange/requestApproval" ? "file change" : params.kind === "writeStdin" ? "terminal input" : "command",
        detail: detail ?? "Refused, because Codex did not say what this would do.",
        reason: params.reason ?? undefined,
        cwd: params.cwd ?? options.cwd,
      };
      // Nobody can approve what they cannot see.
      const approve = detail ? options.approve : async () => ({ allow: false as const });
      const answer = await ask({ ...options, approve }, request, abort.signal);
      send({ id, result: { decision: answer.allow ? "accept" : "decline" } });
      if (!answer.allow && answer.reason) {
        const input = [{ type: "text", text: `The person said no: ${answer.reason}` }];
        call("turn/steer", { threadId: params.threadId, expectedTurnId: params.turnId, input }).catch(() => {});
      }
    };

    const handleNotification = ({ method, params }: Message) => {
      // Subagents run in threads of their own. Their commands are shown, but only the main thread ends the run.
      const isMain = params?.threadId === threadId;
      const item = params?.item;
      if (method === "item/completed" && item.type === "agentMessage" && isMain) {
        options.onEvent({ type: "text", text: item.text });
      } else if (method === "item/started" && item.type === "commandExecution") {
        options.onEvent({ type: "tool", tool: "command", detail: item.command });
      } else if (method === "item/started" && item.type === "fileChange") {
        const detail = item.changes
          .map(({ kind, path, diff }: any) => `${kind.type} ${showPath(path)}\n${diff}${kind.move_path ? `\nmoves to ${showPath(kind.move_path)}` : ""}`)
          .join("\n");
        fileChanges.set(item.id, detail);
        options.onEvent({ type: "tool", tool: "file change", detail });
      } else if (method === "turn/started" && isMain) {
        turnId = params.turn.id;
      } else if (method === "turn/completed" && isMain) {
        const { status, error } = params.turn;
        void finish(status === "completed" ? "completed" : status === "interrupted" ? "stopped" : "failed", error?.message);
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
    child.on("error", (error) => void finish("failed", error.message));
    child.on("exit", () => void finish("failed", stderr.trim() || "Codex exited early"));

    void (async () => {
      await call("initialize", {
        clientInfo: { name: "teletraan_i", title: "Teletraan I", version: "0.0.1" },
        // Named permission profiles need this.
        capabilities: { experimentalApi: true },
      });
      send({ method: "initialized" });
      const { account, requiresOpenaiAuth } = await call("account/read", { refreshToken: false });
      if (requiresOpenaiAuth && !account) return finish("failed", "Codex is not signed in. To sign in, type: login codex");
      // Without a folder, this leaves out the repo's own settings, which we don't load either.
      const { config } = await call("config/read", { includeLayers: false });
      const started = await call(options.resume ? "thread/resume" : "thread/start", {
        threadId: options.resume,
        cwd: options.cwd,
        model: options.model,
        developerInstructions: [config.developer_instructions, options.instructions].filter(Boolean).join("\n\n"),
        permissions: "teletraan",
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        dynamicTools: options.tools?.map(({ name, description, input }) => ({ type: "function", name, description, inputSchema: z.toJSONSchema(z.object(input)) })),
        config: limits(options, env, executable, config),
      });
      // An older Codex ignores what it does not know, and would run with the user's own settings instead.
      if (started.activePermissionProfile?.id !== "teletraan" || started.approvalPolicy !== "on-request" || started.approvalsReviewer !== "user") {
        return finish("failed", "Codex did not accept Teletraan I's safety limits, so nothing was run. Update Codex, then try again.");
      }
      const sessionId: string = (threadId = started.thread.id);
      if (stopping) return finish("stopped");
      const { turn } = await call("turn/start", { threadId, input: [{ type: "text", text: options.prompt }] });
      turnId = turn.id;
      // Only now has Codex saved something that can be resumed.
      options.onEvent({ type: "started", sessionId });
    })().catch((error: Error) => finish("failed", error.message));

    return {
      done,
      async stop() {
        stopping = true;
        const deadline = setTimeout(() => void finish("stopped"), 3000);
        if (threadId && turnId) await call("turn/interrupt", { threadId, turnId }).catch(() => finish("stopped"));
        else void finish("stopped");
        await done;
        clearTimeout(deadline);
      },
    };
  },
};
