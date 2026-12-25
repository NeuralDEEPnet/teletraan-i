import { parseArgs, stripVTControlCharacters } from "node:util";
import type { Autopilot } from "./autopilot.ts";
import { aboutBuild, github, namesOf, outcomeOf, type BuildWatch } from "./builds.ts";
import { cannotLead, isCutOff, type Agent, type Asked, type ControlRoom, type Entry, type Manner, type Pending, type Tool } from "./core.ts";
import { lastEntries, resultsIn } from "./log.ts";
import type { Memory, Note, Notes, Scope } from "./memory.ts";
import { askWhatIsLeft } from "./plan.ts";
import { nextSteps, type Lead, type Situation, type Step } from "./next.ts";
import { scores, standingOf, type Race, type Result } from "./race.ts";
import type { Pool } from "./pool/pool.ts";
import { changePool } from "./pool/words.ts";
import { removeRecord, type EarlierRoom } from "./records.ts";
import { nameOf, push, pushCommand, PushProblem, targetOf, unsentOf, type Target } from "./remote.ts";
import { problemWith, projectAt } from "./folder.ts";
import { inOnePiece } from "./store.ts";
import type { Answer, Provider } from "./types.ts";
import { adviceFor, branchOf, changedFiles, changesTo, changeSummary, headOf, isRepo, keepChanges, lastMerge, mergeBranch, newsOf, removeWorkspace, standing, undoMerge, type Workspace } from "./workspace.ts";

export const help = `/next                      what you can do now. To do one of these, type its number
/approve <number>          allow one request, once. With --always, the same command every time
/refuse <number> [why]     say no, and say why
/forget                    be asked again about commands that you allowed every time
/memory                    what Teletraan keeps in mind for later jobs, and how to change that
/remember <text>           have every agent in this project know something from now on
/race [task]               two agents do the same task, others try to break it, and the better one wins.
                           Without a task: how the race goes
/auto [steps|off]          let Teletraan go on by itself, for 5 steps if you leave out the number
/status                    every agent, and what needs you
/changes [name] [file]     what Teletraan or another agent changed, or its changes to one file
/merge [name]              put those changes into your folder. With Git, that merges them into the branch you are on
/undo [name]               take back what you merged last. What you did since then stays
/keep [name]               with Git: commit the changes to a branch of their own, and don't merge them yet
/push [--yes]              with Git: push your branch, once you have seen what goes out
/builds                    how your builds on GitHub are doing
/fix                       have Teletraan find out why a build failed, and fix it
/show [name]               one agent, what it asks, and what it did last
/tell <name> <message>     send an agent another message
/stop <name|all>           stop now, and keep the files
/launch <task> [--tool claude|codex] [--folder path] [--model name]
                           start an agent on one task yourself
/resume                    carry on with what you did here last time
/clean [--yes]             delete old copies whose changes you kept. With --yes, all old copies
/log [words]               search everything that happened
/tools                     which tools are installed and signed in
/use <tool>                run Teletraan and new agents on this tool. Teletraan takes its work along
/pool                      AIs that cost nothing: on your own computer, and free allowances with your own account
/install [tool]            get a tool, with its maker's own installer
/login [tool]              sign in, in each tool's own program
/help                      this list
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
function describeRequest(name: string, { number, request, risks, isRepeat, asksFirst }: Asked): string {
  return [
    `#${number} ${name} asks for ${request.action === "command" ? `a command${asksFirst ? "" : " outside its limits"}` : `a ${clean(request.action)}`}`,
    quote(request.detail),
    ...(request.reason ? [quote(`It says: ${request.reason}`, "  ")] : []),
    ...(risks.length > 0 ? [`  Careful: this ${risks.join(" and ")}.`] : []),
    ...(isRepeat ? [`  You allowed this before. To have it run without asking until this job is done, even if the agent changes\n  the files behind it: /approve ${number} --always`] : []),
  ].join("\n");
}

/** A request that is open now, and how to answer it. */
export const needsYou = (pending: Asked, name: string) =>
  `${describeRequest(name, pending)}\n  /approve ${pending.number}   or   /refuse ${pending.number} <why>`;

/** Which tools ask before every command here, and what the person can do about that. Nothing if none does. */
export function aboutAsking(tools: (Pick<Provider, "name" | "commands"> & Pick<Tool, "asksFirst">)[]): string | undefined {
  const those = (asks: boolean, commands?: "ask") => list(tools.filter((tool) => tool.asksFirst === asks && tool.commands === commands).map(({ name }) => name));
  const others = those(false) ? ` Agents on ${those(false)} have one, and work on their own.` : "";
  return [
    those(true) && `Agents on ${those(true)} ask you before every command, because they have no sandbox here.${others} Windows 11 has one for ${those(true)}, from version 24H2 on and with all of its updates. To get it, type "teletraan update" in a terminal. In WSL, they have one too.`,
    those(true, "ask") && `Agents on ${those(true, "ask")} ask you before every command on any system, because they have no sandbox that Teletraan I can rely on.`,
  ].filter(Boolean).join("\n") || undefined;
}

