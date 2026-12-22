import { randomBytes } from "node:crypto";
import { forAgent, forCoordinator, report, type Report } from "./briefing.ts";
import { teamTools, type Team } from "./coordinator.ts";
import { risks, type Risk } from "./risk.ts";
import type { AgentEvent, AgentRun, Answer, ApprovalRequest, Outcome, Provider, Readiness, RunOptions } from "./types.ts";
import { changedFiles, changeSummary, createWorkspace, takeSnapshot, type Workspace } from "./workspace.ts";

const names = [
  "Heron", "Swift", "Plover", "Merlin", "Kestrel", "Tern", "Curlew", "Avocet", "Dunlin", "Fulmar", "Lapwing", "Petrel",
  "Sanderling", "Whimbrel", "Gannet", "Kittiwake", "Redshank",
];

export type State = "waiting" | "working" | Outcome;

export interface Agent {
  /** What the person calls it. Unique while Teletraan I is open. */
  name: string;
  /** Unique for good. Also names its folder and branch. */
  id: string;
  provider: string;
  task: string;
  repo: string;
  model?: string;
  /** The coordinator runs other agents for the person. */
  coordinates: boolean;
  /** Whether the coordinator started it, and not the person. */
  onTeam: boolean;
  state: State;
  /** Why it stopped or failed. */
  message?: string;
  workspace?: Workspace;
  sessionId?: string;
}

export interface Pending {
  /** Never used twice, so an answer can't reach a request that the person has not seen. */
  number: number;
  agent: Agent;
  request: ApprovalRequest;
  risks: Risk[];
}

type Finished = Extract<AgentEvent, { type: "finished" }>;

export type RoomEvent =
  | Exclude<AgentEvent, Finished>
  /** "files" is how many files its copy holds changes to. */
  | (Finished & { files?: number })
  /** "by" is the agent that did this, if it wasn't the person. */
  | { type: "launched"; task: string; repo: string; by?: string }
  | { type: "told"; text: string; by?: string }
  | { type: "working"; path: string; branch: string }
  | { type: "asked"; number: number; request: ApprovalRequest; risks: Risk[] };

export type Entry = RoomEvent & { at: string; agent: string; name: string; provider: string };

export interface LaunchOptions {
  provider: string;
  repo: string;
  model?: string;
}

export interface RoomOptions {
  providers: Provider[];
  /** Receives everything that happens, in order. */
  record: (entry: Entry) => void;
  /** Whether a person is there to answer. If not, every request is refused. */
  attended: boolean;
  /** How many agents may work at once. The coordinator doesn't count. */
  maxAgents?: number;
  /** How long one agent may work on one message. Time spent waiting for an answer does not count. */
  maxMinutes?: number;
  /** How many tasks and messages the coordinator may give its agents before the person writes again. */
  maxSteps?: number;
  /** Where the agents' copies go. */
  worktrees?: string;
}

interface Job {
  agent: Agent;
  inbox: string[];
  /** The commit that its copy starts from, if not the person's own last one. */
  from?: string;
  /** Something arrived while it was working, so it goes on afterwards. */
  again?: boolean;
  run?: AgentRun;
  /** Settles when the present run is over and recorded. */
  work?: Promise<void>;
  /** Set when it was told to stop and has not been started since. */
  stopping?: { reason?: string; quiet?: boolean };
  /** The last thing it said. */
  said?: string;
  /** What its copy held at its last report to the coordinator. */
  reported?: string;
  /** What the coordinator gave its agents to do since the person last wrote. */
  steps: number;
}

/** Runs the agents, holds their requests in one queue, and records everything. Knows nothing about screens. */
export class ControlRoom {
  readonly #options: RoomOptions;
  readonly #jobs: Job[] = [];
  readonly #pending = new Map<number, Pending & { resolve: (answer: Answer) => void }>();
  #lastNumber = 0;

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

