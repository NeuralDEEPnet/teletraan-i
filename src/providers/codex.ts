import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { sources } from "../gate.ts";
import { outputOf } from "../process.ts";
import { homeOf, isAlwaysOpen, isElsewhere, isInside, packagesAbove, pathOf, programsAround, realTarget, secretNames, showPath, storesIn, agentEnv } from "../reach.ts";
import { allGone } from "../risk.ts";
import { connect, type Handlers, type Request } from "../rpc.ts";
import { writeWhole } from "../store.ts";
import { ask, type AgentRun, type ApprovalRequest, type Limit, type Outcome, type Provider, type Readiness, type RunOptions, type UsedUp } from "../types.ts";
import { commandFor, findExecutable } from "../which.ts";

/** Where Codex keeps what is the person's own, such as their sign-in, settings and rules. */
const homeOfCodex = (env: NodeJS.ProcessEnv) => env.CODEX_HOME ?? join(homeOf(env), ".codex");

/** What commands may read. Leaves out folders inside another one on the list, which can break Codex's sandbox on Linux. */
function readable(options: RunOptions, env: NodeJS.ProcessEnv, programs: string[]): string[] {
  // Codex tells the model about the user's own skills, so it must be able to read them.
  const skills = [join(homeOfCodex(env), "skills"), join(homeOf(env), ".agents", "skills")];
  const { system, tools } = programsAround(env, options);
  const paths = [...system, ...tools, ...skills, ...options.readOnly, ...packagesAbove(options.cwd), ...programs, ...(options.packages?.gate ? [options.packages.gate.yarn] : [])];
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

/** What each Codex program said to the question below, because asking takes a second. */
const containers = new Map<string, Promise<boolean>>();

/**
 * Whether Codex can hold commands in the containers of a newer Windows here. Its older sandboxes for Windows let a
 * command read everything, so without containers each command asks first. This is its makers' own way to find out.
 */
function hasContainers(executable: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (process.platform !== "win32") return Promise.resolve(false);
  const attempt = ["-c", "windows.sandbox=mxc", "sandbox", "--include-managed-config", "--permission-profile", ":workspace", "--", "cmd.exe", "/d", "/c", "echo held"];
  const answer = containers.get(executable) ?? outputOf([...commandFor(executable), ...attempt], env, tmpdir()).then(({ ok, text }) => ok && text === "held");
  containers.set(executable, answer);
  return answer;
}

/**
 * An older Windows can't hold commands, so each one asks first. Codex may then read everything. It has older sandboxes
 * that the person can have switched on, and those can't limit reading: told to, they run nothing at all.
 */
const asksEach = (isContained: boolean) => process.platform === "win32" && !isContained;

/**
 * Codex runs a command that the person once told it to always allow without a question, and without a sandbox. They said
 * that where they see each step, so it must not count here. No setting puts such rules aside. But when Codex can't read one
 * file with rules, it goes by none of them, and says so. So there is one like that around the copies, where no agent can write.
 */
const noRules = join(".codex", "rules", "teletraan.rules");
const whyNoRules = `Teletraan I put this here on purpose. Codex can't read it as rules, and then it goes by none of the rules that people made for their own use of it, such as "always allow this command". With them, an agent's command could run without a question and without any limits.\n`;

async function putRulesAside(copy: string): Promise<void> {
  const file = join(dirname(copy), noRules);
  if ((await readFile(file, "utf8").catch(() => undefined)) === whyNoRules) return;
  await mkdir(dirname(file), { recursive: true });
  await writeWhole(file, whyNoRules);
}

/** Where Codex looks for rules of the person, and for those of everybody on this computer. */
const placesOfRules = (env: NodeJS.ProcessEnv): string[] =>
  [homeOfCodex(env), process.platform === "win32" ? join(env.ProgramData ?? "C:\\ProgramData", "OpenAI", "Codex") : "/etc/codex"].map((folder) => join(folder, "rules"));
const withRules = (env: NodeJS.ProcessEnv): string[] => placesOfRules(env).filter((folder) => existsSync(folder) && readdirSync(folder).some((name) => name.endsWith(".rules")));

const isBelow = (places: string[], folder: string | undefined) => folder !== undefined && places.some((place) => isInside(realTarget(place), realTarget(folder)));
/** Whether the person's own project is where commands write what they need for a moment. */
const isTemporary = (origin: string | undefined) => isBelow(["/tmp", tmpdir()], origin);
/** On a Mac, Codex opens these for every command, whatever we say, but not a place in there that has a "deny" of its own. */
const isOpenOnMac = (origin: string | undefined) => process.platform === "darwin" && isBelow(["/tmp", "/var/tmp"], origin);

/** What Codex may do without asking. These win over the user's own Codex settings. */
const limits = (options: RunOptions, env: NodeJS.ProcessEnv, programs: string[], userConfig: any, hasGate: boolean, isContained: boolean, hasSearch: boolean) => ({
  // Where Codex may read everything, these would show the model any picture without asking.
  features: { [gateFeature]: true, ...(asksEach(isContained) && { view_image: false, image_generation: false }) },
  ...(isContained && { windows: { sandbox: "mxc" } }),
  default_permissions: "teletraan",
  permissions: {
    teletraan: {
      // This lists what can be read, instead of what can't. After a "deny" entry, Codex keeps even approved
      // commands away from the network and those paths. So there is one only if nothing else closes the person's project.
      filesystem: {
        ...(asksEach(isContained) ? { ":root": "read" } : { ":minimal": "read", ...Object.fromEntries(readable(options, env, programs).map((path) => [path, "read"])) }),
        ":workspace_roots": { ".": "write", ".git": "read" },
        ...(!isTemporary(options.origin) && { ":tmpdir": "write", ":slash_tmp": "write" }),
        ...(options.packages && { [options.packages.folder]: "write" }),
        ...(isOpenOnMac(options.origin) && { [realTarget(options.origin!)]: "deny" }),
      },
      network: hasGate ? packages : { enabled: false },
    },
  },
  // Codex looks for rules from the top of a project down, in the folders that it trusts. The copy must not be one of them:
  // the repo's own .codex folder can start programs, even in a repo the user trusts elsewhere. What it knows nothing
  // about gets the trust of the top. So the top is one folder further up, and not trusted.
  project_root_markers: [join(basename(dirname(options.cwd)), noRules)],
  projects: {
    [dirname(dirname(options.cwd))]: { trust_level: "untrusted" },
    [dirname(options.cwd)]: { trust_level: "trusted" },
    [options.cwd]: { trust_level: "untrusted" },
  },
  // MCP servers reach outside the copy.
  mcp_servers: Object.fromEntries(Object.keys(userConfig.mcp_servers ?? {}).map((name) => [name, { enabled: false }])),
  // Search OpenAI's own index. A live search could carry data out.
  web_search: hasSearch ? "cached" : "disabled",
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

/** Splits a command line as a shell does. Undefined if there is anything in it that this doesn't know. */
function wordsIn(line: string): string[] | undefined {
  const part = /(\s+)|'([^']*)'|"((?:[^"\\]|\\[^])*)"|\\([^])|([^\s'"\\]+)/y;
  const words = [""];
  while (part.lastIndex < line.length) {
    const found = part.exec(line);
    if (!found) return undefined;
    const [, space, single, double, escaped, plain = ""] = found;
    if (space) words.push("");
    else words.push(words.pop() + (single ?? double?.replace(/\\(["\\$`])/g, "$1") ?? escaped ?? plain));
  }
  return words;
}

// Only in places that an administrator alone can change, so that no other program can pass for one of these.
const shells = [
  /^\/(usr\/)?bin\/(bash|zsh|sh)$/,
  /^C:\\Program Files\\(PowerShell\\[\w-]+|WindowsApps\\Microsoft\.PowerShell_[\w.-]+)\\pwsh\.exe$/i,
  /^C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i,
];

/** Codex names the shell that runs a command, such as /bin/zsh -lc 'npm test'. The person gets to see the command alone, if that is all there is to it. */
export function withoutShell(line: string): string {
  const words = wordsIn(line) ?? [];
  const [program = "", options, command = ""] = [words[0], words.slice(1, -1).join(" "), words.at(-1)];
  return shells.some((shell) => shell.test(program)) && ["-c", "-lc", "-Command", "-NoProfile -Command"].includes(options) ? command : line;
}

interface FileChange {
  detail: string;
  /** Whether all of it is in the agent's copy, and nothing that Git or Codex itself goes by. */
  isOwn: boolean;
}

function isOwn(copy: string, path: string): boolean {
  if (isElsewhere(path) && !isInside(copy, path)) return false;
  const [top, place] = [realTarget(copy), realTarget(resolve(copy, path))];
  return isInside(top, place) && !/(^|[\\/])\.(git|codex|agents)([\\/]|$)/i.test(relative(top, place));
}

/** Codex calls it "add" also when a file is there already. All of that file would be gone. */
function goesAway(path: string): string | undefined {
  if (isElsewhere(path)) return undefined;
  try {
    const old = statSync(path);
    return old.isFile() && old.size > 0 ? `${allGone} (${old.size.toLocaleString("en")} bytes).` : undefined;
  } catch {
    // Nothing is there, or nobody can see it.
    return undefined;
  }
}

/** Says exactly what an approval covers, or returns undefined when Codex did not tell us. */
function describe(params: any, fileChanges: Map<string, FileChange>): string | undefined {
  if (params.networkApprovalContext) {
    const { protocol, host } = params.networkApprovalContext;
    return `Connect to ${host} over ${protocol}`;
  }
  const detail: string | undefined = params.command ? withoutShell(params.command) : fileChanges.get(params.itemId)?.detail;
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
function open(executable: string, cwd: string, env: NodeJS.ProcessEnv, handlers?: Handlers, more: string[] = []) {
  const server = connect([...commandFor(executable), "app-server", ...switchedOff, ...more], cwd, env, handlers);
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

/** Its models write code that calls the tools, and there the picture comes as one very long line of text. */
export const howToSee = 'From code, the answer is a text with the picture as its last line. To see it, write: const lines = answer.split("\\n"); image(lines.pop()); text(lines.join("\\n"));';

/** What is different when Codex works with the models of others. It then has a home of its own, away from the person's account and settings. */
export interface OtherModels {
  /** Settings for the program, as arguments. */
  settings: string[];
  env: NodeJS.ProcessEnv;
}

/** Runs one task with Codex, with every limit that Teletraan I sets. */
export function runCodex(options: RunOptions, others?: OtherModels): AgentRun {
  const own = { ...ownEnv(options.env), ...others?.env };
  const env = { ...own, ...(options.packages && { ...storesIn(options.packages.folder, own), ...(isTemporary(options.origin) && { TMPDIR: options.packages.folder }) }) };
  const executable = options.executable ?? findExecutable("codex", pathOf(env));
  const abort = new AbortController();
  const fileChanges = new Map<string, FileChange>();
  let threadId: string | undefined;
  let turnId: string | undefined;
  /** When a used up plan has something left again, as an ISO time. */
  let fullAgain: string | undefined;
  /** Whether Codex said that it goes by none of the person's rules. */
  let areRulesAside = false;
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

  const runHostTool = async ({ tool: name, arguments: given }: any): Promise<{ success: boolean; text: string; picture?: Buffer }> => {
    const tool = options.tools?.find((tool) => tool.name === name);
    if (!tool) return { success: false, text: `There is no tool called ${name}` };
    const input = z.object(tool.input).safeParse(given);
    if (!input.success) return { success: false, text: z.prettifyError(input.error) };
    return tool.run(input.data).then((answer) => ({ success: true, ...(typeof answer === "string" ? { text: answer } : answer) }), (error: Error) => ({ success: false, text: error.message }));
  };

  const onRequest = async ({ method, params }: Request) => {
    if (method === "item/tool/call") {
      const { success, text, picture } = await runHostTool(params);
      const image = picture && [{ type: "inputImage", imageUrl: `data:image/jpeg;base64,${picture.toString("base64")}` }];
      return { success, contentItems: [{ type: "inputText", text }, ...(image ?? [])] };
    }
    if (method !== "item/commandExecution/requestApproval" && method !== "item/fileChange/requestApproval") {
      // Anything we do not understand is refused, never waved through.
      throw new Error(`Unsupported request: ${method}`);
    }
    // Where Codex has no sandbox, it asks before every change, also in the copy that is there to be changed.
    if (method === "item/fileChange/requestApproval" && fileChanges.get(params.itemId)?.isOwn && !params.grantRoot) return { decision: "accept" };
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

  /** What each subagent is called, by the id of its thread. */
  const helpers = new Map<string, string>();
  const helperIn = (thread: string) => (helpers.has(thread) ? { helper: helpers.get(thread)! } : {});

  const onNotification = (method: string, params: any) => {
    // Subagents run in threads of their own. Their commands are shown, but only the main thread ends the run.
    const isMain = params?.threadId === threadId;
    const item = params?.item;
    if (item?.type === "subAgentActivity") {
      const task = String(item.agentPath).split("/").filter(Boolean).at(-1) ?? "helper";
      helpers.set(item.agentThreadId, task);
      const state = item.kind === "completed" ? "finished" : item.kind === "interrupted" ? "stopped" : "working";
      options.onEvent({ type: "helper", id: item.agentThreadId, task, state });
    } else if (method === "item/completed" && item.type === "agentMessage" && isMain) {
      options.onEvent({ type: "text", text: item.text });
    } else if (method === "item/started" && item.type === "commandExecution") {
      options.onEvent({ type: "tool", tool: "command", detail: withoutShell(item.command), ...helperIn(params.threadId) });
    } else if (method === "item/started" && item.type === "fileChange") {
      const detail = item.changes
        .map(({ kind, path, diff }: any) => {
          // In its own copy, nothing is lost, and nobody is asked.
          const gone = kind.type === "add" && !isOwn(options.cwd, path) ? goesAway(resolve(options.cwd, path)) : undefined;
          return `${gone ? "replace" : kind.type} ${showPath(path)}\n${gone ? `${gone} This takes its place:\n` : ""}${diff}${kind.move_path ? `\nmoves to ${showPath(kind.move_path)}` : ""}`;
        })
        .join("\n");
      fileChanges.set(item.id, { detail, isOwn: item.changes.every(({ kind, path }: any) => [path, kind.move_path].every((place) => !place || isOwn(options.cwd, place))) });
      options.onEvent({ type: "tool", tool: "file change", detail, ...helperIn(params.threadId) });
    } else if (method === "turn/started" && isMain) {
      turnId = params.turn.id;
    } else if (method === "turn/completed" && isMain) {
      const { status, error } = params.turn;
      const usedUp = error?.codexErrorInfo === "usageLimitExceeded" ? { until: fullAgain } : undefined;
      void finish(status === "completed" ? "completed" : status === "interrupted" ? "stopped" : "failed", error?.message, usedUp);
    } else if (method === "configWarning" && /rules not applied/i.test(params.summary)) {
      // A repo can also have rules that can't be read. Those say nothing about the person's.
      areRulesAside ||= isBelow([dirname(join(dirname(options.cwd), noRules)), ...placesOfRules(env)], params.path ?? undefined);
    } else if (method === "account/rateLimits/updated") {
      // A plan can have two limits, such as for five hours and for a week. The later one counts.
      const { primary, secondary } = params.rateLimits;
      const ends = [primary, secondary].flatMap((limit) => (limit?.usedPercent >= 100 && limit.resetsAt ? limit.resetsAt : []));
      fullAgain = ends.length > 0 ? new Date(Math.max(...ends) * 1000).toISOString() : undefined;
    }
  };

  const server = open(executable, options.cwd, env, { onRequest, onNotification }, others?.settings);
  void server.ended.then((reason) => finish("failed", reason));

  void (async () => {
    if (options.kept?.some(isAlwaysOpen)) return finish("failed", "Codex can always read this folder, because the system keeps its programs or settings there. So it could also read what no agent should get. Use Claude Code here, or move your files somewhere else.");
    if (!(await server.signedIn())) return finish("failed", "Codex is not signed in. To sign in, type: /login codex");
    // Without a folder, this leaves out the repo's own settings, which we don't load either.
    const { config } = await server.call("config/read", { includeLayers: false });
    const hasGate = options.packages?.gate !== undefined && (await server.isOn(gateFeature).catch(() => undefined)) !== undefined;
    const isContained = await hasContainers(executable, env);
    // Codex asks by itself where it has no sandbox, but not if the person switched on one of the older ones.
    const approvalPolicy = asksEach(isContained) ? "untrusted" : "on-request";
    const set = {
      cwd: options.cwd,
      permissions: "teletraan",
      approvalPolicy,
      approvalsReviewer: "user",
      config: limits(options, env, programFolders(server.pid), config, hasGate, isContained, others === undefined),
    };
    await putRulesAside(options.cwd);
    const rules = withRules(env);
    // Codex only says what became of the rules when a session begins. So before one that goes on, there is one in which nothing happens.
    if (options.resume && rules.length > 0) await server.call("thread/start", { ...set, ephemeral: true });
    const started = await server.call(options.resume ? "thread/resume" : "thread/start", {
      ...set,
      threadId: options.resume,
      model: options.model,
      developerInstructions: [config.developer_instructions, options.instructions].filter(Boolean).join("\n\n"),
      dynamicTools: options.tools?.map(({ name, description, input, isVisual }) => ({
        type: "function", name, description: isVisual && !others ? `${description} ${howToSee}` : description, inputSchema: z.toJSONSchema(z.object(input)),
      })),
    });
    // An older Codex ignores what it does not know, and would run with the user's own settings instead.
    const accepted = started.activePermissionProfile?.id === "teletraan" && started.approvalPolicy === approvalPolicy && started.approvalsReviewer === "user";
    if (!accepted || (hasGate && !(await server.isOn(gateFeature, started.thread.id)))) {
      return finish("failed", tooOld);
    }
    if (rules.length > 0 && !areRulesAside) {
      return finish("failed", `Codex has rules of its own on this computer, such as commands that it may always run. This version of Codex goes by them here too, so a command could run without a question and without limits. So nothing was run. Update Teletraan I, or move the files in ${rules.join(" and ")} somewhere else, then try again.`);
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
}

/** Whether it asks before every command, because it has no sandbox here that is good enough. */
export async function asksFirst(from?: NodeJS.ProcessEnv, executable?: string): Promise<boolean> {
  const env = ownEnv(from);
  return process.platform === "win32" && !(await hasContainers(executable ?? findExecutable("codex", pathOf(env)), env));
}

/** Drives the user's own Codex through `codex app-server`. Sign-in stays inside Codex. */
export const codex: Provider = {
  id: "codex",
  name: "Codex",
  website: "https://learn.chatgpt.com/docs",
  // Without this setting, it asks whether to start Codex right away.
  installer: { posix: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh", windows: "$env:CODEX_NON_INTERACTIVE=1; irm https://chatgpt.com/codex/install.ps1 | iex" },
  signIn: ["login"],
  // In a container of Windows 11, its gate only works together with allow_local_binding, which opens every server on the computer.
  canDownload: process.platform !== "win32",
  looksWithCommands: true,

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

  asksFirst: (from) => asksFirst(from),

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

  start: (options) => runCodex(options),
};