/** One tool, and what to do when it can't be used yet. */
export function describeTool({ provider: { id, website, installer, setUp }, readiness: { state, detail, byName } }: Tool): string {
  const about = {
    "ready": `ready${detail ? ` (${clean(detail)})` : ""}`,
    "signed out": byName ? `only for a job that names one of these as its model: ${byName.join(", ")}. For the others, type: /${setUp}` : setUp ? `nothing connected yet. To see what there is, type: /${setUp}` : `not signed in. To sign in, type: /login ${id}`,
    "not in this plan": `signed in, but this account can't use it from here. See ${website}`,
    "not installed": `not installed. ${setUp ? "It runs AIs that cost nothing, with the program of Codex, which is free too. " : ""}${installer ? `To install it, type: /install ${id}` : `Get it from ${website}`}`,
  };
  return `${id.padEnd(12)}${about[state]}`;
}

/** Every build of the person's branch, or why there are none to see. */
export function describeBuilds({ latest, missing }: Pick<BuildWatch, "latest" | "missing">): string {
  if (missing === "not installed") return "Builds come from GitHub, through its own program. Get it from https://cli.github.com, and then type: /login github";
  if (missing === "signed out") return "Builds come from GitHub, through its own program. To sign in to it, type: /login github";
  if (!latest) return "GitHub runs nothing for the branch that you are on.";
  const width = Math.max(...latest.list.map(({ name }) => name.length));
  const rows = latest.list.map((build) => `  ${build.state.padEnd(9)}${clean(build.name).padEnd(width)}   ${clean(aboutBuild(build))}`.trimEnd());
  return [clean(outcomeOf(latest)), `  ${latest.commit.slice(0, 7)} ${short(latest.title)}`, ...rows].join("\n");
}

/** What the person can do next, with a number for each. */
export function describeSteps(steps: Step[]): string {
  if (steps.length === 0) return "";
  const titles = steps.map(({ title }) => clean(title));
  const width = Math.max(...titles.filter((_, index) => "command" in steps[index]!.does).map(({ length }) => length));
  const rows = steps.map(({ does }, index) => `  ${index + 1}  ${"command" in does ? `${titles[index]!.padEnd(width)}   /${clean(does.command.join(" "))}` : titles[index]}`);
  return ["What next? Type a number, or say what you want done.", ...rows].join("\n");
}

/** A race, with a line for everyone in it. */
export function describeRace({ task, lanes, phase, winner, why }: Race, nameOf: (tool: string) => string): string {
  const [names, tools] = [lanes.map(({ racer }) => racer.name), lanes.map(({ racer }) => nameOf(racer.provider))];
  const width = (texts: string[]) => Math.max(...texts.map(({ length }) => length));
  const rows = lanes.map((lane, index) => `  ${names[index]!.padEnd(width(names))}   ${tools[index]!.padEnd(width(tools))}   ${clean(standingOf(lane))}`);
  const end = {
    running: "",
    choosing: "Teletraan compares them now.",
    over: winner ? `${winner.name} won. ${clean(why!)}\nTo have another one instead, say so.` : `Nobody won. ${clean(why ?? "")}`.trim(),
  }[phase];
  return [`Race: ${short(task, 80)}`, ...rows, end].filter(Boolean).join("\n");
}

/** Which tool won how often. */
export const describeScores = (results: Result[], nameOf: (tool: string) => string): string =>
  scores(results).map(({ tool, won, ran }) => `${nameOf(tool)} won ${won} of ${count(ran, "race")}`).join(", ");

const howToChange = "To change one, type its letters after one of these: /memory forget, /memory everywhere for all of your projects, or /memory here for this one only.";

/** Everything that is kept in mind, with what it takes to change it. */
export function describeNotes({ here, everywhere }: Notes): string {
  if (here.length + everywhere.length === 0) return "Nothing yet. Teletraan keeps in mind what it learns while it works here. To have every agent know something, type: /remember <text>";
  const rows = (title: string, notes: Note[]) => (notes.length > 0 ? [title, ...notes.map(({ id, text, isOwn }) => `  ${clean(id)}  ${clean(text)}${isOwn ? "" : "  (learned)"}`)] : []);
  return [...rows("Every agent in this project knows:", here), ...rows("And in all of your projects:", everywhere), howToChange].join("\n");
}

