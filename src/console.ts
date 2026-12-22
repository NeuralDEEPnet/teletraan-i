import { parseArgs, stripVTControlCharacters } from "node:util";
import type { Agent, ControlRoom, Entry, Pending } from "./core.ts";
import { readLog } from "./log.ts";
import { removeRecord, type EarlierRoom } from "./records.ts";
import { changesTo, changeSummary, keepChanges, removeWorkspace, standing } from "./workspace.ts";

export const help = `/approve <number> [--yes]  allow one request, once
/refuse <number> [why]     say no, and say why
/status                    every agent, and what needs you
/changes [name] [file]     what Teletraan or another agent changed, or its changes to one file
/keep [name]               commit those changes to a branch that you can merge
/show [name]               one agent, what it asks, and what it did last
/tell <name> <message>     send an agent another message
/stop <name|all>           stop now, and keep the files
/launch <task> [--tool claude|codex] [--repo path] [--model name]
                           start an agent on one task yourself
/resume                    carry on with what you did here last time
/clean [--yes]             delete old copies whose changes you kept. With --yes, all old copies
/log [words]               search everything that happened
/tools                     which tools are installed and signed in
/login [tool]              sign in, in each tool's own program
/quit                      stop every agent and leave`;

/**
 * Removes escape codes, control characters, and invisible or direction-changing characters, so that an agent
 * can't repaint the screen or make a command look like another one.
 */
