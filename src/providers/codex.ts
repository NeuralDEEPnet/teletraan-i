import { readFileSync, readlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { sources } from "../gate.ts";
import { homeOf, isInside, pathOf, secretNames, showPath, storesIn, toolFolders, agentEnv } from "../reach.ts";
import { connect, type Handlers, type Request } from "../rpc.ts";
import { ask, type AgentRun, type ApprovalRequest, type Limit, type Outcome, type Provider, type Readiness, type RunOptions, type UsedUp } from "../types.ts";
import { commandFor, findExecutable } from "../which.ts";

const system = (env: NodeJS.ProcessEnv): string[] => process.platform === "win32" ? [env.SystemRoot, env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramData].filter((path) => path !== undefined) : [
  "/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/etc", "/opt", "/nix", "/snap", "/var/lib",
  "/System", "/Library", "/Applications", "/private/etc", "/private/var/db", "/private/var/select",
];

/** What commands may read. Leaves out folders inside another one on the list, which can break Codex's sandbox on Linux. */
function readable(options: RunOptions, env: NodeJS.ProcessEnv, programs: string[]): string[] {
  const home = homeOf(env);
  // Codex tells the model about the user's own skills, so it must be able to read them.
  const skills = [join(env.CODEX_HOME ?? join(home, ".codex"), "skills"), join(home, ".agents", "skills")];
  const paths = [...system(env), ...toolFolders(env), ...skills, ...options.readOnly, ...programs, ...(options.packages ? [options.packages.yarn] : [])];
  return paths.filter((path) => !paths.some((other) => isInside(other, path)));
}

// It asks for @types/node as @types%2fnode, and Codex's rules for paths refuse every address with a slash like that.
// These are open as a whole anyway, so it is enough there that Codex only lets commands fetch.
const npm = ["registry.npmjs.org", "registry.yarnpkg.com"];

/** Codex has a gate of its own, with the same rules as ours: it only fetches, and doesn't say who asks. */
const packages = {
  enabled: true,
  mode: "limited",
  enable_socks5: false,
  allow_upstream_proxy: true,
  // On Linux, the sandbox has a localhost of its own. On a Mac, this would open the person's own servers.
  allow_local_binding: process.platform === "linux",
  domains: Object.fromEntries(Object.keys(sources).map((host) => [host, "allow"])),
  mitm: {
    hooks: Object.fromEntries(Object.entries(sources).filter(([host]) => !npm.includes(host)).map(([host, starts]) => [host.replaceAll(".", "_"), {
      host,
      methods: ["GET", "HEAD"],
      path_prefixes: starts.map((start) => (start.includes("*") ? `pattern:${start}**` : start)),
      action: ["unnamed"],
    }])),
    actions: { unnamed: { strip_request_headers: ["authorization", "cookie", "referer", "user-agent"] } },
  },
};

const tooOld = "Codex did not accept Teletraan I's safety limits, so nothing was run. Update Codex, then try again.";

/** Has Codex keep to the rules above. Without it, or in a version that doesn't know it, commands get the whole network. */
const gateFeature = "network_proxy";

/** What Codex may do without asking. These win over the user's own Codex settings. */
const limits = (options: RunOptions, env: NodeJS.ProcessEnv, programs: string[], userConfig: any, hasGate: boolean) => ({
  features: { [gateFeature]: true },
  default_permissions: "teletraan",
  permissions: {
    teletraan: {
      // This lists what can be read, instead of what can't. After a "deny" entry, Codex would keep even
      // approved commands away from the network and those paths.
      filesystem: {
        ":minimal": "read",
        ":workspace_roots": { ".": "write", ".git": "read" },
        ":tmpdir": "write",
        ":slash_tmp": "write",
        ...(options.packages && { [options.packages.folder]: "write" }),
        ...Object.fromEntries(readable(options, env, programs).map((path) => [path, "read"])),
      },
      network: hasGate ? packages : { enabled: false },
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

/**
 * The folders of the programs that are really running. Codex starts itself again inside its sandbox, and what is
 * on the PATH can be a script or a link that leads to it.
 */
function programFolders(pid: number | undefined): string[] {
  if (process.platform !== "linux") return [];
  try {
    const children = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(" ").filter(Boolean);
    return [dirname(dirname(readlinkSync(`/proc/${pid}/exe`))), ...children.flatMap((child) => programFolders(Number(child)))].filter((folder) => folder !== "/");
  } catch {
    return [];
  }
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

const ownEnv = (env = process.env) => agentEnv(env, /^(OPENAI|CODEX)_/);

/** Starts `codex app-server`. The account tells how the person is signed in, and is undefined if they aren't. */
function open(executable: string, cwd: string, env: NodeJS.ProcessEnv, handlers?: Handlers) {
  const server = connect([...commandFor(executable), "app-server", ...switchedOff], cwd, env, handlers);
  const signedIn = async (): Promise<string | undefined> => {
    await server.call("initialize", {
      clientInfo: { name: "teletraan_i", title: "Teletraan I", version: "0.0.1" },
      // Named permission profiles need this.
      capabilities: { experimentalApi: true },
    });
    server.notify("initialized");
    const { account, requiresOpenaiAuth } = await server.call("account/read", { refreshToken: false });
    if (!account) return requiresOpenaiAuth ? undefined : "another model service";
    return account.type === "chatgpt" ? `${account.planType} plan` : "API key";
  };
  /** Whether a feature is on, in general or in one thread. Undefined if this version doesn't have it. */
  const isOn = async (feature: string, threadId?: string): Promise<boolean | undefined> => {
    let cursor: string | null = null;
    do {
      const { data, nextCursor }: any = await server.call("experimentalFeature/list", { cursor, threadId });
      const found = data.find(({ name }: any) => name === feature);
      if (found) return found.enabled;
      cursor = nextCursor;
    } while (cursor);
  };
  return { ...server, signedIn, isOn };
}

/** Drives the user's own Codex through `codex app-server`. Sign-in stays inside Codex. */
export const codex: Provider = {
  id: "codex",
  name: "Codex",
  website: "https://learn.chatgpt.com/docs",
  // Without this setting, it asks whether to start Codex right away.
  installer: { posix: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh", windows: "$env:CODEX_NON_INTERACTIVE=1; irm https://chatgpt.com/codex/install.ps1 | iex" },
  signIn: ["login"],

  async check(from): Promise<Readiness> {
    const env = ownEnv(from);
    try {
      const server = open(findExecutable("codex", pathOf(env)), homeOf(env), env);
      const deadline = setTimeout(() => void server.close(), 20_000);
      const detail = await server.signedIn().finally(() => server.close());
      clearTimeout(deadline);
      return detail ? { state: "ready", detail } : { state: "signed out" };
    } catch (error) {
      return { state: "not installed", detail: (error as Error).message };
    }
  },

  async limits(from): Promise<Limit[]> {
    const env = ownEnv(from);
    const server = open(findExecutable("codex", pathOf(env)), homeOf(env), env);
    const deadline = setTimeout(() => void server.close(), 15_000);
    try {
      await server.signedIn();
      const { rateLimits: { primary, secondary } } = await server.call("account/rateLimits/read", { excludeResetCreditDetails: true });
      return [primary, secondary].flatMap((limit) =>
        limit ? { minutes: limit.windowDurationMins ?? 300, used: limit.usedPercent / 100, until: limit.resetsAt ? new Date(limit.resetsAt * 1000).toISOString() : undefined } : []);
    } finally {
      clearTimeout(deadline);
      await server.close();
    }
  },

  start(options: RunOptions): AgentRun {
    const own = ownEnv(options.env);
    const env = { ...own, ...(options.packages && storesIn(options.packages.folder, own)) };
    const executable = options.executable ?? findExecutable("codex", pathOf(env));
    const abort = new AbortController();
    const fileChanges = new Map<string, string>();
    let threadId: string | undefined;
    let turnId: string | undefined;
    /** When a used up plan has something left again, as an ISO time. */
    let fullAgain: string | undefined;
    let stopping = false;
    let settled = false;
    let settle!: (outcome: Outcome) => void;
    const done = new Promise<Outcome>((resolve) => (settle = resolve));

    const finish = async (outcome: Outcome, message?: string, usedUp?: UsedUp) => {
      if (settled) return;
      settled = true;
      abort.abort();
      await server.close();
      const result = stopping ? "stopped" : outcome;
      options.onEvent({ type: "finished", outcome: result, message: stopping ? undefined : message, usedUp });
      settle(result);
    };

    const runHostTool = async ({ tool: name, arguments: given }: any): Promise<{ success: boolean; text: string }> => {
      const tool = options.tools?.find((tool) => tool.name === name);
      if (!tool) return { success: false, text: `There is no tool called ${name}` };
      const input = z.object(tool.input).safeParse(given);
      if (!input.success) return { success: false, text: z.prettifyError(input.error) };
      return tool.run(input.data).then((text) => ({ success: true, text }), (error: Error) => ({ success: false, text: error.message }));
    };

    const onRequest = async ({ method, params }: Request) => {
      if (method === "item/tool/call") {
        const { success, text } = await runHostTool(params);
        return { success, contentItems: [{ type: "inputText", text }] };
      }
      if (method !== "item/commandExecution/requestApproval" && method !== "item/fileChange/requestApproval") {
        // Anything we do not understand is refused, never waved through.
        throw new Error(`Unsupported request: ${method}`);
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
      if (!answer.allow && answer.reason) {
        const input = [{ type: "text", text: `The person said no: ${answer.reason}` }];
        // Before the answer itself, because the turn can be over soon after that. The agent reads both together.
        await server.call("turn/steer", { threadId: params.threadId, expectedTurnId: params.turnId, input }).catch(() => {});
      }
      return { decision: answer.allow ? "accept" : "decline" };
    };

    const onNotification = (method: string, params: any) => {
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
        const usedUp = error?.codexErrorInfo === "usageLimitExceeded" ? { until: fullAgain } : undefined;
        void finish(status === "completed" ? "completed" : status === "interrupted" ? "stopped" : "failed", error?.message, usedUp);
      } else if (method === "account/rateLimits/updated") {
        // A plan can have two limits, such as for five hours and for a week. The later one counts.
        const { primary, secondary } = params.rateLimits;
        const ends = [primary, secondary].flatMap((limit) => (limit?.usedPercent >= 100 && limit.resetsAt ? limit.resetsAt : []));
        fullAgain = ends.length > 0 ? new Date(Math.max(...ends) * 1000).toISOString() : undefined;
      }
    };

    const server = open(executable, options.cwd, env, { onRequest, onNotification });
    void server.ended.then((reason) => finish("failed", reason));

    void (async () => {
      if (!(await server.signedIn())) return finish("failed", "Codex is not signed in. To sign in, type: /login codex");
      // Without a folder, this leaves out the repo's own settings, which we don't load either.
      const { config } = await server.call("config/read", { includeLayers: false });
      const hasGate = options.packages !== undefined && (await server.isOn(gateFeature).catch(() => undefined)) !== undefined;
      const started = await server.call(options.resume ? "thread/resume" : "thread/start", {
        threadId: options.resume,
        cwd: options.cwd,
        model: options.model,
        developerInstructions: [config.developer_instructions, options.instructions].filter(Boolean).join("\n\n"),
        permissions: "teletraan",
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        dynamicTools: options.tools?.map(({ name, description, input }) => ({ type: "function", name, description, inputSchema: z.toJSONSchema(z.object(input)) })),
        config: limits(options, env, programFolders(server.pid), config, hasGate),
      });
      // An older Codex ignores what it does not know, and would run with the user's own settings instead.
      const accepted = started.activePermissionProfile?.id === "teletraan" && started.approvalPolicy === "on-request" && started.approvalsReviewer === "user";
      if (!accepted || (hasGate && !(await server.isOn(gateFeature, started.thread.id)))) {
        return finish("failed", tooOld);
      }
      const sessionId: string = (threadId = started.thread.id);
      if (stopping) return finish("stopped");
      const { turn } = await server.call("turn/start", { threadId, input: [{ type: "text", text: options.prompt }] });
      turnId = turn.id;
      // Only now has Codex saved something that can be resumed.
      options.onEvent({ type: "started", sessionId });
    })().catch(({ message }: Error) => finish("failed", message.startsWith("Invalid request") ? tooOld : message));

    return {
      done,
      async stop() {
        stopping = true;
        const deadline = setTimeout(() => void finish("stopped"), 3000);
        if (threadId && turnId) await server.call("turn/interrupt", { threadId, turnId }).catch(() => finish("stopped"));
        else void finish("stopped");
        await done;
        clearTimeout(deadline);
      },
    };
  },
};