/**
 * Breaks lines between words where the terminal would break them within one. What follows lies below the text, not below its
 * label. Only for sentences: a command or a file has to stay as it is, so that it can be copied.
 */
export function fold(text: string, width = Infinity): string {
  return text.split("\n").map((line) => {
    if (line.length <= width) return line;
    const [label, speaker] = /^(\S+ \|) *(?:[-*] |\d+\. )?|^\S+ {2,}|^ *(?:[-*] |\d+\. )?/.exec(line)!;
    const rest = `${speaker ?? ""}${" ".repeat(label.length - (speaker?.length ?? 0))}`;
    if (label.length > width / 2) return line;
    const rows = [label];
    for (const word of line.slice(label.length).split(" ")) {
      const row = rows.at(-1)!;
      const isStart = row === label || row === rest;
      if (!isStart && row.length + 1 + word.length > width) rows.push(`${rest}${word}`);
      else rows[rows.length - 1] = isStart ? `${row}${word}` : `${row} ${word}`;
    }
    return rows.join("\n");
  }).join("\n");
}

const outcomes = { completed: "is finished", stopped: "was stopped", failed: "is stuck" };
const count = (number: number, thing: string) => `${number} ${thing}${number === 1 ? "" : "s"}`;
const list = (names: string[]) => new Intl.ListFormat("en").format(names);

const decided = (answer: Answer) =>
  !answer.allow ? "refused" : answer.as === "every time" ? "approved, as every time" : answer.as === "our own" ? "approved without you, because Teletraan I wrote this command" : "approved";

/** One event as text for a person. */
export function describe(entry: Entry): string {
  const { name } = entry;
  switch (entry.type) {
    case "launched": return entry.by ? `${entry.by} starts ${name} (${entry.provider}): ${short(entry.task)}` : `${name} (${entry.provider}) takes the task: ${short(entry.task)}`;
    case "working": return `${name} is working in ${entry.path}`;
    case "started": return `${name} started session ${clean(entry.sessionId)}`;
    case "told": return `${entry.by ?? "You"} to ${name}: ${short(entry.text)}`;
    case "text": return quote(entry.text, `${name} | `);
    case "tool": return `${name} | ${entry.helper ? `(${short(entry.helper, 30)}) ` : ""}[${clean(entry.tool)}] ${short(entry.detail)}`;
    case "helper": return `${name} | helper ${{ working: "started", finished: "finished", failed: "failed", stopped: "stopped" }[entry.state]}: ${short(entry.task)}`;
    case "notice": return `${name}: ${short(entry.text, 400)}`;
    case "race": return `Race: ${short(entry.text, 600)}`;
    case "picture": return `${name} took a picture for you: ${short(entry.text)}\n  ${clean(entry.file)}`;
    case "note": return `${name} keeps this in mind: ${short(entry.note.text, 400)}\n  If that is wrong, type: /memory forget ${entry.note.id}`;
    case "asked": return describeRequest(name, entry);
    case "approval": return `${name}'s request was ${decided(entry.answer)}: ${short(entry.request.detail)}`;
    case "finished": return `${name} ${outcomes[entry.outcome]}${entry.message ? `: ${clean(entry.message)}` : "."}${entry.files ? ` It changed ${count(entry.files, "file")}.` : ""}`;
  }
}

/** Finds log entries that hold all of these words. */
export function matching(words: string[]): (entry: Entry) => boolean {
  const wanted = words.map((word) => word.toLowerCase());
  return (entry) => {
    const text = `${JSON.stringify(entry)} ${describe(entry)}`.toLowerCase();
    return wanted.every((word) => text.includes(word));
  };
}

export interface ConsoleOptions {
  /** The folder that agents work on unless a command names another one. */
  repo: string;
  /** What Teletraan and new agents run on, until the person chooses another. If not given, the first tool that is ready. */
  tool?: string;
  logFile: string;
  autopilot: Autopilot;
  builds: BuildWatch;
  memory: Memory;
  pool?: Pool;
  /** What earlier runs left behind in this folder, newest first. */
  earlier: () => Promise<EarlierRoom[]>;
  /** Lets a program use the person's terminal, if there is one. Returns whether it did what it should. */
  runInTerminal?: (about: string, command: string[]) => Promise<boolean>;
}

/** How the person said something, and who it is for. */
export interface How extends Manner {
  /** The name of the agent, if that is not the coordinator. */
  to?: string;
}

