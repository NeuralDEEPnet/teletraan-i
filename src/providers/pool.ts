import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Pool, type PoolEmpty } from "../pool/pool.ts";
import type { Source } from "../pool/sources.ts";
import { openSwitchboard, type Switchboard } from "../pool/switchboard.ts";
import { pathOf, readInside } from "../reach.ts";
import { writeWhole } from "../store.ts";
import { ask, type AgentEvent, type AgentRun, type Outcome, type Provider, type Readiness, type RunOptions } from "../types.ts";
import { findExecutable } from "../which.ts";
import { asksFirst, codex, runCodex } from "./codex.ts";

// Drives any AI that the person connected to the free pool. The agent itself is Codex, which is free software and needs
// no account for this. So everything that keeps an agent of Codex in its copy also keeps these there, whichever AI answers.

const model = "free-pool";
/** Has a word in it that keeps it away from the commands that Codex runs. */
const tokenName = "TELETRAAN_POOL_TOKEN";

const instructions = (isOpen: boolean) => `You are a coding agent. You work in a copy of the person's project, which is your current folder, and you go on until the task is done.

You act through tools, and only what you do with them counts:
${isOpen ? "- list_files, read_file and search_files show what is in your folder.\n- exec_command runs a command there, such as the tests." : "- exec_command runs a command in your folder. Use it to look around, to read files, and to run tests."}
- write_file creates a file, or replaces all of it. edit_file changes a part of one.

How to work:
1. Look first. List the files, and read those that matter for the task.
2. Change only what the task needs, in the style that is there already.
3. Check your work: run the project's tests, or the program itself.
4. Then say in a few plain sentences what you did, and what you could not check. Never say that something works if you did not see it work.

Do one step at a time, and wait for its answer. If something fails, read the error and try another way. Don't ask the person for what you can find out yourself.

${isOpen ? "The person is asked before each command runs. So run only what the task needs, and use the other tools to look at files and to change them, because those ask nobody." : "Commands run in a sandbox. They can change files in your folder, but they can't change anything else, and most of the network is closed. You don't need a permission for work in your folder."}`;

/** Where it is. What Codex says about this itself is long, and it lists folders of the person that no service needs to know of. */
const whereabouts = (cwd: string) =>
  `Your folder is ${cwd}. The system is ${{ win32: "Windows, and commands run in PowerShell", darwin: "macOS" }[process.platform as string] ?? "Linux"}. Today is ${new Date().toISOString().slice(0, 10)}.`;

/** What Codex wants to know about a model. Everything that only OpenAI's own models can do is off. `isOpen` says that no sandbox holds its commands here. */
const modelFor = (room: number, isOpen: boolean) => ({
  slug: model, display_name: "Free pool", description: "Whichever AI can take the job", visibility: "list", supported_in_api: true, priority: 1,
  base_instructions: instructions(isOpen), model_messages: null, context_window: room, max_context_window: room, effective_context_window_percent: 95, comp_hash: null,
  shell_type: "unified_exec", apply_patch_tool_type: "freeform", truncation_policy: { mode: "tokens", limit: Math.min(10_000, Math.round(room / 6)) },
  input_modalities: ["text", "image"], supports_image_detail_original: false, web_search_tool_type: "text", supports_search_tool: false, supports_experimental_context: false,
  default_reasoning_level: null, supported_reasoning_levels: [], default_reasoning_summary: "none", supports_reasoning_effort_updates: false, support_verbosity: false, default_verbosity: null,
  additional_speed_tiers: [], service_tiers: [], availability_nux: null, upgrade: null, experimental_supported_tools: [], use_responses_lite: false,
  include_skills_usage_instructions: false, include_plugin_usage_instructions: false, include_apps_usage_instructions: false,
  node_repl_auto_review_required: false, node_repl_disabled: true,
});

/** Settings for Codex, as arguments. JSON is TOML too for what is in here. */
const settingsFor = (list: string, { url }: Switchboard): string[] => Object.entries({
  model, model_provider: "teletraan", model_catalog_json: list, web_search: "disabled",
  "analytics.enabled": false, "agents.enabled": false, "features.goals": false, "skills.include_instructions": false,
  include_permissions_instructions: false, include_environment_context: false,
  model_providers: { teletraan: { name: "Teletraan", base_url: url, wire_api: "responses", env_key: tokenName, request_max_retries: 0, stream_max_retries: 0, stream_idle_timeout_ms: 3_600_000 } },
}).flatMap(([name, value]) => ["-c", `${name}=${toml(value)}`]);
const toml = (value: unknown): string =>
  typeof value === "object" ? `{ ${Object.entries(value as object).map(([name, inner]) => `${name} = ${toml(inner)}`).join(", ")} }` : JSON.stringify(value);

export interface PoolProvider extends Provider {
  pool: Pool;
}

