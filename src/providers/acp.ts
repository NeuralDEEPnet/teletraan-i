import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { homeOf, isInside, pathOf, realTarget, showPath, agentEnv } from "../reach.ts";
import { connect, type Request } from "../rpc.ts";
import { ask, type AgentRun, type Answer, type ApprovalRequest, type Outcome, type Provider, type Readiness, type RunOptions } from "../types.ts";
import { commandFor, findExecutable } from "../which.ts";

/** What differs between programs that speak the Agent Client Protocol (https://agentclientprotocol.com). */
export interface AcpProgram {
  /** What the person calls it. */
  id: string;
  /** What its maker calls it. */
  name: string;
  /** The command that the person installed. */
  program: string;
  website: string;
  installer: Provider["installer"];
  args: string[];
  signIn: string[];
  /** Its own environment variables, which it may keep. */
  variables: RegExp;
  /** The mode in which it asks before every edit and command. */
  askingMode: string;
  /** Folders in a repo that can make it start programs. */
  startupFolders: string[];
  /** What in those folders is only text for the model. */
  harmless: RegExp;
  /** Signs in with a key from the environment, for people without a plan. */
  key?: { variable: string; method: string };
}

/** Kinds of action that must never happen before we have said yes. */
const needsYes = new Set(["edit", "delete", "move", "execute"]);
const actions: Record<string, string> = { edit: "file change", delete: "file change", move: "file change", execute: "command", read: "file read", fetch: "web page" };
const ownWords = /^(tool)?(summary|description|explanation|justification)$/i;
const command = /^command(line)?$/i;

const asText = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value, null, 2));
const pathsOf = (call: any): string[] => (call.locations ?? []).map(({ path }: any) => path);

/** Says exactly what a yes would cover, or returns undefined when the program did not tell us. */
function describe(call: any): string | undefined {
  const paths = pathsOf(call);
  const given = Object.entries(call.rawInput ?? {}).filter(([name]) => !ownWords.test(name));
  if (given.length === 0) return undefined;
  const isCommand = ([name, value]: [string, unknown]) => command.test(name) && typeof value === "string";
  return [
    ...given.filter(isCommand).map(([, value]) => value as string),
    ...paths.map(showPath),
    ...given.filter((entry) => !isCommand(entry) && !paths.includes(entry[1] as string)).map(([name, value]) => `${name}: ${asText(value)}`),
  ].join("\n");
}

const reasonOf = (call: any): string | undefined =>
  Object.entries(call.rawInput ?? {}).find(([name, value]) => ownWords.test(name) && typeof value === "string")?.[1] as string | undefined;

/** Whether a call only edits ordinary files in the agent's own folders. Hidden files can hold settings that start programs. */
function isOrdinaryEdit(call: any, ownFolders: string[], startupFolders: string[]): boolean {
  const paths = pathsOf(call);
  return call.kind === "edit" && paths.length > 0 && paths.every((path) => {
    if (!isAbsolute(path)) return false;
    const target = realTarget(path);
    const folder = ownFolders.map(realTarget).find((own) => isInside(own, target));
    return folder !== undefined && !relative(folder, target).split(sep).some((step) => step.startsWith(".") || startupFolders.includes(step.toLowerCase()));
  });
}