  /** Which tools are installed and signed in. Looks again each time, because the person can sign in at any moment. */
  tools(): Promise<{ provider: Provider; readiness: Readiness }[]> {
    return Promise.all(this.#options.providers.map(async (provider) => ({ provider, readiness: await provider.check() })));
  }

  get coordinator(): Agent | undefined {
    return this.agents.find((agent) => agent.coordinates);
  }

  /** Gives the coordinator a goal, or another message. The first one starts it. */
  direct(text: string, options: LaunchOptions): Agent {
    if (!this.coordinator) return this.#add(text, { ...options, coordinates: true }).agent;
    this.tell(this.coordinator, text);
    return this.coordinator;
  }

  /** Starts an agent on a task, or lines it up when enough are working already. */
  launch(task: string, options: LaunchOptions): Agent {
    return this.#add(task, options).agent;
  }

  /** Sends an agent another message. It gets the message when it finishes what it is doing. */
  tell(agent: Agent, text: string): void {
    const job = this.#job(agent);
    job.steps = 0;
    this.#tell(job, text);
    this.#queue(job);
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
    pending.resolve(answer);
    return "answered";
  }

  /** Stops an agent. Stopping the coordinator also stops the agents it started. */
  async stop(agent: Agent): Promise<void> {
    const team = agent.coordinates ? this.#jobs.filter((job) => job.agent.onTeam) : [];
    await Promise.all([this.#job(agent), ...team].map((job) => this.#stop(job)));
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.#jobs.map((job) => this.#stop(job)));
  }

  /** Files that more than one agent has changed in its copy of the same repo. The coordinator sorts out its own agents. */
  async clashes(): Promise<{ file: string; names: string[] }[]> {
    const agents = this.agents.filter((agent) => !agent.onTeam);
    const changed = await Promise.all(agents.map((agent) => (agent.workspace ? changedFiles(agent.workspace).catch(() => []) : [])));
    const byFile = new Map<string, { file: string; names: string[] }>();
    agents.forEach(({ name, workspace }, index) => {
      for (const file of changed[index]!) {
        const key = `${workspace!.commonDir}\0${file}`;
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

  #add(task: string, { provider, repo, model, coordinates = false, by, from }: LaunchOptions & { coordinates?: boolean; by?: string; from?: string }): Job {
    this.#provider(provider);
    const count = this.agents.filter((agent) => !agent.coordinates).length;
    const name = coordinates ? "Teletraan" : names[count % names.length]! + (count < names.length ? "" : Math.floor(count / names.length) + 1);
    const id = `${name.toLowerCase()}-${randomBytes(4).toString("hex")}`;
    const agent: Agent = { name, id, provider, task, repo, model, coordinates, onTeam: by !== undefined, state: "waiting" };
    const job: Job = { agent, from, inbox: [], steps: 0 };
    this.#jobs.push(job);
    this.#record(job, { type: "launched", task, repo, by });
    this.#fill();
    return job;
  }

  #tell(job: Job, text: string, by?: string): void {
    job.inbox.push(text);
    this.#record(job, { type: "told", text, by });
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
    if (event.type === "text") job.said = event.text;
    if (event.type === "finished") {
      agent.state = event.outcome;
      agent.message = event.message;
    }
    this.#options.record({ at: new Date().toISOString(), agent: agent.id, name: agent.name, provider: agent.provider, ...event });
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
      agent.workspace ??= await createWorkspace(agent.repo, agent.id, this.#options.worktrees, job.from);
      const { path, branch, commonDir } = agent.workspace;
      this.#record(job, { type: "working", path, branch });
      const role = agent.coordinates ? await this.#lead(job) : { instructions: forAgent };
      if (!job.stopping) {
        job.run = this.#provider(agent.provider).start({
          prompt: [...(agent.sessionId ? [] : [agent.task]), ...job.inbox.splice(0)].join("\n\n"),
          resume: agent.sessionId,
          ...role,
          cwd: path,
          readOnly: [commonDir],
          model: agent.model,
          approve: (request, signal) => this.#ask(job, request, signal),
          onEvent: (event) => (event.type === "finished" ? (end = event) : this.#record(job, event)),
        });
        clock = this.#limit(job);
        await job.run.done;
      }
    } catch (error) {
      end = { type: "finished", outcome: "failed", message: error instanceof Error ? error.message : String(error) };
    }
    clearInterval(clock);
    job.run = undefined;
    end.message ??= job.stopping?.reason;
    const files = agent.workspace && (await changedFiles(agent.workspace).catch(() => undefined))?.length;
    const changes = agent.onTeam ? await this.#changes(job) : undefined;
    this.#record(job, { ...end, files });
    if (job.again) agent.state = "waiting";
    else if (agent.onTeam && !job.stopping?.quiet) this.#report(job, end, changes);
    this.#fill();
  }

  /** What makes an agent the coordinator. */
  async #lead(job: Job): Promise<Pick<RunOptions, "instructions" | "tools">> {
    const ready = (await this.tools()).filter(({ readiness }) => readiness.state === "ready").map(({ provider }) => provider.id);
    return { instructions: forCoordinator(ready), tools: teamTools(this.#team(job), this.#options.providers.map(({ id }) => id)) };
  }

  #team(lead: Job): Team {
    const find = (name: string): Job => {
      const job = this.#jobs.find(({ agent }) => agent.onTeam && agent.name.toLowerCase() === name.toLowerCase());
      if (!job) throw new Error(`You have no agent called ${name}.`);
      return job;
    };
    // Without this, a coordinator that goes in circles could spend the person's whole plan.
    const count = () => {
      const most = this.#options.maxSteps ?? 20;
      if (++lead.steps > most) throw new Error(`You gave your agents ${most} tasks since the person last wrote. Tell the person what is done and what is left, and let them decide.`);
    };
    return {
      start: async (task, tool = lead.agent.provider) => {
        const { state } = await this.#provider(tool).check();
        if (state !== "ready") throw new Error(`${tool} can't be used now: ${state}.`);
        count();
        const { repo, workspace, name } = lead.agent;
        const { agent } = this.#add(task, { provider: tool, repo, by: name, from: await takeSnapshot(workspace!) });
        return `${agent.name} ${agent.state === "working" ? "is working on it" : "starts when another agent is finished"}.`;
      },
      message: async (name, text) => {
        const job = find(name);
        count();
        this.#tell(job, text, lead.agent.name);
        this.#queue(job);
        return `${job.agent.name} ${job.again ? "reads it when it finishes what it is doing" : "is working on it"}.`;
      },
      stop: async (name) => {
        const job = find(name);
        await this.#stop(job, `${lead.agent.name} stopped it.`, true);
        return `${job.agent.name} was stopped.`;
      },
    };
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
    const busy = this.agents.filter((agent) => agent.onTeam && (agent.state === "working" || agent.state === "waiting")).map((agent) => agent.name);
    job.reported = changes?.now;
    this.#tell(lead, report({ name: job.agent.name, outcome, message, said: job.said, changes, busy }), job.agent.name);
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
    if (!this.#options.attended) return Promise.resolve({ allow: false, reason: "Nobody is here to approve this." });
    return new Promise((resolve) => {
      const number = ++this.#lastNumber;
      const found = risks(request);
      this.#pending.set(number, { number, agent: job.agent, request, risks: found, resolve });
      signal.addEventListener("abort", () => this.answer(number, { allow: false }), { once: true });
      this.#record(job, { type: "asked", number, request, risks: found });
    });
  }
}