export const clean = (text: string) =>
  stripVTControlCharacters(text)
    .replaceAll("\r\n", "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "?");

/** Marks every line that came from an agent, so that none can pass for one of ours. */
const quote = (text: string, mark = "  | ") =>
  clean(text).trimEnd().split("\n").map((line) => mark + line).join("\n");

const short = (text: string, length = 100) => {
  const [line = "", ...more] = clean(text).trim().split("\n");
  return line.length > length || more.length > 0 ? `${line.slice(0, length)} ...` : line;
};

/** A request in full. Nothing is shortened, because the person decides on what they see here. */
function describeRequest(name: string, { number, request, risks }: Pick<Pending, "number" | "request" | "risks">): string {
  return [
    `#${number} ${name} asks for ${request.action === "command" ? "a command outside its limits" : `a ${clean(request.action)}`}`,
    quote(request.detail),
    ...(request.reason ? [quote(`It says: ${request.reason}`, "  ")] : []),
    ...(risks.length > 0 ? [`  Careful: this ${risks.join(" and ")}.`] : []),
  ].join("\n");
}

/** A request that is open now, and how to answer it. */
export const needsYou = (pending: Pick<Pending, "number" | "request" | "risks">, name: string) =>
  `${describeRequest(name, pending)}\n  /approve ${pending.number}   or   /refuse ${pending.number} <why>`;

/** One tool, and what to do when it can't be used yet. */
export function describeTool({ provider: { id, website }, readiness: { state, detail } }: Awaited<ReturnType<ControlRoom["tools"]>>[number]): string {
  const about = {
    "ready": `ready${detail ? ` (${clean(detail)})` : ""}`,
    "signed out": `not signed in. To sign in, type: /login ${id}`,
    "not in this plan": `signed in, but this account can't use it from here. See ${website}`,
    "not installed": `not installed. Get it from ${website}`,
  };
  return `${id.padEnd(12)}${about[state]}`;
}

const outcomes = { completed: "is finished", stopped: "was stopped", failed: "is stuck" };
const count = (number: number, thing: string) => `${number} ${thing}${number === 1 ? "" : "s"}`;
const list = (names: string[]) => new Intl.ListFormat("en").format(names);

/** One event as text for a person. */
export function describe(entry: Entry): string {
  const { name } = entry;
  switch (entry.type) {
    case "launched": return entry.by ? `${entry.by} starts ${name} (${entry.provider}): ${short(entry.task)}` : `${name} (${entry.provider}) takes the task: ${short(entry.task)}`;
    case "working": return `${name} is working in ${entry.path}`;
    case "started": return `${name} started session ${clean(entry.sessionId)}`;
    case "told": return `${entry.by ?? "You"} to ${name}: ${short(entry.text)}`;
    case "text": return quote(entry.text, `${name} | `);
    case "tool": return `${name} | [${clean(entry.tool)}] ${short(entry.detail)}`;
    case "notice": return `${name}: ${short(entry.text, 400)}`;
    case "asked": return describeRequest(name, entry);
    case "approval": return `${name}'s request was ${entry.answer.allow ? "approved" : "refused"}: ${short(entry.request.detail)}`;
    case "finished": return `${name} ${outcomes[entry.outcome]}${entry.message ? `: ${clean(entry.message)}` : "."}${entry.files ? ` It changed ${count(entry.files, "file")}.` : ""}`;
  }
}

export interface ConsoleOptions {
  /** The repo that agents work on unless a command names another one. */
  repo: string;
  /** What agents run on unless a command names another one. If not given, the first tool that is ready. */
  tool?: string;
  logFile: string;
  /** What earlier runs left behind in this repo, newest first. */
  earlier: () => Promise<EarlierRoom[]>;
}

export interface Console {
  /** Does what a command says, and returns what to print. */
  run(words: string[]): Promise<string>;
  /** Passes a message from the person on to the coordinator. */
  say(text: string): Promise<string>;
  /** What to print when something happens, which can be nothing. */
  headline(entry: Entry): string;
  /** What to show at the start: which tools are ready, and work from last time that is not finished. */
  welcome(): Promise<string>;
}

/** Turns what a person types into actions on the core, and what happens there into text. Knows nothing about terminals. */
export function createConsole(room: ControlRoom, { repo, tool, logFile, earlier }: ConsoleOptions): Console {
  const busyTeam = () => room.agents.filter((agent) => agent.onTeam && (agent.state === "working" || agent.state === "waiting"));
  const pendingFor = (agent: Agent) => room.pending.filter((pending) => pending.agent === agent);
  const wordFor = (agent: Agent) => {
    if (pendingFor(agent).length > 0) return "needs you";
    if (agent.coordinates && agent.state === "completed" && busyTeam().length > 0) return "leading";
    return { waiting: "in line", working: "working", completed: "finished", stopped: "stopped", failed: "stuck" }[agent.state];
  };

  /** Without a name, this is the coordinator, or the only agent there is. */
  const find = (name: string | undefined): Agent => {
    const agent = name ? room.agents.find((agent) => agent.name.toLowerCase() === name.toLowerCase()) : room.coordinator ?? (room.agents.length === 1 ? room.agents[0] : undefined);
    if (agent) return agent;
    if (room.agents.length === 0) throw new Error("There are no agents yet. Say what you want done.");
    throw new Error(name ? `There is no agent called ${name}. Type /status to see them all.` : `Name an agent: ${list(room.agents.map(({ name }) => name))}.`);
  };
  /** What a new agent runs on. */
  const pickTool = async () => {
    const id = tool ?? (await room.tools()).find(({ readiness }) => readiness.state === "ready")?.provider.id;
    if (id) return id;
    throw new Error(`No tool is ready yet.\n${await commands.tools!([])}`);
  };
  const withCopy = (name: string | undefined) => {
    const agent = find(name);
    if (!agent.workspace) throw new Error(`${agent.name} has no copy of the repo yet.`);
    return { agent, workspace: agent.workspace };
  };
  const recent = async (matches: (entry: Entry) => boolean, count: number) => {
    const found: Entry[] = [];
    for await (const entry of readLog(logFile)) {
      if (matches(entry)) found.push(entry);
      if (found.length > count) found.shift();
    }
    return found.map((entry) => `${new Date(entry.at).toLocaleString()}  ${describe(entry)}`).join("\n");
  };

  const answer = (command: "approve" | "refuse", [given, ...rest]: string[]): string => {
    const number = Number(given?.replace(/^#/, ""));
    const pending = room.pending.find((pending) => pending.number === number);
    if (!pending) {
      // A name is not enough to approve something: what it asks for may have changed since the person looked.
      const agent = room.agents.find((agent) => agent.name.toLowerCase() === given?.toLowerCase());
      const asked = agent ? pendingFor(agent) : [];
      if (asked.length > 0) return asked.map((pending) => needsYou(pending, agent!.name)).join("\n");
      return `There is no open request ${given ? `called ${given}` : "with that number"}. Type /status to see them all.`;
    }
    const sure = command === "approve" && rest.includes("--yes");
    const reason = rest.join(" ") || undefined;
    const result = room.answer(number, command === "approve" ? { allow: true } : { allow: false, reason }, sure);
    if (result !== "not sure") return "";
    return `${quote(pending.request.detail)}\nThis can't simply be undone: it ${pending.risks.join(" and ")}.\nTo go ahead, type: /approve ${number} --yes`;
  };

  const commands: Record<string, (words: string[]) => string | Promise<string>> = {
    help: () => help,
    tools: async () => (await room.tools()).map(describeTool).join("\n"),
    login: () => "Signing in needs a terminal of its own. Open teletraan first, then type: /login",

    async launch(words) {
      const options = { tool: { type: "string" }, repo: { type: "string", default: repo }, model: { type: "string" } } as const;
      const { values, positionals } = parseArgs({ args: words, options, allowPositionals: true });
      if (positionals.length === 0) return 'Say what it should do: /launch "Fix the login page"';
      const agent = room.launch(positionals.join(" "), { provider: values.tool ?? (await pickTool()), repo: values.repo, model: values.model });
      return agent.state === "waiting" ? `${agent.name} starts when another agent is finished.` : "";
    },

    async status() {
      if (room.agents.length === 0) return "No agents yet. Say what you want done.";
      const rows = room.agents.toSorted((a, b) => Number(b.coordinates) - Number(a.coordinates)).map((agent) => `${agent.name.padEnd(12)}${wordFor(agent).padEnd(11)}${agent.provider.padEnd(8)}${short(agent.task, 60)}`);
      const clashes = (await room.clashes()).map(({ file, names }) => `${names.join(" and ")} both changed ${clean(file)}. Keep one, or have the other redo it.`);
      return [...rows, ...clashes, ...room.pending.map((pending) => needsYou(pending, pending.agent.name))].join("\n");
    },

    async show([name]) {
      const agent = find(name);
      const about = [
        `${agent.name} ${wordFor(agent)}: ${clean(agent.task)}`,
        ...(agent.message ? [clean(agent.message)] : []),
        ...(agent.workspace ? [`${agent.provider} in ${agent.workspace.path}, on branch ${agent.workspace.branch}`] : []),
      ];
      return [...about, await recent((entry) => entry.agent === agent.id, 12), ...pendingFor(agent).map((pending) => needsYou(pending, agent.name))].join("\n");
    },

    approve: (words) => answer("approve", words),
    refuse: (words) => answer("refuse", words),

    tell([name, ...message]) {
      const agent = find(name);
      if (message.length === 0) return "Add a message after the name.";
      const busy = agent.state === "working";
      room.tell(agent, message.join(" "));
      return busy ? `${agent.name} gets this when it finishes what it is doing.` : "";
    },

    async stop([name]) {
      if (name === "all") await room.stopAll();
      else await room.stop(find(name));
      return "";
    },

    async changes([name, file]) {
      const { agent, workspace } = withCopy(name);
      if (file) return clean(await changesTo(workspace, file)).trimEnd() || `${agent.name} did not change ${file}.`;
      return clean(await changeSummary(workspace)).trimEnd() || `${agent.name} has not changed anything.`;
    },

    async keep([name]) {
      const { agent, workspace } = withCopy(name);
      if (agent.state === "working") return `${agent.name} is still working. Wait for it, or stop it first.`;
      const kept = await keepChanges(workspace, agent.task);
      return kept ? `Kept on branch ${workspace.branch}. To bring it into your own: git merge ${workspace.branch}` : `${agent.name} has nothing new to keep.`;
    },

    async resume() {
      if (room.agents.length > 0) return "You already started something new. To carry on with earlier work, open teletraan again and type /resume first.";
      const [last] = await earlier();
      if (!last) return "There is nothing here to carry on with.";
      room.restore(last.agents);
      return `${await commands.status!([])}\nTo carry on, ${room.coordinator ? "say what should happen next" : "write to one of them with /tell"}.`;
    },

    async clean([word]) {
      const left: string[] = [];
      let removed = 0;
      for (const { agents } of await earlier()) {
        const lead = agents.find(({ agent }) => agent.coordinates)?.agent;
        // What its agents did is in the coordinator's copy, once all of them finished.
        const isTaken = lead?.state === "completed" && (await standing(lead.workspace!)) !== "only here";
        for (const saved of agents) {
          const { name, task, state, onTeam } = saved.agent;
          const workspace = saved.agent.workspace!;
          const where = await standing(workspace);
          if (where === "only here" && word !== "--yes" && !(onTeam && isTaken && state === "completed")) {
            left.push(`  ${name}: ${short(task, 60)}\n    ${workspace.path}`);
            continue;
          }
          await removeWorkspace(workspace, where === "on its branch");
          removeRecord(saved);
          removed++;
        }
      }
      const about = `Deleted ${removed === 1 ? "1 old copy" : `${removed} old copies`}.`;
      return left.length === 0 ? about : `${about} These hold changes that you never kept. To delete them too, type: /clean --yes\n${left.join("\n")}`;
    },

    async log(words) {
      const wanted = words.map((word) => word.toLowerCase());
      const found = await recent((entry) => {
        const text = `${entry.agent} ${entry.provider} ${entry.type} ${JSON.stringify(entry)} ${describe(entry)}`.toLowerCase();
        return wanted.every((word) => text.includes(word));
      }, 40);
      return found || "Nothing in the log matches that.";
    },
  };

  const orReason = async (work: () => string | Promise<string>) => {
    try {
      return await work();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };

  return {
    async run([command = "", ...words]) {
      if (!Object.hasOwn(commands, command)) return `There is no command called ${command}. Type /help to see them all.`;
      return orReason(() => commands[command]!(words));
    },

    say: (text) =>
      orReason(async () => {
        const isBusy = room.coordinator?.state === "working";
        const { name } = room.direct(text, { provider: room.coordinator?.provider ?? (await pickTool()), repo });
        return isBusy ? `${name} reads this when it finishes what it is doing.` : "";
      }),

    async welcome() {
      const [tools, [last]] = await Promise.all([commands.tools!([]), earlier()]);
      for (const { agent } of last?.agents.filter(({ agent }) => !agent.onTeam) ?? []) {
        if (agent.state === "completed" && (await standing(agent.workspace!).catch(() => "")) !== "only here") continue;
        return `${tools}\nLast time here: ${short(agent.task)}\nTo carry on with that, type /resume.`;
      }
      return tools;
    },

    headline(entry) {
      const agent = room.agents.find(({ id }) => id === entry.agent)!;
      // The person just typed what they told an agent.
      if (entry.type === "started" || (entry.type === "told" && !entry.by)) return "";
      if (entry.type === "asked") return `\n${needsYou(entry, entry.name)}`;
      // The details of what the coordinator's agents do are in the log, and under /show.
      if (agent.onTeam && ["working", "text", "tool"].includes(entry.type)) return "";
      if (agent.coordinates && ((entry.type === "told" && entry.by) || (entry.type === "working" && agent.sessionId))) return "";
      if (entry.type !== "finished" || agent.onTeam) return describe(entry);
      const waitsFor = agent.coordinates && entry.outcome === "completed" ? busyTeam().map(({ name }) => name) : [];
      if (waitsFor.length > 0) return `${agent.name} waits for ${list(waitsFor)}.`;
      const name = agent.coordinates ? "" : ` ${agent.name.toLowerCase()}`;
      const them = entry.files === 1 ? "it" : "them";
      return `${describe(entry)}${entry.files ? ` To see ${them}: /changes${name}   To keep ${them}: /keep${name}` : ""}`;
    },
  };
}

/** Splits a command into words. Quotes keep words together, except in a message, which is passed on as typed. */
function splitWords(line: string): string[] {
  const message = line.match(/^(tell|refuse)\s+(\S+)\s+(.*)/);
  if (message) return message.slice(1);
  return [...line.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, word]) => quoted ?? word!);
}

const words = help.split("\n").map((line) => line.match(/^\/(\w+)/)?.[1]);

/** Reads a typed line. A command starts with a slash. Anything else is a message for the coordinator. */
export function readLine(line: string): { command: string[] } | { message: string } {
  const text = line.trim();
  // The slash is easy to forget, and these can't be meant as a message.
  const isCommand = text.startsWith("/") || words.includes(text) || /^(approve|refuse)\s+#?\d+\b/.test(text);
  return isCommand ? { command: splitWords(text.replace(/^\//, "")) } : { message: text };
}
