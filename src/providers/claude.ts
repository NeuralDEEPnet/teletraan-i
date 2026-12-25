import type { ChildProcess } from "node:child_process";
import { lstatSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createSdkMcpServer, query, resolveSettings, tool, USAGE_LIMIT_ERROR_PREFIXES, type HookCallback, type PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { contain, hasContainers, type Walls } from "../container.ts";
import { plainlyForGo, trustNames } from "../gate.ts";
import { endTree, killTree, launch, outputOf } from "../process.ts";
import { commandEnv, homeOf, isInside, packagesAbove, pathOf, programsAround, realTarget, secretNames, storesIn, systemFolders, agentEnv, without } from "../reach.ts";
import { ask, type AgentRun, type HostTool, type Limit, type Outcome, type Provider, type Readiness, type RunOptions, type UsedUp } from "../types.ts";
import { commandFor, findExecutable } from "../which.ts";

const isWindows = process.platform === "win32";

// Only these, so that an update to Claude Code can't quietly add a tool that reaches outside.
const tools = [
  "Agent", "Task", "Bash", "PowerShell", "Read", "Glob", "Grep", "Edit", "Write", "NotebookEdit",
  "TodoWrite", "ToolSearch", "WebFetch", "WebSearch", "EnterPlanMode", "ExitPlanMode",
];
const actions: Record<string, string> = {
  Bash: "command", PowerShell: "command", Edit: "file change", Write: "file change", NotebookEdit: "file change", ExitPlanMode: "plan",
};

const otherDisks = ["/mnt", "/media", "/Volumes"];
/** What programs need to run at all, also if the person opens the whole disk. */
const forEveryone = ["/tmp", "/dev", "/proc", "/sys", "/run", "/private/tmp", "/private/var/folders"];

/** Shows every option in full, so that nothing in a request goes unseen. The agent's own description is shown apart. */
function describe({ command, file_path, description, dangerouslyDisableSandbox, ...rest }: Record<string, unknown>): string {
  const options = Object.entries(rest).map(([name, value]) => `${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
  return [...[command, file_path].filter((text) => typeof text === "string"), ...options].join("\n");
}

/** Options of a command that say nothing about its limits. Any other one, now or in a later version, could open the sandbox. */
const plainOptions = ["command", "description", "timeout", "run_in_background"];
const staysInSandbox = (input: Record<string, unknown>) => Object.entries(input).every(([option, value]) => plainOptions.includes(option) || value === false);

/**
 * Has each command run in a container of Windows 11, where Claude Code has no sandbox of its own. That also holds the ones
 * of subagents, and those that Claude Code finds harmless and wouldn't ask about.
 */
const putIntoContainer = (walls: Walls): HookCallback => async (call) => {
  const input = (call as PreToolUseHookInput).tool_input as Record<string, unknown>;
  const decide = (permissionDecision: "allow" | "ask" | "deny", more?: object) => ({ hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision, ...more } });
  if (!staysInSandbox(input)) return decide("ask");
  try {
    return decide("allow", { updatedInput: { ...input, command: await contain(String(input.command), walls) } });
  } catch (error) {
    return decide("deny", { permissionDecisionReason: `The sandbox for this command could not be made: ${(error as Error).message}` });
  }
};

/** The place that one of its reading tools looks at. Undefined for other tools, and where the pattern could lead somewhere else. */
function looksAt(name: string, { file_path, path, pattern }: Record<string, unknown>, cwd: string): string | undefined {
  const place = name === "Read" ? file_path : name === "Grep" || (name === "Glob" && !/^([\\/~]|\w:)|\.\./.test(String(pattern))) ? path : undefined;
  return typeof place === "string" ? realTarget(resolve(cwd, place)) : undefined;
}

/** Whether no company rules for Claude Code change our limits. Such rules can let some commands run without the sandbox. */
const isWithoutPolicy = () =>
  resolveSettings({ settingSources: [] }).then(
    ({ effective, machinePolicy }) => !effective.sandbox && !effective.permissions && !effective.policyHelper && machinePolicy?.didNotLoad === false,
    () => false,
  );

const hostPrefix = "mcp__teletraan__";
const hostServer = (tools: HostTool[]) =>
  createSdkMcpServer({
    name: "teletraan",
    alwaysLoad: true,
    tools: tools.map(({ name, description, input, run }) =>
      tool(name, description, input, async (given) => {
        const answer = await run(given);
        if (typeof answer === "string") return { content: [{ type: "text", text: answer }] };
        return { content: [{ type: "text", text: answer.text }, { type: "image", data: answer.picture.toString("base64"), mimeType: "image/jpeg" }] };
      })),
  });

const aboutSandbox: { [system in NodeJS.Platform]?: string } = {
  // The sandbox puts empty files in the way of ones that could run programs later.
  linux: "- Git can list files that you didn't make, such as .bashrc and .vscode. They belong to your sandbox and are not really there, so ignore them.",
  // Claude Code only tells the model about its own sandbox.
  win32: "- Each command starts in this folder, in a sandbox. To run one outside it, set dangerouslyDisableSandbox to true. The person is then asked, and sees your description.",
};

/** pnpm 12 insists on a lock in this folder. It has to be there before the sandbox starts, and to be no link to another place. */
function pnpmLocks(): string[] {
  const user = process.getuid?.();
  // On Windows, it is in the folder for temporary files.
  if (user === undefined) return [];
  const folder = `/tmp/pnpm-store-operation-locks-${user}`;
  try {
    mkdirSync(folder, { mode: 0o700 });
  } catch {
    // It is there already.
  }
  const found = lstatSync(folder, { throwIfNoEntry: false });
  return found?.isDirectory() && found.uid === user ? [folder] : [];
}

/** Has programs accept what comes through the gate. Node only looks for a proxy if it is told to. */
const trust = (file: string) => ({ NODE_USE_ENV_PROXY: "1", ...Object.fromEntries(trustNames.map((name) => [name, file])) });

const ownEnv = (env = process.env) => agentEnv(env, /^(ANTHROPIC|CLAUDE)_/);

/** Drives the user's own, unmodified Claude Code. Sign-in stays inside Claude Code. */
export const claude: Provider = {
  id: "claude",
  name: "Claude Code",
  website: "https://code.claude.com/docs/en/setup",
  installer: { posix: "curl -fsSL https://claude.ai/install.sh | bash", windows: "irm https://claude.ai/install.ps1 | iex" },
  signIn: ["auth", "login"],

  async check(from): Promise<Readiness> {
    const env = ownEnv(from);
    try {
      const { text } = await outputOf([...commandFor("claude", pathOf(env)), "auth", "status", "--json"], env);
      const { loggedIn, subscriptionType, authMethod } = JSON.parse(text);
      if (!loggedIn) return { state: "signed out" };
      return { state: "ready", detail: subscriptionType ? `${subscriptionType} plan` : authMethod?.replace("api_key", "API key") };
    } catch (error) {
      return { state: "not installed", detail: (error as Error).message };
    }
  },

  // It has no sandbox of its own on Windows.
  asksFirst: async () => isWindows && !(await hasContainers()),

  async limits(from): Promise<Limit[]> {
    const env = ownEnv(from);
    const abort = new AbortController();
    const deadline = setTimeout(() => abort.abort(), 15_000);
    let child: ChildProcess | undefined;
    let end!: () => void;
    const ended = new Promise<void>((resolve) => (end = resolve));
    // Nobody says anything in this session, so it never reaches a model.
    async function* silence(): AsyncGenerator<never> {
      await ended;
    }
    const session = query({
      prompt: silence(),
      options: {
        cwd: homeOf(env), env, abortController: abort, pathToClaudeCodeExecutable: findExecutable("claude", pathOf(env)),
        spawnClaudeCodeProcess: ({ command, args, cwd, env }) => (child = launch(command, args, cwd ?? homeOf(env), env)) as ReturnType<typeof launch>,
        tools: [], settingSources: [], strictMcpConfig: true, persistSession: false, settingsDelivery: "initialize", settings: { disableClaudeAiConnectors: true },
      },
    });
    try {
      const { rate_limits: limits } = await session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
      return ([[300, limits?.five_hour], [10_080, limits?.seven_day]] as const).flatMap(([minutes, limit]) =>
        typeof limit?.utilization === "number" ? { minutes, used: limit.utilization / 100, until: limit.resets_at ?? undefined } : []);
    } finally {
      clearTimeout(deadline);
      end();
      session.close();
      if (child) await endTree(child);
    }
  },

  start(options: RunOptions): AgentRun {
    const env = ownEnv(options.env);
    const { packages, packages: { gate } = {} } = options;
    // The copy may be inside the home folder, and so may the repo it came from.
    const origin = options.origin === undefined ? [] : without([...systemFolders(env), ...forEveryone], realTarget(options.origin));
    const { system, tools: ownTools } = programsAround(env, options);
    const closed = [homeOf(env), ...otherDisks, ...origin, ...(options.kept ?? []).filter((path) => systemFolders(env).some((folder) => isInside(folder, realTarget(path))))];
    const opened = [options.cwd, ...options.readOnly, ...packagesAbove(options.cwd), ...ownTools, ...(packages ? [packages.folder] : []), ...(gate ? [gate.certificates, gate.yarn] : [])];
    /** Whether commands can read this without asking. If so, its own tools for reading need not ask either. */
    const isOpen = (place: string) => {
      const isIn = (folders: string[]) => folders.map((folder) => realTarget(folder)).some((folder) => folder === place || isInside(folder, place));
      // A search also finds what is in the closed folders below.
      const holds = (folders: string[]) => folders.some((folder) => isInside(place, realTarget(folder)));
      return isIn(opened) || (isIn([...systemFolders(env), "/tmp"]) && !isIn(closed) && !holds(closed));
    };
    const forCommands = { ...env, ...(packages && storesIn(packages.folder, env)), ...(gate && trust(gate.certificates)) };
    // There are no packages where commands ask first, because they then run without a sandbox.
    const walls: Walls | undefined = isWindows && packages && gate ? {
      cwd: options.cwd,
      read: [...system, ...opened.filter((place) => place !== options.cwd && place !== packages.folder)],
      write: [options.cwd, packages.folder],
      // Cargo would ask whether the certificate of the gate still counts.
      env: { ...commandEnv(forCommands), ...plainlyForGo(forCommands), CARGO_HTTP_CHECK_REVOKE: "false", LOCALAPPDATA: packages.folder, TEMP: packages.folder, TMP: packages.folder },
      notes: packages.notes,
      gate: gate.port,
    } : undefined;
    const abort = new AbortController();
    let child: ChildProcess | undefined;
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
        resume: options.resume,
        abortController: abort,
        pathToClaudeCodeExecutable: options.executable ?? findExecutable("claude", pathOf(env)),
        // Without background work, the first result means that the agent and its subagents are finished.
        env: { ...forCommands, ...(walls && { CLAUDE_CODE_USE_POWERSHELL_TOOL: "1" }), CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },
        spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
          const started = launch(command, args, cwd ?? options.cwd, env);
          signal.addEventListener("abort", () => killTree(started), { once: true });
          // Nobody reads this, and it would stop when it can't write any more.
          started.stderr.resume();
          return (child = started);
        },
        systemPrompt: { type: "preset", preset: "claude_code", append: [options.instructions, packages && aboutSandbox[process.platform]].filter(Boolean).join("\n") },
        // Git Bash can't start in a container.
        tools: walls ? tools.filter((name) => name !== "Bash") : tools,
        hooks: walls && { PreToolUse: [{ matcher: "PowerShell", hooks: [putIntoContainer(walls)] }] },
        mcpServers: options.tools && { teletraan: hostServer(options.tools) },
        // No settings files and no other MCP servers. A repo's own could run programs, and the user's could open the sandbox.
        settingSources: [],
        strictMcpConfig: true,
        settingsDelivery: "initialize",
        settings: {
          disableClaudeAiConnectors: true,
          sandbox: {
            enabled: true,
            // Better no work than work without limits. On Windows, a command goes into a container, or it asks first.
            failIfUnavailable: !isWindows,
            autoAllowBashIfSandboxed: true,
            filesystem: {
              denyRead: closed,
              allowRead: opened,
              allowWrite: packages && [packages.folder, ...pnpmLocks()],
              denyWrite: options.readOnly,
            },
            network: gate && { httpProxyPort: gate.port, socksProxyPort: gate.port },
            credentials: { envVars: secretNames(env).map((name) => ({ name, mode: "deny" as const })) },
          },
        },
        // File edits inside the copy don't ask. Everything the sandbox can't contain comes to canUseTool.
        permissionMode: "acceptEdits",
        canUseTool: async (name, toolInput, { signal, blockedPath }) => {
          if (name.startsWith(hostPrefix)) return { behavior: "allow", updatedInput: toolInput };
          // Claude Code also asks when it can't follow a command, such as a loop. The sandbox holds that one just as well.
          if (name === "Bash" && !isWindows && staysInSandbox(toolInput) && (await isWithoutPolicy())) return { behavior: "allow", updatedInput: toolInput };
          const place = looksAt(name, toolInput, options.cwd);
          if (place && isOpen(place)) return { behavior: "allow", updatedInput: toolInput };
          const detail = describe(toolInput);
          const request = {
            action: actions[name] ?? name,
            // A link can make a path outside the copy look like one inside it.
            detail: blockedPath && !detail.includes(blockedPath) ? `${detail}\nleads to: ${blockedPath}` : detail,
            reason: typeof toolInput.description === "string" ? toolInput.description : undefined,
            cwd: options.cwd,
          };
          const answer = await ask(options, request, AbortSignal.any([signal, abort.signal]));
          return answer.allow
            ? { behavior: "allow", updatedInput: toolInput }
            : { behavior: "deny", message: answer.reason ?? "The person said no." };
        },
      },
    });

    const done = (async (): Promise<Outcome> => {
      let outcome: Outcome = "failed";
      let message: string | undefined;
      let usedUp: UsedUp | undefined;
      let started = false;
      /** The subagents that work now, by the id of the call that started each. */
      const helpers = new Map<string, string>();
      try {
        for await (const item of session) {
          if (item.type === "system" && item.subtype === "init" && !started) {
            started = true;
            options.onEvent({ type: "started", sessionId: item.session_id });
          } else if (item.type === "rate_limit_event") {
            const { status, resetsAt } = item.rate_limit_info;
            usedUp = status === "rejected" ? { until: resetsAt ? new Date(resetsAt * 1000).toISOString() : undefined } : undefined;
          } else if (item.type === "user" && Array.isArray(item.message.content)) {
            // The answer to the call that started a subagent means that it is done.
            for (const block of item.message.content) {
              const task = block.type === "tool_result" ? helpers.get(block.tool_use_id) : undefined;
              if (block.type !== "tool_result" || task === undefined) continue;
              helpers.delete(block.tool_use_id);
              options.onEvent({ type: "helper", id: block.tool_use_id, task, state: block.is_error ? "failed" : "finished" });
            }
          } else if (item.type === "assistant") {
            for (const block of item.message.content) {
              // What a subagent says goes to the agent that started it. An error comes again at the end.
              if (block.type === "text" && !item.parent_tool_use_id && !item.error) options.onEvent({ type: "text", text: block.text });
              if (block.type === "tool_use" && (block.name === "Agent" || block.name === "Task")) {
                const { description, prompt } = block.input as Record<string, unknown>;
                const task = String(description ?? prompt ?? "A part of the work");
                helpers.set(block.id, task);
                options.onEvent({ type: "helper", id: block.id, task, state: "working" });
              } else if (block.type === "tool_use" && !block.name.startsWith(hostPrefix)) {
                const helper = item.parent_tool_use_id ? helpers.get(item.parent_tool_use_id) : undefined;
                options.onEvent({ type: "tool", tool: actions[block.name] ?? block.name, detail: describe(block.input as Record<string, unknown>), ...(helper !== undefined && { helper }) });
              }
            }
          } else if (item.type === "result") {
            const ok = item.subtype === "success" && !item.is_error;
            outcome = ok ? "completed" : "failed";
            if (!ok) message = item.subtype === "success" ? item.result : item.errors.join("\n").replace(/ Set sandbox\.failIfUnavailable=false.*/, "");
            if (message?.startsWith("Not logged in")) message = "Claude Code is not signed in. To sign in, type: /login claude";
            break;
          }
        }
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      } finally {
        release();
        session.close();
        if (child) await endTree(child);
      }
      if (stopping) {
        outcome = "stopped";
        message = undefined;
      }
      // Some plans work on past their limit, so only a failure shows that nothing is left.
      const isUsedUp = outcome === "failed" && (usedUp || USAGE_LIMIT_ERROR_PREFIXES.some((start) => message?.startsWith(start)));
      options.onEvent({ type: "finished", outcome, message, usedUp: isUsedUp ? (usedUp ?? {}) : undefined });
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
