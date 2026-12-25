import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { commandsIn, forAgent, forCoordinator, handOver, raceNote, report, short, sinceThen, spokenNote, type Line, type Place, type Report, type Setting } from "./briefing.ts";
import { shelfTools, teamTools, type Shelf, type Team } from "./coordinator.ts";
import { inWords, memoryTool, type Memory, type Note } from "./memory.ts";
import { findName, namesOf, nothingLeft, type LeftOut } from "./folder.ts";
import { openGate, type Gate } from "./gate.ts";
import { askWhatIsLeft } from "./plan.ts";
import { pictureTool, type Album, type Camera, type Picture } from "./pictures.ts";
import { commandsOf, Race, type Result, type Rules } from "./race.ts";
import { isInside, programsAround } from "./reach.ts";
import { readingTools } from "./reading.ts";
import { risks, type Risk } from "./risk.ts";
import { checkParts } from "./store.ts";
import { ask, type AgentEvent, type Helper, type AgentRun, type Answer, type ApprovalRequest, type Outcome, type Packages, type Provider, type Readiness, type RunOptions, type UsedUp } from "./types.ts";
import { catchUp, changedFiles, changeSummary, countUncommitted, createWorkspace, ignoredBy, newsOf, placeForPackages, placeForPictures, startAt, takeIn, takeSnapshot, topOf, type News, type Start, type Workspace } from "./workspace.ts";

const names = [
  "Heron", "Swift", "Plover", "Merlin", "Kestrel", "Tern", "Curlew", "Avocet", "Dunlin", "Fulmar", "Lapwing", "Petrel",
  "Sanderling", "Whimbrel", "Gannet", "Kittiwake", "Redshank",
];

export type State = "waiting" | "working" | Outcome;

/** How an agent stands, in the words that every screen uses. */
export type Standing = "needs you" | "leading" | "working" | "in line" | "finished" | "stopped" | "stuck";

export interface Agent {
  /** What the person calls it. Unique while Teletraan I is open. */
  name: string;
  /** Unique for good. Also names its folder and branch. */
  id: string;
  provider: string;
  /** What it works on. Changes when the person comes up with something new, after they merged the last thing. */
  task: string;
  repo: string;
  model?: string;
  /** The coordinator runs other agents for the person. */
  coordinates: boolean;
  /** Whether the coordinator started it, and not the person. */
  onTeam: boolean;
  /** Whether each of its commands asks, because its tool has no sandbox on this computer. */
  asksFirst?: boolean;
  state: State;
  /** Why it stopped or failed. */
  message?: string;
  /** It failed because the person's plan with its tool has nothing left. */
  usedUp?: UsedUp;
  /** What the coordinator could do next, in its own words. */
  ideas?: string[];
  workspace?: Workspace;
  sessionId?: string;
  /** What it took for the person to see, the newest one last. */
  pictures?: Picture[];
  /** Its subagents since it last began to work. */
  helpers?: Helper[];
  /** The last thing that it or a helper of it did. */
  now?: string;
}

export interface Asked {
  /** Never used twice, so an answer can't reach a request that the person has not seen. */
  number: number;
  request: ApprovalRequest;
  risks: Risk[];
  /** The person said yes to the same command before, and could say so for every time. */
  isRepeat?: boolean;
  /** Every command of this agent asks, so this one says nothing about its limits. */
  asksFirst?: boolean;
}

export interface Pending extends Asked {
  agent: Agent;
  /** Whether a yes can count every time that the same command comes up. */
  canRepeat: boolean;
}

/** The same command in the same place, in whichever copy. */
const sameness = ({ workspace }: Agent, { detail, cwd }: ApprovalRequest) => JSON.stringify([relative(workspace!.path, cwd), detail]);

/** The last thing that an agent said. */
const lastWords = ({ agent, talk }: Job) => talk.findLast(({ from }) => from === agent.name)?.text;

const idsOf = (providers: Provider[]) => providers.map(({ id }) => id);

/** Whether it has work to do, now or when there is room. */
export const isBusy = (agent: Agent): boolean => agent.state === "waiting" || agent.state === "working";

const closed = "Teletraan I was closed.";
/** Whether it still had work to do when Teletraan I ended. */
export const isCutOff = (agent: Agent): boolean => isBusy(agent) || agent.message === closed;

export interface Tool {
  provider: Provider;
  readiness: Readiness;
  /** Whether its agents ask before every command here. Not known for a tool that is not installed. */
  asksFirst?: boolean;
}

/** Whether each of its commands asks first on this computer. */
const asksFirstHere = async ({ commands, asksFirst }: Provider): Promise<boolean> => commands === "ask" || ((await asksFirst?.()) ?? false);

export const lookAt = (providers: Provider[]): Promise<Tool[]> =>
  Promise.all(providers.map(async (provider) => {
    const readiness = await provider.check();
    return { provider, readiness, asksFirst: readiness.state === "not installed" ? undefined : await asksFirstHere(provider) };
  }));

let gate: Promise<Gate> | undefined;
const packagesFor = async (workspace: Workspace, canDownload: boolean): Promise<Packages> =>
  placeForPackages(workspace, canDownload ? await (gate ??= openGate()) : undefined);

type Finished = Extract<AgentEvent, { type: "finished" }>;