export interface Console {
  /** Does what a command says, and returns what to print. */
  run(words: string[]): Promise<string>;
  /** Passes a message from the person on to the coordinator, or to another agent. */
  say(text: string, how?: How): Promise<string>;
  /** What to print when something happens, which can be nothing. */
  headline(entry: Entry): string;
  /** What the person can do next, the most useful first. Looks up the tools itself if they are not given. */
  next(tools?: Situation["tools"]): Promise<Step[]>;
  /** Notes that the person looked at what an agent changed. */
  look(agent: Agent): void;
  /** What the last run here was about, if it left something to carry on with. */
  lastTime(): Promise<string | undefined>;
  /** Which tool won how many races here, in words. */
  scores(): Promise<string>;
  /** What the person chose to run agents on. */
  readonly tool: string | undefined;
}

/** Turns what a person types into actions on the core, and what happens there into text. Knows nothing about terminals. */
export function createConsole(room: ControlRoom, { repo, tool, logFile, autopilot, builds, memory, pool, earlier, runInTerminal }: ConsoleOptions): Console {
  let chosen = tool;
  /** Whether the person merged something here. From then on, a push can be what comes next. */
  let hasMerged = false;
  /** What a push would have sent, and where to, when the person looked at it. */
  let seenPush: string | undefined;
  /** Agents whose changes the person has seen as they are now. */
  const seen = new Set<Agent>();
  const pendingFor = (agent: Agent) => room.pending.filter((pending) => pending.agent === agent);

  /** Without a name, this is the coordinator, or the only agent there is. */
  const find = (name: string | undefined): Agent => {
    const agent = name ? room.agents.find((agent) => agent.name.toLowerCase() === name.toLowerCase()) : room.coordinator ?? (room.agents.length === 1 ? room.agents[0] : undefined);
    if (agent) return agent;
    if (room.agents.length === 0) throw new Error("There are no agents yet. Say what you want done.");
    throw new Error(name ? `There is no agent called ${name}. Type /status to see them all.` : `Name an agent: ${list(room.agents.map(({ name }) => name))}.`);
  };
  /** What a new agent runs on. */
  const pickTool = async () => {
    const id = chosen ?? (await room.tools()).find(({ provider, readiness }) => readiness.state === "ready" && !provider.helperOnly)?.provider.id;
    if (id) return id;
    throw new Error(`No tool is ready yet to run Teletraan.\n${await commands.tools!([])}`);
  };
  const withCopy = (name: string | undefined) => {
    const agent = find(name);
    if (!agent.workspace) throw new Error(`${agent.name} has no copy of the project yet.`);
    return { agent, workspace: agent.workspace };
  };
  const keep = (agent: Agent, workspace: Workspace) => {
    if (agent.state === "working") throw new Error(`${agent.name} is still working. Wait for it, or stop it first.`);
    return keepChanges(workspace, agent.task);
  };
  /** Whether work would be lost together with its copy. */
  const isOnlyHere = (where: Awaited<ReturnType<typeof standing>>) => where === "only here" || where === "taken back";
  const recent = async (matches: (entry: Entry) => boolean, count: number) =>
    (await lastEntries(logFile, matches, count)).map((entry) => `${new Date(entry.at).toLocaleString()}  ${describe(entry)}`).join("\n");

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
    const isYes = command === "approve";
    const everyTime = isYes && rest.includes("--always");
    if (everyTime && !pending.canRepeat) return pending.risks.length > 0 ? `You need to look at this every time, because it ${pending.risks.join(" and ")}.` : "Only a command can be allowed every time.";
    const reason = rest.join(" ") || undefined;
    const result = room.answer(number, isYes ? { allow: true, ...(everyTime && { as: "every time" }) } : { allow: false, reason }, isYes && rest.includes("--yes"));
    if (result !== "not sure") return "";
    return `${quote(pending.request.detail)}\nLook twice: this ${pending.risks.join(" and ")}.\nTo go ahead, type: /approve ${number} --yes`;
  };

  const lastTime = async (): Promise<string | undefined> => {
    const [last] = await earlier();
    const agents = last?.agents.map(({ agent }) => agent) ?? [];
    const isTeamCutOff = agents.some((agent) => agent.onTeam && isCutOff(agent));
    for (const agent of agents.filter(({ onTeam }) => !onTeam)) {
      if (agent.state !== "completed" || (agent.coordinates && isTeamCutOff)) return agent.task;
      if ((await standing(agent.workspace!, agent.repo).catch(() => "")) === "only here") return agent.task;
    }
    return undefined;
  };

  const next = async (tools?: Situation["tools"]): Promise<Step[]> => {
    const agents = room.agents.filter(({ onTeam }) => !onTeam).toSorted((a, b) => Number(b.coordinates) - Number(a.coordinates));
    const leads = agents.map(async (agent): Promise<Lead> => {
      const where = agent.workspace && (await standing(agent.workspace, agent.repo).catch(() => undefined));
      const isOpen = where === "only here" || where === "on its branch";
      hasMerged ||= where === "merged" || where === "elsewhere";
      return { ...agent, standing: room.standing(agent), changes: !isOpen ? "none" : seen.has(agent) ? "looked at" : "new" };
    });
    const task = agents.length === 0 ? await lastTime().catch(() => undefined) : undefined;
    // Not awaited, because GitHub can take a while. Without a sign-in, this only looks whether there is one now.
    if (builds.missing || Date.now() - builds.lookedAt > 60_000) void builds.look();
    tools ??= (await room.tools()).map(({ provider: { id, name, installer, helperOnly, setUp }, readiness: { state } }) => ({ id, name, state, helperOnly, setUp, canInstall: installer !== undefined }));
    const { broken, missing, hasWorkflows } = builds;
    return nextSteps({
      isPlain: !(await isRepo(repo).catch(() => true)), tools: missing === "signed out" && hasWorkflows ? [...tools, { ...github, state: missing, isExtra: true }] : tools, leads: await Promise.all(leads), lastTime: task && short(task, 60),
      branch: await branchOf(repo).catch(() => undefined), ...(await pushAhead().catch(() => undefined)), broken: broken.length > 0 ? short(namesOf(broken), 60) : undefined,
    });
  };

  /** Where the person's branch goes, if it holds merged work that is not there yet. */
  const pushAhead = async (): Promise<Pick<Situation, "pushesTo" | "hasSeenPush"> | undefined> => {
    const target = hasMerged || seenPush ? await targetOf(repo) : undefined;
    if (!target || (await unsentOf(repo, target)).count === 0) return undefined;
    return { pushesTo: nameOf(target), hasSeenPush: seenPush === (await markOf(target)) };
  };
  /** Changes with every commit, and with the place that a push goes to. */
  const markOf = async ({ remote, name }: Target) => `${await headOf(repo)} ${remote} ${name}`;

  const say = async (text: string, { to, ...manner }: How & { title?: string } = {}): Promise<string> => {
    const agent = to ? find(to) : room.coordinator;
    const isBusy = agent?.state === "working";
    if (agent) room.tell(agent, text, manner);
    else room.direct(text, { provider: await pickTool(), repo }, manner);
    return isBusy ? `${agent.name} reads this when it finishes what it is doing.` : "";
  };

  const nameOfTool = async () => {
    const tools = await room.tools();
    return (id: string) => tools.find(({ provider }) => provider.id === id)?.provider.name ?? id;
  };
  const countRaces = async (): Promise<string> => describeScores(await resultsIn(logFile, repo), await nameOfTool());

  const commands: Record<string, (words: string[]) => string | Promise<string>> = {
    help: () => help,
    next: async () => describeSteps(await next()) || "Nothing. Teletraan is working on it.",
    async tools() {
      const tools = await room.tools();
      const rows = tools.map(async (tool) => {
        const left = tool.readiness.state === "ready" ? await askWhatIsLeft(tool.provider) : undefined;
        return [describeTool(tool), ...(left ? [`${" ".repeat(8)}${clean(left.about)}`] : [])].join("\n");
      });
      return [...(await Promise.all(rows)), aboutAsking(tools.map(({ provider: { name, commands }, asksFirst }) => ({ name, commands, asksFirst })))].filter(Boolean).join("\n");
    },
    login: () => "Signing in needs a terminal of its own. Open teletraan first, then type: /login",
    install: () => "Installing a tool needs a terminal of its own. Open teletraan first, then type: /install",

    async pool(words) {
      if (!pool) return "There is no free pool here.";
      if (words[0] === "add") return "Your key is only asked for where nobody else can read it. In a terminal, open teletraan first, and then type this again. In the app, click on Free pool.";
      return changePool(pool, words, clean);
    },

    async use([id]) {
      const tools = await room.tools();
      const found = tools.find(({ provider }) => provider.id === id);
      if (!found) return `Name a tool: ${tools.map(({ provider }) => provider.id).join(" or ")}`;
      if (found.readiness.state !== "ready") return describeTool(found);
      if (found.provider.helperOnly) return cannotLead(found.provider);
      const { coordinator } = room;
      const { name } = found.provider;
      if (coordinator && coordinator.provider !== id) {
        const isStuck = coordinator.state === "failed";
        room.move(coordinator, id!);
        if (isStuck) room.tell(coordinator, "Go on.");
      }
      chosen = id;
      return `Teletraan and new agents run on ${name}.`;
    },

    auto([word]) {
      if (word === "off") {
        autopilot.stop();
        return "Autopilot is off.";
      }
      const steps = Number(word ?? 5);
      if (!Number.isInteger(steps) || steps < 1) return "Say how many steps, such as /auto 5, or type /auto off.";
      autopilot.start(steps);
      return `Autopilot is on for ${count(steps, "step")}. Each time Teletraan is finished, it goes on with its own best idea.\nIt never approves anything. A request that waits for 5 minutes is refused, and the work goes on.`;
    },

    async launch(words) {
      const options = { tool: { type: "string" }, folder: { type: "string" }, repo: { type: "string" }, model: { type: "string" } } as const;
      const { values, positionals } = parseArgs({ args: words, options, allowPositionals: true });
      if (positionals.length === 0) return 'Say what it should do: /launch "Fix the login page"';
      const folder = values.folder ?? values.repo;
      const problem = folder && (await problemWith(folder));
      if (problem) return problem;
      const agent = room.launch(positionals.join(" "), { provider: values.tool ?? (await pickTool()), repo: folder ? (await projectAt(folder)).top : repo, model: values.model });
      return agent.state === "waiting" ? `${agent.name} starts when another agent is finished.` : "";
    },

    async race(words) {
      if (words.length > 0) return say(words.join(" "), { isRace: true });
      const won = await countRaces();
      return [room.race && describeRace(room.race, await nameOfTool()), won && `Here so far: ${won}.`].filter(Boolean).join("\n") || 'There was no race yet. To start one: /race <what you want done>\nIt uses several times as much of your plans as one agent.';
    },

    async memory([what, id]) {
      if (!what) return describeNotes(await memory.read());
      if (!id || !["forget", "everywhere", "here"].includes(what)) return howToChange;
      if (what === "forget") return `Forgotten: ${short((await memory.forget(id)).text)}`;
      const { text } = await memory.move(id, what as Scope);
      return `${what === "here" ? "This counts for this project only" : "This counts for all of your projects"} now: ${short(text)}`;
    },

    async remember(words) {
      if (words.length === 0) return "Add what to keep in mind, such as: /remember Prices are in cents";
      const { id } = await memory.add(words.join(" "), { isOwn: true });
      return `Every agent in this project knows that from now on. To have it count for all of your projects, type: /memory everywhere ${id}`;
    },

    async status() {
      if (room.agents.length === 0) return "No agents yet. Say what you want done.";
      // Under each agent that works: what it does right now, and who helps it.
      const under = ({ state, now, helpers = [] }: Agent) => (state !== "working" ? [] : [
        ...(now ? [`  now: ${short(now, 70)}`] : []),
        ...helpers.filter((helper) => helper.state === "working").map(({ task }) => `  helper: ${short(task, 60)}`),
      ]);
      const rows = room.agents.toSorted((a, b) => Number(b.coordinates) - Number(a.coordinates)).flatMap((agent) => [`${agent.name.padEnd(12)}${room.standing(agent).padEnd(11)}${agent.provider.padEnd(12)}${short(agent.task, 60)}`, ...under(agent)]);
      const clashes = (await room.clashes()).map(({ file, names }) => `${names.join(" and ")} both changed ${clean(file)}. Keep one, or have the other redo it.`);
      const known = room.everyTime.map((command) => `Runs without asking, as you said: ${short(command)}`);
      return [...rows, ...clashes, ...known, ...room.pending.map((pending) => needsYou(pending, pending.agent.name))].join("\n");
    },

    forget() {
      if (room.everyTime.length === 0) return "There is no command that you allowed every time.";
      room.askAgain();
      return "Agents ask you about every one of those again.";
    },

    async show([name]) {
      const agent = find(name);
      const about = [
        `${agent.name} ${room.standing(agent)}: ${clean(agent.task)}`,
        ...(agent.message ? [clean(agent.message)] : []),
        ...(agent.workspace ? [`${agent.provider} in ${agent.workspace.path}${agent.workspace.parts ? "" : `, on branch ${agent.workspace.branch}`}`] : []),
      ];
      return [...about, await recent((entry) => entry.agent === agent.id, 12), ...pendingFor(agent).map((pending) => needsYou(pending, agent.name))].join("\n");
    },

    approve: (words) => answer("approve", words),
    refuse: (words) => answer("refuse", words),

    tell([name, ...message]) {
      const { name: to } = find(name);
      return message.length > 0 ? say(message.join(" "), { to }) : "Add a message after the name.";
    },

    async stop([name]) {
      if (name === "all") await room.stopAll();
      else await room.stop(find(name));
      return "";
    },

    async changes(words) {
      // A file alone is one of Teletraan's, and its name can have spaces in it.
      const isNamed = room.agents.some(({ name }) => name.toLowerCase() === words[0]?.toLowerCase());
      const [name, file] = isNamed ? [words[0], words.slice(1).join(" ")] : [undefined, words.join(" ")];
      const { agent, workspace } = withCopy(name);
      const files = await changedFiles(workspace);
      if (file) {
        if (!files.includes(file)) return `${agent.name} did not change ${file}. To see what it changed, type: /changes ${agent.name.toLowerCase()}`;
        seen.add(agent);
        return clean(await changesTo(workspace, file)).trimEnd();
      }
      seen.add(agent);
      if (files.length === 0) return `${agent.name} has not changed anything.`;
      const line = `To read the lines, name a file: /changes ${isNamed ? `${agent.name.toLowerCase()} ` : ""}${files[0]}`;
      return clean([await changeSummary(workspace), await adviceFor(workspace, files), line].filter(Boolean).join("\n")).trimEnd();
    },

    async keep([name]) {
      const { agent, workspace } = withCopy(name);
      if (workspace.parts) return `A plain folder has no branches. To put its changes into yours: /merge ${agent.name.toLowerCase()}`;
      const isNew = await keep(agent, workspace);
      return isNew ? `Kept on branch ${workspace.branch}. To merge it into yours: /merge ${agent.name.toLowerCase()}` : `${agent.name} has nothing new to keep.`;
    },

    async merge([name]) {
      const { agent, workspace } = withCopy(name);
      await keep(agent, workspace);
      const where = await standing(workspace, agent.repo);
      if (where === "merged") return "That is merged already.";
      if (where === "no changes") return `${agent.name} has not changed anything.`;
      if (!(await mergeBranch(agent.repo, workspace, agent.task))) return `Nothing had to change. ${workspace.parts ? "Your folder" : "Your branch"} holds all of that already.`;
      return `${workspace.parts ? "Its changes are in your folder now." : `Merged ${workspace.branch} into your branch.`} To take that back, type: /undo`;
    },

    async undo([name]) {
      const named = name ? withCopy(name) : undefined;
      // An agent can work on another folder, and its merge can be the last one.
      const places = [...new Set([repo, ...room.agents.map((agent) => agent.repo)])];
      const last = named ? [] : await Promise.all(places.map(async (place) => ({ place, at: (await lastMerge(place).catch(() => undefined))?.at ?? 0 })));
      const title = await undoMerge(named?.agent.repo ?? last.reduce((one, other) => (other.at > one.at ? other : one)).place, named?.workspace.branch);
      return `Took back: ${short(title)}\nWhat you did since then is still there.`;
    },

    async push([word]) {
      const target = await targetOf(repo);
      if (!target) return (await isRepo(repo)) ? "Your branch has nowhere to go yet, because this project has no remote." : "There is nothing to push, because Git doesn't keep this folder.";
      const { count, titles, workflows } = await unsentOf(repo, target);
      const there = `${target.name} on ${nameOf(target)}`;
      if (count === 0) return `Your commits are all in ${there} already.`;
      const commits = `${count === 1 ? "1 commit" : `${count} commits`}`;
      if (word === "--yes") {
        try {
          await push(repo, target);
        } catch (error) {
          if (!runInTerminal || !(error instanceof PushProblem && error.needsTerminal)) throw error;
          if (!(await runInTerminal(`Pushing to ${nameOf(target)}. Git asks you for what it needs.`, pushCommand(repo, target)))) return "Nothing was pushed.";
        }
        void builds.expect(await headOf(repo));
        const done = `Pushed ${commits} to ${there}.`;
        if (!room.coordinator) return done;
        // This way, it is in the trail of the work that it belongs to.
        room.notice(room.coordinator, done);
        return "";
      }
      seenPush = await markOf(target);
      const more = count > titles.length ? [`... and ${count - titles.length} more`] : [];
      return [
        `This pushes ${commits} to ${there}${target.place ? `, in ${clean(target.place.project)}` : ""}:`,
        quote([...titles, ...more].join("\n")),
        ...(workflows.length > 0 ? [`This changes what GitHub runs with the keys of your project: ${clean(list(workflows))}`] : []),
        "To go ahead, type: /push --yes",
      ].join("\n");
    },

    async builds() {
      await builds.look();
      return describeBuilds(builds);
    },

    async fix() {
      await builds.look();
      const { latest } = builds;
      if (latest?.state !== "failed") return describeBuilds(builds);
      const title = `Fix what failed on GitHub: ${namesOf(latest.list.filter(({ state }) => state === "failed"))}`;
      return (await say(clean(await builds.askToFix()), { title: clean(title) })) || `Teletraan looks into it. ${clean(outcomeOf(latest))}`;
    },

    async resume() {
      if (room.agents.length > 0) return "You already started something new. To carry on with earlier work, open teletraan again and type /resume first.";
      const [last] = await earlier();
      if (!last) return "There is nothing here to carry on with.";
      room.restore(last.agents);
      return commands.status!([]);
    },

    async clean([word]) {
      const left: string[] = [];
      let removed = 0;
      for (const { agents } of await earlier()) {
        const lead = agents.find(({ agent }) => agent.coordinates);
        // What its agents did is in the coordinator's copy, once all of them finished and it read their reports.
        const isTaken = lead?.agent.state === "completed" && lead.inbox.length === 0 && !isOnlyHere(await standing(lead.agent.workspace!, lead.agent.repo));
        for (const saved of agents) {
          const { name, task, state, onTeam } = saved.agent;
          const workspace = saved.agent.workspace!;
          const where = await standing(workspace, saved.agent.repo);
          if (isOnlyHere(where) && word !== "--yes" && !(onTeam && isTaken && state === "completed")) {
            left.push(`  ${name}: ${short(task, 60)}\n    ${workspace.path}`);
            continue;
          }
          await removeWorkspace(workspace, where === "on its branch");
          removeRecord(saved);
          removed++;
        }
      }
      const about = `Deleted ${removed === 1 ? "1 old copy" : `${removed} old copies`}.`;
      return left.length === 0 ? about : `${about} These hold changes that you never kept, or that you took back. To delete them too, type: /clean --yes\n${left.join("\n")}`;
    },

    log: async (words) => (await recent(matching(words), 40)) || "Nothing in the log matches that.",
  };

  const orReason = async (work: () => string | Promise<string>) => {
    try {
      return await work();
    } catch (error) {
      return clean(error instanceof Error ? error.message : String(error));
    }
  };

  /** These write into the person's files or delete copies, in a few steps each. */
  const wholes = ["merge", "undo", "keep", "clean"];

  return {
    async run([command = "", ...words]) {
      if (!Object.hasOwn(commands, command)) return `There is no command called ${command}. Type /help to see them all.`;
      const work = () => orReason(() => commands[command]!(words));
      if (!wholes.includes(command)) return work();
      return inOnePiece(async () => {
        const said = await work();
        // One that was cut off in another window is put back before anything else.
        const news = await Promise.all([...new Set([repo, ...room.agents.map((agent) => agent.repo)])].map((place) => newsOf(place).catch(() => undefined)));
        return [...news, said].filter(Boolean).join("\n");
      });
    },

    say: (text, how) => orReason(() => say(text, how)),

    next,
    lastTime,
    scores: countRaces,
    look: (agent) => void seen.add(agent),

    get tool() {
      return chosen;
    },

    headline(entry) {
      const agent = room.agents.find(({ id }) => id === entry.agent)!;
      if (entry.type === "working") seen.delete(agent);
      // The person just typed what they told an agent.
      if (entry.type === "started" || (entry.type === "told" && !entry.by)) return "";
      if (entry.type === "asked") return `\n${needsYou(entry, entry.name)}`;
      // The details of what the coordinator's agents do are in the log, and under /show.
      if (agent.onTeam && ["working", "text", "tool"].includes(entry.type)) return "";
      if (agent.coordinates && ((entry.type === "told" && entry.by) || entry.type === "working")) return "";
      if (agent.coordinates && entry.type === "launched") return `${agent.name} is on it, with ${agent.provider}.`;
      if (entry.type !== "finished" || agent.onTeam) return describe(entry);
      const waitsFor = agent.coordinates && entry.outcome === "completed" ? room.busyTeam.map(({ name }) => name) : [];
      return waitsFor.length > 0 ? `${agent.name} waits for ${list(waitsFor)}.` : describe(entry);
    },
  };
}

/** Splits a command into words. Quotes keep words together, except in a message, which is passed on as typed. */
function splitWords(line: string): string[] {
  const message = line.match(/^(tell|refuse)\s+(\S+)\s+(.*)/) ?? line.match(/^(race|remember)\s+(.*)/);
  if (message) return message.slice(1);
  return [...line.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, word]) => quoted ?? word!);
}

/** Every command, without its slash. */
export const words = help.split("\n").flatMap((line) => line.match(/^\/(\w+)/)?.[1] ?? []);

/** Reads a typed line. A command starts with a slash. Anything else is a message for the coordinator. */
export function readLine(line: string): { command: string[] } | { message: string } {
  // Many programs end with this word, so people type it out of habit.
  const text = line.trim().replace(/^\/?exit(?=$|\s+--yes$)/, "/quit").replace(/^(?:\/pool\s+add(?=\s|$)|pool\s+add(?=(?:\s+\S+){0,3}$))/i, "/pool add");
  // The slash is easy to forget, and these can't be meant as a message.
  const isCommand = text.startsWith("/") || words.includes(text) || /^(approve|refuse)\s+#?\d+\b/.test(text);
  return isCommand ? { command: splitWords(text.replace(/^\//, "")) } : { message: text };
}