/** The free pool as a tool like any other. `folder` is where it keeps its settings. */
export function openPool(pool = new Pool(), folder = join(homedir(), ".teletraan")): PoolProvider {
  /** A home of its own for Codex, so that the person's account, settings and history there have no part in this. */
  const home = join(folder, "codex");
  const listFor = async (room: number, isOpen: boolean): Promise<string> => {
    const [file, text] = [join(home, `models-${room}.json`), JSON.stringify({ models: [modelFor(room, isOpen)] })];
    await mkdir(home, { recursive: true, mode: 0o700 });
    if ((await readFile(file, "utf8").catch(() => "")) !== text) await writeWhole(file, text);
    return file;
  };

  return {
    pool,
    id: "pool",
    name: "Free pool",
    program: "codex",
    website: codex.website,
    installer: codex.installer,
    signIn: [],
    setUp: "pool",
    about: "free AIs that the person connected. They cost nothing, but most are weaker and slower than the others. Give it small, clear tasks",
    canDownload: codex.canDownload,
    asksFirst: codex.asksFirst,
    looksWithCommands: codex.looksWithCommands,
    isLast: true,

    async check(from = process.env): Promise<Readiness> {
      try {
        findExecutable("codex", pathOf(from));
      } catch {
        return { state: "not installed" };
      }
      try {
        const names = await pool.names();
        if (names.length > 0) return { state: "ready", detail: `with ${new Intl.ListFormat("en").format(names)}` };
        const byName = await pool.onlyByName();
        return { state: "signed out", ...(byName.length > 0 && { byName }) };
      } catch (error) {
        return { state: "signed out", detail: (error as Error).message };
      }
    },

    start(options: RunOptions): AgentRun {
      const abort = new AbortController();
      let run: AgentRun | undefined;
      let reason: PoolEmpty | undefined;
      let isOver = false;
      const onEvent = (event: AgentEvent) => {
        if (event.type !== "finished") return options.onEvent(event);
        isOver = true;
        // Codex only knows that its question failed. We know why.
        const usedUp = reason?.until === undefined ? undefined : { until: new Date(reason.until).toISOString() };
        options.onEvent(reason && event.outcome === "failed" ? { ...event, message: reason.message, usedUp } : event);
      };
      const agree = async (source: Source, signal: AbortSignal) => {
        const request = {
          action: "AI that may learn from this project",
          detail: `Use AIs from ${source.name} that may learn from this project.`,
          reason: `Whoever runs them may use what this agent sends to train AI: your task, the files that it reads, and the notes that Teletraan I keeps for this project and for all of your projects. You are asked once for this project.`,
          cwd: options.origin ?? options.cwd,
        };
        const onEvent = (event: AgentEvent) => options.onEvent(event.type === "approval" && signal.aborted && !abort.signal.aborted ? { ...event, answer: { allow: false, reason: "It is no longer needed, because the job went on with another AI." } } : event);
        const answer = await ask({ approve: options.approve, onEvent }, request, signal);
        return !answer.allow && answer.isAbsent ? undefined : answer.allow;
      };

      const work = async (): Promise<Outcome> => {
        const wish = options.model;
        const room = await pool.room(wish, abort.signal);
        // It asks before each command where it has no sandbox.
        const isOpen = await asksFirst(options.env, options.executable);
        const answer = pool.open({ room, project: options.origin ?? options.cwd, wish, read: (path) => readInside(options.cwd, path), folder: options.cwd, agree, tell: (text) => options.onEvent({ type: "notice", text }), signal: abort.signal });
        const board = await openSwitchboard((question) => {
          reason = undefined;
          return answer(question);
        }, (why) => (reason = why));
        try {
          const list = await listFor(room, isOpen);
          if (abort.signal.aborted) throw new Error("Stopped");
          run = runCodex({ ...options, model, onEvent, instructions: [options.instructions, whereabouts(options.cwd)].filter(Boolean).join("\n\n") }, { settings: settingsFor(list, board), env: { CODEX_HOME: home, [tokenName]: board.token, ...pastProxy(options.env) } });
          const outcome = await run.done;
          // If Codex ended by itself, nobody needs its last answer any more, or a yes for that.
          abort.abort();
          return outcome;
        } finally {
          await board.close();
        }
      };
      const done = work().catch((error: Error): Outcome => {
        const outcome = abort.signal.aborted ? "stopped" : "failed";
        if (!isOver) options.onEvent({ type: "finished", outcome, message: outcome === "failed" ? error.message : undefined });
        return outcome;
      });

      return {
        done,
        async stop() {
          // First Codex, because an answer that breaks off would look like a failure to it.
          await run?.stop();
          abort.abort();
          await done;
        },
      };
    },
  };
}

/** Codex would ask even this computer through a proxy, if there is one. */
function pastProxy(env = process.env): NodeJS.ProcessEnv {
  const past = ["127.0.0.1", "localhost", env.NO_PROXY ?? env.no_proxy].filter(Boolean).join(",");
  return { NO_PROXY: past, no_proxy: past };
}

export const pool = openPool();