export type RoomEvent =
  | Exclude<AgentEvent, Finished>
  /** "files" is how many files its copy holds changes to. */
  | (Finished & { files?: number })
  /** "by" is the agent that did this, if it wasn't the person. */
  | ({ type: "launched"; task: string; repo: string; by?: string } & Manner)
  | ({ type: "told"; text: string; by?: string } & Manner)
  /** How a race goes, and what came of it. */
  | { type: "race"; text: string; result?: Result }
  /** Something to look at. */
  | ({ type: "picture" } & Picture)
  /** Something that it learned, for later jobs. */
  | { type: "note"; note: Note }
  | { type: "working"; path: string; branch: string }
  | ({ type: "asked" } & Asked);

/** How the person said something. */
export interface Manner {
  /** Whether they said it out loud. */
  isSpoken?: boolean;
  /** Whether they want a race for it. */
  isRace?: boolean;
}

export type Entry = RoomEvent & { at: string; agent: string; name: string; provider: string };

export interface LaunchOptions {
  provider: string;
  repo: string;
  model?: string;
}

/** What an agent was told that can be different later. */
interface Known {
  /** The notes, by their ids. */
  notes: string[];
  /** What the coordinator's agents can run on. */
  tools?: string[];
}
const isSame = (one: string[], other: string[]) => one.toSorted().join() === other.toSorted().join();

/** Everything needed to carry on with an agent later. */
export interface Saved {
  agent: Agent;
  /** Messages it has not read yet. */
  inbox: string[];
  /** What was said to it and by it, oldest first. */
  talk: Line[];
  /** What its copy held at its last report to the coordinator. */
  reported?: string;
  knows?: Known;
}

export interface RoomOptions {
  providers: Provider[];
  /** Receives everything that happens, in order. */
  record: (entry: Entry) => void;
  /** Keeps an agent for a later run. Called each time it changes. */
  save?: (saved: Saved) => void;
  /** Whether a person is there to answer. If not, every request is refused. */
  attended: boolean;
  /** How many agents may work at once. The coordinator doesn't count. */
  maxAgents?: number;
  /** How long one agent may work on one message. Time spent waiting for an answer does not count. */
  maxMinutes?: number;
  /** How many tasks and messages the coordinator may give its agents before the person writes again. */
  maxSteps?: number;
  /** Where the agents' copies go. */
  worktrees: string;
  /** Lets agents see what they build. Without it, they can't. */
  camera?: Camera;
  /** Opens the notes about a project. Without it, agents know nothing from earlier jobs. */
  memory?: (project: string) => Memory;
  /** Which tool won how many races in a project, in words. */
  scores?: (project: string) => Promise<string>;
}

interface Job extends Saved, Manner {
  /** What its copy starts from, if not from what the person has. */
  from?: Start;
  /** What it asked for from a folder that is too big for a copy. The person is asked when it ends its turn. */
  wants?: { paths: string[]; ofPrograms: string[]; reason: string };
  /** Something arrived while it was working, so it goes on afterwards. */
  again?: boolean;
  /** The person wrote, so its copy should hold their last commit. */
  catchUp?: boolean;
  /** What the last message is about, if that says it better than the message itself. */
  title?: string;
  run?: AgentRun;
  /** Settles when the present run is over and recorded. */
  work?: Promise<void>;
  /** Set when it was told to stop and has not been started since. */
  stopping?: { reason?: string; quiet?: boolean };
  /** What the coordinator gave its agents to do since the person last wrote. */
  steps: number;
  /** Files that a .gitignore keeps out of its changes, as far as the person heard about that. */
  ignored?: Set<string>;
}

export const cannotLead = ({ id, name }: Provider): string => `${name} can work for Teletraan, but can't run it. To give it one task yourself, type: /launch --tool ${id} <task>`;

/** Runs the agents, holds their requests in one queue, and records everything. Knows nothing about screens. */
export class ControlRoom {
  readonly #options: RoomOptions;
  readonly #jobs: Job[] = [];
  readonly #pending = new Map<number, Pending & { resolve: (answer: Answer) => void }>();
  /** Commands that the person allowed since the goal began, and which of them they allowed every time. */
  readonly #allowed = new Map<string, { command: string; everyTime: boolean }>();
  /** Commands that the coordinator got from here, word for word. */
  readonly #handedOut = new Set<string>();
  #lastNumber = 0;
  /** The last race, which can still be running. */
  race?: Race;

  constructor(options: RoomOptions) {
    this.#options = options;
  }

  get agents(): readonly Agent[] {
    return this.#jobs.map((job) => job.agent);
  }