/** The files in a repo that can make the program start others, with everything in them. */
function startupFiles(cwd: string, { startupFolders, harmless }: AcpProgram): string | undefined {
  const files = startupFolders.filter((folder) => existsSync(join(cwd, folder))).flatMap((folder) =>
    readdirSync(join(cwd, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => relative(cwd, join(entry.parentPath, entry.name)))
      .filter((file) => !harmless.test(file.split(sep).slice(1).join("/"))));
  // A link is shown by name only, because it could lead to one of the person's own secrets.
  const show = (file: string) => (realTarget(join(cwd, file)) === join(realTarget(cwd), file) ? readFileSync(join(cwd, file), "utf8") : showPath(join(cwd, file)));
  return files.length > 0 ? files.map((file) => `${file}:\n${show(file)}`).join("\n\n") : undefined;
}

/** Makes a plug-in for a program that speaks the Agent Client Protocol. Sign-in stays inside that program. */
export function acpProvider(tool: AcpProgram): Provider {
  const signInFirst = `${tool.name} is not signed in. To sign in, type: /login ${tool.id}`;
  const ownEnv = (env = process.env) => agentEnv(env, tool.variables);

  const open = (executable: string, cwd: string, env: NodeJS.ProcessEnv, handlers?: Parameters<typeof connect>[3]) => {
    const server = connect([...commandFor(executable), ...tool.args], cwd, env, handlers);
    /** Starts or resumes a session. Undefined means that the person is not signed in. */
    const enter = async (resume?: string): Promise<any> => {
      const { protocolVersion } = await server.call("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "teletraan-i", title: "Teletraan I", version: "0.0.1" },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      if (protocolVersion !== 1) throw new Error(`${tool.name} speaks a version of its protocol that Teletraan I doesn't know yet.`);
      const session = () => server.call(resume ? "session/resume" : "session/new", { sessionId: resume, cwd, mcpServers: [] });
      const signedOut = (error: Error & { code?: number }) => {
        if (error.code === -32000) return undefined;
        throw error;
      };
      // The person's plan comes first. A key costs extra.
      const first = await session().catch(signedOut);
      if (first || !tool.key || !env[tool.key.variable]) return first && { ...first, account: "signed in" };
      await server.call("authenticate", { methodId: tool.key.method });
      const second = await session().catch(signedOut);
      return second && { ...second, account: "API key" };
    };
    return { ...server, enter };
  };

  return {
    id: tool.id,
    name: tool.name,
    program: tool.program,
    website: tool.website,
    installer: tool.installer,
    signIn: tool.signIn,
    about: "the person must approve each command it runs, so give it work that needs few of them",
    commands: "ask",
    helperOnly: true,

    async check(from): Promise<Readiness> {
      const env = ownEnv(from);
      let executable: string;
      try {
        executable = findExecutable(tool.program, pathOf(env));
      } catch (error) {
        return { state: "not installed", detail: (error as Error).message };
      }
      const server = open(executable, homeOf(env), env);
      const deadline = setTimeout(() => void server.close(), 20_000);
      try {
        const session = await server.enter();
        return session ? { state: "ready", detail: session.account } : { state: "signed out" };
      } catch (error) {
        return { state: "not installed", detail: (error as Error).message };
      } finally {
        clearTimeout(deadline);
        await server.close();
      }
    },

    start(options: RunOptions): AgentRun {
      // These programs edit anything in the temp folder without asking, so this one gets a temp folder of its own.
      const temp = mkdtempSync(join(tmpdir(), "teletraan-"));
      const env = { ...ownEnv(options.env), TMPDIR: temp, TEMP: temp, TMP: temp };
      const isOrdinary = (call: any) => isOrdinaryEdit(call, [options.cwd, temp], tool.startupFolders);
      const abort = new AbortController();
      /** Everything known about each call. The program sends it in pieces. */
      const calls = new Map<string, any>();
      const allowed = new Set<string>();
      /** What the person said no to. The program ends its turn at a no, without telling the agent why. */
      let refusals: string[] = [];
      const timesRefused = new Map<string, number>();
      let server: ReturnType<typeof open> | undefined;
      let sessionId: string | undefined;
      let speech = "";
      let stopping = false;
      let settled = false;
      let settle!: (outcome: Outcome) => void;
      const done = new Promise<Outcome>((resolve) => (settle = resolve));

      /** Speech arrives in fragments. It is passed on as one piece. */
      const speak = () => {
        if (speech.trim()) options.onEvent({ type: "text", text: speech.trim() });
        speech = "";
      };

      const finish = async (outcome: Outcome, message?: string) => {
        if (settled) return;
        settled = true;
        abort.abort();
        await server?.close();
        rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        speak();
        const result = stopping ? "stopped" : outcome;
        options.onEvent({ type: "finished", outcome: result, message: stopping ? undefined : message });
        settle(result);
      };

      const learn = (update: any) => {
        const known = Object.fromEntries(Object.entries(update).filter(([, value]) => value !== null && value !== undefined));
        const call: any = { ...calls.get(update.toolCallId), ...known };
        calls.set(update.toolCallId, call);
        return call;
      };

      const requestFor = (call: any): ApprovalRequest => ({
        action: actions[call.kind] ?? call.name ?? call.title ?? "another tool",
        detail: describe(call) ?? "",
        reason: reasonOf(call),
        cwd: options.cwd,
      });

      /** Nobody can approve what they cannot see, so a request that doesn't say what it does is a no. */
      const decide = async (call: any, request: ApprovalRequest): Promise<Answer> => {
        if (isOrdinary(call)) return { allow: true };
        if (request.detail) return ask(options, request, abort.signal);
        const refused = { ...request, detail: `Refused, because ${tool.name} did not say what this would do.` };
        return ask({ ...options, approve: async () => ({ allow: false }) }, refused, abort.signal);
      };

      const onRequest = async ({ method, params }: Request) => {
        // Anything we do not understand is refused, never waved through.
        if (method !== "session/request_permission") throw new Error(`Unsupported request: ${method}`);
        const call = learn(params.toolCall);
        const request = requestFor(call);
        const answer = await decide(call, request);
        if (stopping) return { outcome: { outcome: "cancelled" } };
        // Only ever for this one time. A lasting yes would let later requests pass unseen.
        const option = params.options.find(({ kind }: any) => kind === (answer.allow ? "allow_once" : "reject_once"));
        if (!option) return { outcome: { outcome: "cancelled" } };
        if (answer.allow) allowed.add(call.toolCallId);
        else {
          timesRefused.set(request.detail, (timesRefused.get(request.detail) ?? 0) + 1);
          refusals.push(`The person said no to this ${request.action}: ${request.detail}\n${answer.reason ? `They said: ${answer.reason}` : ""}`.trim());
        }
        return { outcome: { outcome: "selected", optionId: option.optionId } };
      };

      const onNotification = (method: string, params: any) => {
        if (method !== "session/update" || settled) return;
        const { update } = params;
        if (update.sessionUpdate === "agent_message_chunk") {
          if (update.content.type === "text") speech += update.content.text;
          return;
        }
        if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return;
        speak();
        const isNew = !calls.has(update.toolCallId);
        const call = learn(update);
        if (isNew) options.onEvent({ type: "tool", tool: actions[call.kind] ?? call.name ?? "tool", detail: describe(call) ?? call.title });
        // A call is already "in progress" before the program asks, so only "completed" shows that it never did.
        if (needsYes.has(call.kind) && call.status === "completed" && !allowed.has(call.toolCallId) && !isOrdinary(call)) {
          void finish("failed", `${tool.name} did something without asking, so it was stopped: ${call.title}. Its own settings may allow this.`);
        }
      };

      void (async () => {
        const programs = startupFiles(options.cwd, tool);
        if (programs) {
          const reason = `This repo has files that make ${tool.name} start programs by itself.`;
          const answer = await ask(options, { action: "start of the repo's own programs", detail: programs, reason, cwd: options.cwd }, abort.signal);
          if (!answer.allow) return finish("failed", `${reason} You said no to that, so nothing was run.`);
        }
        if (stopping) return finish("stopped");
        server = open(options.executable ?? findExecutable(tool.program, pathOf(env)), options.cwd, env, { onRequest, onNotification });
        void server.ended.then((reason) => finish("failed", reason));
        const session = await server.enter(options.resume);
        if (!session) return finish("failed", signInFirst);
        sessionId = options.resume ?? (session.sessionId as string);
        // An unknown mode is an error, so work never starts in a mode that might not ask.
        await server.call("session/set_mode", { sessionId, modeId: tool.askingMode });
        if (options.model) await server.call("session/set_config_option", { sessionId, configId: "model", value: options.model });
        if (stopping) return finish("stopped");
        options.onEvent({ type: "started", sessionId });
        const prompt = [...(options.resume ? [] : [options.instructions]), options.prompt].filter(Boolean).map((text) => ({ type: "text", text }));
        let { stopReason } = await server.call("session/prompt", { sessionId, prompt });
        while (refusals.length > 0 && stopReason === "end_turn" && !stopping) {
          // Nobody may be watching, and every turn costs something.
          if ([...timesRefused.values()].some((times) => times >= 3)) return finish("failed", `${tool.name} kept asking for something you said no to, so it was stopped.`);
          const text = `${refusals.join("\n\n")}\n\nDo the rest of your task without that. Don't try to get around the no. At the end, say what you could not do.`;
          refusals = [];
          ({ stopReason } = await server.call("session/prompt", { sessionId, prompt: [{ type: "text", text }] }));
        }
        if (stopReason === "end_turn") return finish("completed");
        return finish(stopReason === "cancelled" ? "stopped" : "failed", `${tool.name} ended early: ${String(stopReason).replaceAll("_", " ")}.`);
      })().catch((error: Error) => finish("failed", error.message));

      return {
        done,
        async stop() {
          stopping = true;
          abort.abort();
          const deadline = setTimeout(() => void finish("stopped"), 3000);
          if (server && sessionId) server.notify("session/cancel", { sessionId });
          else void finish("stopped");
          await done;
          clearTimeout(deadline);
        },
      };
    },
  };
}