  /** Requests waiting for an answer, oldest first. */
  get pending(): readonly Pending[] {
    return [...this.#pending.values()];
  }

  /** Commands that run without asking, because the person allowed them every time. */
  get everyTime(): readonly string[] {
    return [...this.#allowed.values()].filter(({ everyTime }) => everyTime).map(({ command }) => command);
  }

  /** Has agents ask about those again. */
  askAgain(): void {
    this.#allowed.clear();
  }

  /** Which tools are installed and signed in. Looks again each time, because the person can sign in at any moment. */
  tools(): Promise<Tool[]> {
    return lookAt(this.#options.providers);
  }

  /** Whether an agent sees only names in a folder that is too big for a copy, and can ask for parts of it. A tool that only helps has no way to. */
  seesNames({ provider, onTeam, workspace }: Agent): boolean {
    return workspace?.parts?.includes(".") === false && !onTeam && !this.#provider(provider).helperOnly;
  }

  get coordinator(): Agent | undefined {
    return this.agents.find((agent) => agent.coordinates);
  }

  /** The coordinator's agents that have work to do. */
  get busyTeam(): readonly Agent[] {
    return this.agents.filter((agent) => agent.onTeam && isBusy(agent));
  }

  standing(agent: Agent): Standing {
    if (this.pending.some((pending) => pending.agent === agent)) return "needs you";
    if (agent.coordinates && agent.state === "completed" && this.busyTeam.length > 0) return "leading";
    // Its agents were cut off, and it has not heard about that yet.
    if (agent.state === "completed" && this.#job(agent).inbox.length > 0) return "stopped";
    return ({ waiting: "in line", working: "working", completed: "finished", stopped: "stopped", failed: "stuck" } as const)[agent.state];
  }

  /**
   * Gives the coordinator a goal, or another message. The first one starts it. A long one comes with a title, because
   * a goal also names the commit in the end.
   */
  direct(text: string, options: LaunchOptions, { title, isSpoken, isRace }: { title?: string } & Manner = {}): Agent {
    if (this.coordinator) {
      this.tell(this.coordinator, text, { title, isSpoken, isRace });
      return this.coordinator;
    }
    const provider = this.#provider(options.provider);
    if (provider.helperOnly) throw new Error(cannotLead(provider));
    const job = this.#add(title ?? text, { ...options, coordinates: true, isSpoken, isRace });
    if (title) this.#tell(job, text);
    return job.agent;
  }

  /** Starts an agent on a task, or lines it up when enough are working already. */
  launch(task: string, options: LaunchOptions): Agent {
    return this.#add(task, options).agent;
  }

  /**
   * Sends an agent another message, from the person unless "by" says something else. It gets the message when it
   * finishes what it is doing. A task given here becomes what it works on. A title does so only when this begins
   * something new.
   */
  tell(agent: Agent, text: string, { by, task, title = task, ...manner }: { by?: string; task?: string; title?: string } & Manner = {}): void {
    const job = this.#job(agent);
    job.steps = 0;
    job.catchUp = true;
    job.title = title;
    if (task) agent.task = task;
    this.#tell(job, text, by, manner);
    this.#queue(job);
  }

  /** Tells the person something about an agent. The agent doesn't hear it. */
  notice(agent: Agent, text: string): void {
    this.#record(this.#job(agent), { type: "notice", text });
  }

  /** Has an agent work on another tool from its next message on. It keeps its copy, and reads what was said so far. */
  move(agent: Agent, provider: string): void {
    if (agent.state === "working") throw new Error(`${agent.name} is working. Wait until it is finished, or stop it first.`);
    const target = this.#provider(provider);
    if (agent.coordinates && target.helperOnly) throw new Error(cannotLead(target));
    // Sessions and models belong to one tool.
    Object.assign(agent, { provider, sessionId: undefined, model: undefined, usedUp: undefined });
    this.#save(this.#job(agent));
  }

  /** Takes in the agents of an earlier run. They do nothing until someone writes to them. */
  restore(agents: Saved[]): void {
    const jobs = agents.map((saved): Job => ({ ...saved, talk: saved.talk ?? [], steps: 0, stopping: {} }));
    this.#jobs.push(...jobs);
    // Without a proper goodbye, nobody told the coordinator.
    const cutOff = jobs.filter(({ agent }) => isBusy(agent));
    for (const { agent } of cutOff) Object.assign(agent, { state: "stopped", message: closed });
    const lost = cutOff.filter(({ agent }) => agent.onTeam).map(({ agent }) => agent.name);
    const lead = jobs.find(({ agent }) => agent.coordinates);
    if (lost.length > 0 && lead) {
      const text = `Teletraan I was closed while these agents were working: ${lost.join(", ")}. Their copies are as they left them. Send one a message to have it carry on.`;
      lead.inbox.push(text);
      this.#hear(lead, "Teletraan I", text);
    }
    jobs.forEach((job) => this.#save(job));
  }

  /**
   * Answers one request. A yes to something that looks hard to undo needs `sure` as well, so that no screen
   * can approve it in one step.
   */
  answer(number: number, answer: Answer, sure = false): "answered" | "not sure" | "gone" {
    const pending = this.#pending.get(number);
    if (!pending) return "gone";
    if (answer.allow && pending.risks.length > 0 && !sure) return "not sure";
    this.#pending.delete(number);
    if (!answer.allow || !pending.canRepeat) {
      pending.resolve(answer.allow ? { allow: true } : answer);
      return "answered";
    }
    const everyTime = answer.as === "every time";
    const same = sameness(pending.agent, pending.request);
    this.#allowed.set(same, { command: pending.request.detail, everyTime });
    pending.resolve(answer);
    if (everyTime) this.pending.filter((other) => other.canRepeat && sameness(other.agent, other.request) === same).forEach((other) => this.answer(other.number, answer));
    return "answered";
  }

  /** Stops an agent. Stopping the coordinator also stops the agents it started. */
  async stop(agent: Agent): Promise<void> {
    const team = agent.coordinates ? this.#jobs.filter((job) => job.agent.onTeam) : [];
    await Promise.all([this.#job(agent), ...team].map((job) => this.#stop(job)));
  }

  async stopAll(reason?: string): Promise<void> {
    await Promise.all(this.#jobs.map((job) => this.#stop(job, reason)));
  }

  /** Stops every agent because Teletraan I ends. They can go on next time. */
  close(): Promise<void> {
    return this.stopAll(closed);
  }

  /** Files that more than one agent has changed in its copy of the same repo. The coordinator sorts out its own agents. */
  async clashes(): Promise<{ file: string; names: string[] }[]> {
    const agents = this.agents.filter((agent) => !agent.onTeam);
    const changed = await Promise.all(agents.map((agent) => (agent.workspace ? changedFiles(agent.workspace).catch(() => []) : [])));
    const byFile = new Map<string, { file: string; names: string[] }>();
    agents.forEach(({ name, repo, workspace }, index) => {
      for (const file of changed[index]!) {
        // Agents of a folder that is too big for a copy have a place of their own each.
        const key = `${workspace!.parts ? resolve(repo) : workspace!.commonDir}\0${file}`;
        byFile.set(key, { file, names: [...(byFile.get(key)?.names ?? []), name] });
      }
    });
    return [...byFile.values()].filter(({ names }) => names.length > 1);
  }

  #provider(id: string): Provider {
    const provider = this.#options.providers.find((provider) => provider.id === id);
    if (!provider) throw new Error(`There is no tool called ${id}`);
    return provider;
  }

  #job(agent: Agent): Job {
    return this.#jobs.find((job) => job.agent === agent)!;
  }

  #add(task: string, { provider, repo, model, coordinates = false, by, from, isSpoken, isRace }: LaunchOptions & { coordinates?: boolean; by?: string; from?: Start } & Manner): Job {
    this.#provider(provider);
    const name = coordinates ? "Teletraan" : this.#freeName();
    const id = `${name.toLowerCase()}-${randomBytes(4).toString("hex")}`;
    const agent: Agent = { name, id, provider, task, repo, model, coordinates, onTeam: by !== undefined, state: "waiting" };
    const job: Job = { agent, from, inbox: [], talk: [], steps: 0, isSpoken, isRace };
    this.#jobs.push(job);
    this.#record(job, { type: "launched", task, repo, by, isSpoken, isRace });
    this.#fill();
    return job;
  }

  #freeName(): string {
    for (let round = 1; ; round++) {
      const free = names.map((name) => (round === 1 ? name : name + round)).find((name) => this.agents.every((agent) => agent.name !== name));
      if (free) return free;
    }
  }

  #tell(job: Job, text: string, by?: string, manner: Manner = {}): void {
    job.inbox.push(text);
    // Until it has read them.
    if (!by) Object.assign(job, { isSpoken: manner.isSpoken, isRace: manner.isRace || job.isRace });
    this.#record(job, { type: "told", text, by, ...manner });
  }

  /** Lines an agent up to read its messages. */
  #queue(job: Job): void {
    if (job.agent.state === "working") job.again = true;
    else job.agent.state = "waiting";
    this.#fill();
  }

  async #stop(job: Job, reason?: string, quiet = false): Promise<void> {
    job.inbox.length = 0;
    job.again = false;
    job.stopping = { reason, quiet };
    if (job.agent.state === "waiting") this.#record(job, { type: "finished", outcome: "stopped", message: reason });
    await job.run?.stop();
    await job.work;
  }

  #record(job: Job, event: RoomEvent): void {
    const { agent } = job;
    if (event.type === "started") agent.sessionId = event.sessionId;
    if (event.type === "launched") this.#hear(job, event.by, event.task);
    if (event.type === "told") this.#hear(job, event.by, event.text);
    if (event.type === "text") this.#hear(job, agent.name, event.text);
    if (event.type === "working") Object.assign(agent, { helpers: undefined, now: undefined });
    if (event.type === "tool") agent.now = `${event.tool}: ${event.detail.split("\n")[0]}`;
    if (event.type === "helper") agent.helpers = [...(agent.helpers ?? []).filter(({ id }) => id !== event.id), { id: event.id, task: event.task, state: event.state }].slice(-20);
    // A helper can't outlive the agent that started it.
    if (event.type === "finished") agent.helpers = agent.helpers?.map((helper) => (helper.state === "working" ? { ...helper, state: event.outcome === "completed" ? "finished" : "stopped" } : helper));
    if (event.type === "finished") {
      agent.state = event.outcome;
      agent.message = event.message;
      agent.usedUp = event.usedUp;
    }
    this.#options.record({ at: new Date().toISOString(), agent: agent.id, name: agent.name, provider: agent.provider, ...event });
    if (["told", "working", "started", "finished"].includes(event.type)) this.#save(job);
  }

  /** Keeps the first message, which is the goal, and as many of the latest as another tool could use. */
  #hear({ talk }: Job, from = "The person", text: string): void {
    talk.push({ from, text });
    if (talk.length > 60) talk.splice(1, 1);
  }

  #save({ agent, inbox, talk, reported, knows }: Job): void {
    if (agent.workspace) this.#options.save?.({ agent, inbox, talk, reported, knows });
  }

  /** Starts waiting agents while there is room. The coordinator always has room, so that the person never waits for it. */
  #fill(): void {
    let free = (this.#options.maxAgents ?? 4) - this.agents.filter((agent) => agent.state === "working" && !agent.coordinates).length;
    for (const job of this.#jobs) {
      if (job.agent.state !== "waiting" || (!job.agent.coordinates && free-- <= 0)) continue;
      job.agent.state = "working";
      job.again = false;
      job.stopping = undefined;
      job.work = this.#work(job);
    }
  }

  async #work(job: Job): Promise<void> {
    const { agent } = job;
    let end: Finished = { type: "finished", outcome: "stopped" };
    let clock: NodeJS.Timeout | undefined;
    try {
      agent.ideas = undefined;
      job.wants = undefined;
      let news = await this.#prepareCopy(job);
      const { path, branch, commonDir } = agent.workspace!;
      this.#record(job, { type: "working", path, branch });
      const provider = this.#provider(agent.provider);
      const asksFirst = (agent.asksFirst = await asksFirstHere(provider));
      const { canDownload = true } = provider;
      // Only a sandbox keeps commands from going around the gate.
      const packages = asksFirst || provider.commands ? undefined : await packagesFor(agent.workspace!, canDownload);
      const origin = await topOf(agent.repo);
      clock = this.#limit(job);
      do {
        if (job.wants) news = await this.#bringIn(job);
        const { knows, since, ...role } = await this.#role(job, asksFirst, canDownload);
        end = { type: "finished", outcome: "stopped" };
        // Nothing may wait from here to the start, or a stop or a message in between would get lost.
        if (job.stopping) break;
        const isKnown = agent.sessionId || job.talk.length <= job.inbox.length + 1;
        const { left = nothingLeft } = agent.workspace!;
        const messages = [...(agent.sessionId ? [] : [agent.task]), ...job.inbox.splice(0)];
        const notes = [...(job.isRace ? [raceNote] : []), ...(job.isSpoken ? [spokenNote] : [])];
        // It reads everything that arrived until now.
        Object.assign(job, { again: false, isSpoken: false, isRace: false, knows });
        job.run = provider.start({
          prompt: [...(isKnown ? messages : [handOver(job.talk)]), ...news, ...since, ...notes].join("\n\n"),
          resume: agent.sessionId,
          ...role,
          cwd: path,
          origin,
          kept: [...left.keys, ...left.ignored].map((name) => join(origin, name)),
          readOnly: [commonDir],
          packages,
          model: agent.model,
          approve: (request, signal) => this.#ask(job, request, signal),
          onEvent: (event) => (event.type === "finished" ? (end = event) : this.#record(job, event)),
        });
        await job.run.done;
      } while (job.wants && end.outcome === "completed");
    } catch (error) {
      end = { type: "finished", outcome: "failed", message: error instanceof Error ? error.message : String(error) };
    }
    clearInterval(clock);
    job.run = undefined;
    end.message ??= job.stopping?.reason;
    const files = agent.workspace && (await changedFiles(agent.workspace).catch(() => undefined))?.length;
    const changes = agent.onTeam ? await this.#changes(job) : undefined;
    if (agent.workspace && !agent.onTeam) await this.#tellIgnored(job).catch(() => {});
    this.#record(job, { ...end, files });
    if (job.again) agent.state = "waiting";
    else if (this.race?.holds(agent)) this.race.ended(agent, { ...end, changes, said: lastWords(job), isCalledOff: job.stopping?.quiet });
    else if (agent.onTeam && !job.stopping?.quiet) this.#report(job, end, changes);
    // It ended its turn without a word about who won.
    else if (agent.coordinates && this.race?.phase === "choosing" && end.outcome === "completed" && this.busyTeam.length === 0) this.race.close();
    this.#fill();
  }

  /** Makes the agent's copy, or brings it up to date when the person writes. Returns what the agent should know about that. */
  async #prepareCopy(job: Job): Promise<string[]> {
    const { agent } = job;
    const isNew = !agent.workspace;
    agent.workspace ??= await createWorkspace(agent.repo, agent.id, this.#options.worktrees, job.from);
    // An earlier merge can have been cut off, and is put back by then.
    const passOn = async () => {
      const news = await newsOf(agent.repo).catch(() => undefined);
      if (news) this.#record(job, { type: "notice", text: news });
    };
    await passOn();
    // A tool that works elsewhere gets nothing of what is in there.
    if (agent.onTeam || this.#provider(agent.provider).commands === "elsewhere") return [];
    const teamIsBusy = agent.coordinates && this.busyTeam.length > 0;
    const { base, parts, left, outgrown } = agent.workspace;
    const isBehind = !isNew && job.catchUp && !teamIsBusy;
    const { moved, takenBack, hasMore }: News = (isBehind && (await catchUp(agent.workspace, agent.repo).catch(() => undefined))) || { moved: false, takenBack: [], hasMore: false };
    await passOn();
    if (agent.workspace.outgrown && !outgrown) this.#record(job, { type: "notice", text: `${agent.repo} is too big to copy by now. ${agent.name} keeps what it has${this.seesNames(agent) ? ", and asks you for anything else that the work needs" : ""}.` });
    const latest = (job.title ?? job.inbox.at(-1) ?? "").trim();
    // What came before is merged, so this is something new. Unless it is only a word or two, such as "yes, please".
    if (agent.workspace.base !== base && latest.split(/\s+/).length > 2) {
      agent.task = latest;
      this.askAgain();
    }
    job.catchUp = false;
    if (!isNew && !moved) return [];
    if (isNew && parts?.length === 0 && !this.seesNames(agent)) {
      this.#record(job, { type: "notice", text: `${agent.repo} is too big to copy, and ${agent.name} has no way to ask you for parts of it. So it starts with an empty folder. If the work needs files of yours, tell Teletraan what you want done. It can ask you for them, and pass them on.` });
    } else if (isNew && parts?.length === 0) {
      const { system, tools } = programsAround(process.env, {});
      const inThere = [...system, ...tools].filter((place) => (place === resolve(agent.repo) || isInside(resolve(agent.repo), place)) && existsSync(place));
      const readable = inThere.filter((place) => !inThere.some((other) => isInside(other, place)));
      const also = readable.length > 0 ? ` Its commands can also read where programs are: ${short(readable)}` : "";
      this.#record(job, { type: "notice", text: `${agent.repo} is too big to copy. ${agent.name} sees only names in there, and asks you for the parts that the work needs.${also}` });
    }
    if (isNew && left) this.#leftOut(job, left);
    // A copy of a plain folder has all of that, also if the person has Git keep the folder by now.
    const missing = parts ? 0 : await countUncommitted(agent.repo).catch(() => 0);
    if (missing > 0) this.#record(job, { type: "notice", text: `${missing === 1 ? "1 file" : `${missing} files`} in your own checkout changed since your last commit. ${agent.name} works from that commit and doesn't see this.` });
    if (!moved) return [];
    const wasBack = takenBack.map(({ before, after }) => `git diff ${before} ${after}`);
    const back = `They took ${hasMore ? "a part of " : ""}your earlier work back, so that is not in there.${hasMore ? " The rest is." : ""} To see what it was: ${wasBack.join(" and ")}`;
    return [`Your copy now holds ${parts ? "the person's folder as it is now" : "the person's last commit"}. ${wasBack.length > 0 ? back : "Your earlier work is in there."}`];
  }

  /** Tells the person what is in their folder and not in a copy, and why. */
  #leftOut(job: Job, { keys, ignored, closed }: LeftOut): void {
    const why: [names: string[], text: string][] = [
      [keys, "No agent gets these files, because they can hold a key or are very big"],
      [ignored, "No agent gets this, because a .gitignore in your folder names it"],
      [closed, "No agent gets this, because it can't be opened with your rights"],
    ];
    for (const [names, text] of why) if (names.length > 0) this.#record(job, { type: "notice", text: `${text}: ${short(names)}` });
    job.ignored = new Set([...(job.ignored ?? []), ...ignored]);
  }

  /** In a plain folder, few people think of a .gitignore, and would look for the rest of the work. */
  async #tellIgnored(job: Job): Promise<void> {
    const known = (job.ignored ??= new Set(job.agent.workspace!.left?.ignored));
    const names = (await ignoredBy(job.agent.workspace!)).filter((name) => !known.has(name));
    if (names.length > 0) this.#record(job, { type: "notice", text: `This stays in the copy and is no part of the changes, because a .gitignore there names it: ${short(names)}` });
    names.forEach((name) => known.add(name));
  }

  /** What an agent hears about its work besides the task, and what it can do besides working in its copy. */
  async #role(job: Job, asksFirst: boolean, canDownload: boolean): Promise<Pick<RunOptions, "instructions" | "tools"> & { knows: Known; since: string[] }> {
    const { agent, knows: before = { notes: [] } } = job;
    const { parts, left, outgrown } = agent.workspace!;
    const canAsk = this.seesNames(agent);
    const place: Place = { top: agent.repo, parts, left, outgrown, canAsk };
    const provider = this.#provider(agent.provider);
    // None of our own tools reach one that only helps.
    const camera = provider.helperOnly ? undefined : this.#options.camera;
    const note = (tool: string, detail: string) => this.#record(job, { type: "tool", tool, detail });
    const tools = [
      ...(this.race?.toolsOf(agent) ?? []),
      ...(camera ? [pictureTool(this.#album(job, camera))] : []),
      ...(canAsk ? shelfTools(this.#shelf(job)) : []),
      ...(asksFirst && provider.looksWithCommands ? readingTools(agent.workspace!.path, note) : []),
    ];
    // One that works elsewhere gets its task and nothing else, because the person only sees that before it goes out.
    const memory = provider.commands === "elsewhere" ? undefined : this.#options.memory?.(agent.repo);
    // The work can go on without them.
    const notes = await memory?.read().catch(() => undefined);
    const known = notes && inWords(notes, agent.coordinates);
    const ready = agent.coordinates ? (await this.tools()).filter(({ readiness }) => readiness.state === "ready").map(({ provider: { id, about } }) => (about ? `${id} (${about})` : id)) : undefined;
    const knows: Known = { notes: notes ? [...notes.here, ...notes.everywhere].map(({ id }) => id) : before.notes, tools: ready };
    // Tools go on with the instructions that a session began with. So what is different now goes along with the next message.
    const isNew = { notes: !isSame(before.notes, knows.notes), tools: before.tools !== undefined && ready !== undefined && !isSame(before.tools, ready) };
    const since = agent.sessionId ? sinceThen(isNew.notes ? known : undefined, isNew.tools ? ready : undefined) : [];
    const setting: Setting = { asksFirst, canDownload, place, canSee: camera !== undefined, known };
    if (!ready) return { instructions: forAgent(setting), ...(tools.length > 0 && { tools }), knows, since };
    if (memory) {
      const onNote = (note: Note, old?: string) => {
        job.knows = { ...knows, notes: [...new Set([...job.knows!.notes, note.id])].filter((id) => id !== old) };
        this.#record(job, { type: "note", note });
      };
      tools.unshift(memoryTool(memory, onNote));
    }
    const scores = await this.#options.scores?.(agent.repo).catch(() => undefined);
    const { providers } = this.#options;
    return { instructions: forCoordinator(setting, ready, scores), tools: [...teamTools(this.#team(job), idsOf(providers), idsOf(providers.filter(({ helperOnly }) => !helperOnly))), ...tools], knows, since };
  }

  /** Lets an agent see what it built, and show that to the person. */
  #album(job: Job, camera: Camera): Album {
    const { agent } = job;
    return {
      camera,
      copy: agent.workspace!.path,
      ...(agent.coordinates && { copyOf: (name: string) => this.#helper(name).agent.workspace!.path }),
      folder: placeForPictures(agent.workspace!),
      onLook: (about, picture) => {
        if (!picture) return this.#record(job, { type: "tool", tool: "look", detail: about });
        agent.pictures = [...(agent.pictures ?? []), picture].slice(-50);
        this.#record(job, { type: "picture", ...picture });
      },
    };
  }

  /** Lets an agent see names in a folder that is too big for a copy, and ask for parts of it. */
  #shelf(job: Job): Shelf {
    const { repo, workspace } = job.agent;
    const note = (tool: string, detail: string) => this.#record(job, { type: "tool", tool, detail });
    return {
      look: (place, search) => {
        note("names in your folder", search ? `${search} in ${place}` : place);
        return search ? findName(repo, place, search) : namesOf(repo, place);
      },
      take: async (given, reason) => {
        const { parts, ofPrograms } = await checkParts({ top: resolve(repo), store: workspace!.commonDir }, given).catch((error: Error) => {
          note("copy of your files", `${given.join(", ")}. It got a no without you: ${error.message}`);
          throw error;
        });
        const both = (one: string[] = [], other: string[]) => [...new Set([...one, ...other])];
        job.wants = { paths: both(job.wants?.paths, parts), ofPrograms: both(job.wants?.ofPrograms, ofPrograms), reason };
        return "The person is asked when you end your turn, so end it now. You are woken when they have answered.";
      },
    };
  }

  /** Asks the person for what an agent wants from their folder, and puts that into its copy. Returns what the agent should know. */
  async #bringIn(job: Job): Promise<string[]> {
    const { agent, wants } = job;
    const { paths, ofPrograms, reason } = wants!;
    job.wants = undefined;
    const stop = new AbortController();
    // The agent does nothing meanwhile, but the person can stop it.
    job.run = { done: Promise.resolve("completed"), stop: async () => stop.abort() };
    const detail = [...new Set([...paths, ...ofPrograms].map((path) => resolve(agent.repo, path)))].join("\n");
    const answer = await ask({ approve: (request, signal) => this.#ask(job, request, signal), onEvent: (event) => this.#record(job, event) }, { action: "copy of your files", detail, reason, cwd: agent.repo }, stop.signal);
    if (!answer.allow) return [`The person said no to ${paths.join(", ")}${answer.reason ? `: ${answer.reason}` : "."}`];
    try {
      const left = await takeIn(agent.workspace!, agent.repo, paths);
      this.#leftOut(job, left);
      this.#save(job);
      return [`This is in your copy now: ${paths.join(", ")}. Go on.`];
    } catch (error) {
      return [`${paths.join(", ")} could not be put into your copy: ${(error as Error).message}`];
    }
  }

  /** Finds one of the coordinator's agents, as it calls them. */
  #helper(name: string): Job {
    const job = this.#jobs.find(({ agent }) => agent.onTeam && agent.name.toLowerCase() === name.toLowerCase());
    if (!job) throw new Error(`You have no agent called ${name}.`);
    return job;
  }

  #team(lead: Job): Team {
    // Without this, a coordinator that goes in circles could spend the person's whole plan.
    const count = (tasks = 1) => {
      const most = this.#options.maxSteps ?? 20;
      if ((lead.steps += tasks) > most) throw new Error(`You gave your agents ${most} tasks since the person last wrote. Tell the person what is done and what is left, and let them decide.`);
    };
    const checkTool = async (tool: string) => {
      const { state } = await this.#provider(tool).check();
      if (state !== "ready") throw new Error(`${tool} can't be used now: ${state}.`);
    };
    return {
      start: async (task, tool = lead.agent.provider) => {
        await checkTool(tool);
        count();
        const { repo, workspace, name } = lead.agent;
        const { agent } = this.#add(task, { provider: tool, repo, by: name, from: startAt(await takeSnapshot(workspace!), workspace!) });
        return `${agent.name} ${agent.state === "working" ? "is working on it" : "starts when another agent is finished"}.`;
      },
      race: async (task, check, given) => {
        const isRunning = () => {
          if (this.race?.phase === "running") throw new Error("A race is running already. You get everything when it is over.");
        };
        isRunning();
        await Promise.all((given ?? []).map(checkTool));
        const tools = given ?? (await this.#racingTools(lead.agent.provider));
        // Each result is tested by one more agent.
        count(tools.length * 2);
        const start = startAt(await takeSnapshot(lead.agent.workspace!), lead.agent.workspace!);
        isRunning();
        const { lanes } = (this.race = this.#startRace(lead, { task, check, tools }, start));
        return `${lanes.map(({ racer }) => racer.name).join(" and ")} do it now, each apart from the other. You get everything once their work is tested and mended. End your turn now, and tell the person in a sentence what they race for.`;
      },
      choose: async (name, why) => {
        if (!this.race) throw new Error("There was no race.");
        return this.race.choose(name, why);
      },
      message: async (name, text) => {
        const job = this.#helper(name);
        if (this.race?.holds(job.agent)) throw new Error(`${job.agent.name} is in the race. You get everything when that is over.`);
        count();
        this.#tell(job, text, lead.agent.name);
        this.#queue(job);
        return `${job.agent.name} ${job.again ? "reads it when it finishes what it is doing" : "is working on it"}.`;
      },
      stop: async (name) => {
        const job = this.#helper(name);
        await this.#stop(job, `${lead.agent.name} stopped it.`, true);
        return `${job.agent.name} was stopped.`;
      },
      suggest: async (ideas) => {
        lead.agent.ideas = ideas.map((idea) => idea.replace(/\s+/g, " ").trim().slice(0, 200)).filter(Boolean);
        return "The person sees them when you end your turn.";
      },
    };
  }

  /** Two different tools if there are two good ones with something left, because each finds other faults. Otherwise the same one twice. */
  async #racingTools(own: string): Promise<string[]> {
    const ready = (await this.tools()).filter(({ provider, readiness }) => readiness.state === "ready" && !provider.helperOnly && !provider.isLast).map(({ provider }) => provider);
    const left = await Promise.all(ready.map((provider) => askWhatIsLeft(provider)));
    const usable = ready.filter((_, index) => left[index]?.percent !== 0).map(({ id }) => id);
    return [own, usable.find((id) => id !== own) ?? own];
  }

  #startRace(lead: Job, rules: Rules, start: Start): Race {
    const { name, repo } = lead.agent;
    const race: Race = new Race(rules, {
      start: (task, provider, lane) => this.#add(task, { provider, repo, by: name, from: lane ? startAt(lane.changes!.now, lane.racer.workspace!) : start }).agent,
      tell: (agent, text) => {
        const job = this.#job(agent);
        this.#tell(job, text, name);
        this.#queue(job);
      },
      show: (text, result) => this.#record(lead, { type: "race", text, result }),
      report: (text) => {
        commandsOf(race.lanes).forEach((command) => this.#handedOut.add(command));
        this.#tell(lead, text, "The race");
        if (!lead.stopping) this.#queue(lead);
      },
    });
    return race;
  }

  async #changes({ agent: { workspace }, reported }: Job): Promise<Report["changes"]> {
    if (!workspace) return undefined;
    try {
      const [now, summary] = await Promise.all([takeSnapshot(workspace), changeSummary(workspace)]);
      return { base: workspace.base, before: reported, now, summary };
    } catch {
      return undefined;
    }
  }

  /** Tells the coordinator how one of its agents did. Wakes it, unless the person stopped it. */
  #report(job: Job, { outcome, message }: Finished, changes: Report["changes"]): void {
    const lead = this.#jobs.find(({ agent }) => agent.coordinates)!;
    const busy = this.busyTeam.map((agent) => agent.name);
    job.reported = changes?.now;
    if (changes) commandsIn(changes).forEach((command) => this.#handedOut.add(command));
    this.#tell(lead, report({ name: job.agent.name, outcome, message, said: lastWords(job), changes, busy }), job.agent.name);
    if (!lead.stopping) this.#queue(lead);
  }

  /** Stops an agent that works for too long. */
  #limit(job: Job): NodeJS.Timeout {
    const minutes = this.#options.maxMinutes ?? 60;
    let seconds = 0;
    const clock = setInterval(() => {
      if (this.pending.some((pending) => pending.agent === job.agent) || ++seconds < minutes * 60) return;
      clearInterval(clock);
      void this.#stop(job, `It reached the limit of ${minutes} minutes.`);
    }, 1000);
    return clock;
  }

  #ask(job: Job, request: ApprovalRequest, signal: AbortSignal): Promise<Answer> {
    if (!this.#options.attended) return Promise.resolve({ allow: false, reason: "Nobody is here to approve this.", isAbsent: true });
    const { agent } = job;
    const found = risks(request);
    const isCommand = request.action === "command";
    const before = isCommand ? this.#allowed.get(sameness(agent, request)) : undefined;
    if (isCommand && agent.coordinates && request.cwd === agent.workspace!.path && this.#handedOut.has(request.detail)) return Promise.resolve({ allow: true, as: "our own" });
    if (before?.everyTime) return Promise.resolve({ allow: true, as: "every time" });
    return new Promise((resolve) => {
      const number = ++this.#lastNumber;
      const asked: Asked = { number, request, risks: found, isRepeat: before && true, asksFirst: agent.asksFirst };
      this.#pending.set(number, { ...asked, agent, canRepeat: isCommand && found.length === 0, resolve });
      signal.addEventListener("abort", () => this.answer(number, { allow: false }), { once: true });
      this.#record(job, { type: "asked", ...asked });
    });
  }
}
