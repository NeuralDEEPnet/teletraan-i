import { randomBytes } from "node:crypto";
import { risks, type Risk } from "./risk.ts";
import type { AgentEvent, AgentRun, Answer, ApprovalRequest, Outcome, Provider, Readiness } from "./types.ts";
import { changedFiles, createWorkspace, type Workspace } from "./workspace.ts";

const names = [
  "Heron", "Swift", "Plover", "Merlin", "Kestrel", "Tern", "Curlew", "Avocet", "Dunlin", "Fulmar", "Lapwing", "Petrel",
  "Sanderling", "Whimbrel", "Gannet", "Kittiwake", "Redshank",
];

const instructions = `You are one of several agents run by Teletraan I. You work in your own copy of a Git repository, and a person is in charge.
- Change files in this folder freely. Leave your changes uncommitted: Git's data is read-only here, and the person decides what to keep.
- The network and everything outside this folder need the person's approval. Ask only when the task needs it, and say why in one short sentence.
- If this folder has an AGENTS.md or CLAUDE.md, read it before you start. It holds the project's own rules.`;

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

export type RoomEvent =
  | AgentEvent
  | { type: "launched"; task: string; repo: string }
  | { type: "told"; text: string }
  | { type: "working"; path: string; branch: string }
  | { type: "asked"; number: number; request: ApprovalRequest; risks: Risk[] };

export type Entry = RoomEvent & { at: string; agent: string; name: string; provider: string };

export interface RoomOptions {
  providers: Provider[];
  /** Receives everything that happens, in order. */
  record: (entry: Entry) => void;
  /** Whether a person is there to answer. If not, every request is refused. */
  attended: boolean;
  maxAgents?: number;
  /** How long one agent may work on one message. Time spent waiting for an answer does not count. */
  maxMinutes?: number;
  /** Where the agents' copies go. */
  worktrees?: string;
}

interface Job {
  agent: Agent;
  inbox: string[];
  run?: AgentRun;
  stopping?: { reason?: string };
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

  /** Starts an agent on a task, or lines it up when enough are working already. */
  launch(task: string, { provider, repo, model }: { provider: string; repo: string; model?: string }): Agent {
    this.#provider(provider);
    const count = this.#jobs.length;
    const name = names[count % names.length]! + (count < names.length ? "" : Math.floor(count / names.length) + 1);
    const id = `${name.toLowerCase()}-${randomBytes(4).toString("hex")}`;
    const job: Job = { agent: { name, id, provider, task, repo, model, state: "waiting" }, inbox: [] };
    this.#jobs.push(job);
    this.#record(job, { type: "launched", task, repo });
    this.#fill();
    return job.agent;
  }

  /** Sends an agent another message. It gets the message when it finishes what it is doing. */
  tell(agent: Agent, text: string): void {
    const job = this.#job(agent);
    job.inbox.push(text);
    this.#record(job, { type: "told", text });
    if (agent.state !== "working") agent.state = "waiting";
    this.#fill();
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

  async stop(agent: Agent, reason?: string): Promise<void> {
    const job = this.#job(agent);
    if (agent.state !== "waiting" && agent.state !== "working") return;
    job.inbox.length = 0;
    job.stopping = { reason };
    if (job.run) await job.run.stop();
    else if (agent.state === "waiting") this.#record(job, { type: "finished", outcome: "stopped" });
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.agents.map((agent) => this.stop(agent)));
  }

  /** Files that more than one agent has changed in its copy of the same repo. */
  async clashes(): Promise<{ file: string; names: string[] }[]> {
    const changed = await Promise.all(this.agents.map((agent) => (agent.workspace ? changedFiles(agent.workspace).catch(() => []) : [])));
    const byFile = new Map<string, { file: string; names: string[] }>();
    this.agents.forEach(({ name, workspace }, index) => {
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

  #record(job: Job, event: RoomEvent): void {
    const { agent } = job;
    if (event.type === "started") agent.sessionId = event.sessionId;
    if (event.type === "finished") {
      event = { ...event, message: event.message ?? job.stopping?.reason };
      agent.state = event.outcome;
      agent.message = event.message;
    }
    this.#options.record({ at: new Date().toISOString(), agent: agent.id, name: agent.name, provider: agent.provider, ...event });
  }

  /** Starts waiting agents while there is room. */
  #fill(): void {
    const free = (this.#options.maxAgents ?? 4) - this.#jobs.filter((job) => job.agent.state === "working").length;
    for (const job of this.#jobs.filter((job) => job.agent.state === "waiting").slice(0, Math.max(free, 0))) void this.#work(job);
  }

  async #work(job: Job): Promise<void> {
    const { agent } = job;
    agent.state = "working";
    job.stopping = undefined;
    let clock: NodeJS.Timeout | undefined;
    try {
      agent.workspace ??= await createWorkspace(agent.repo, agent.id, this.#options.worktrees);
      const { path, branch, commonDir } = agent.workspace;
      this.#record(job, { type: "working", path, branch });
      if (job.stopping) return this.#record(job, { type: "finished", outcome: "stopped" });
      job.run = this.#provider(agent.provider).start({
        prompt: [...(agent.sessionId ? [] : [agent.task]), ...job.inbox.splice(0)].join("\n\n"),
        resume: agent.sessionId,
        instructions,
        cwd: path,
        readOnly: [commonDir],
        model: agent.model,
        approve: (request, signal) => this.#ask(job, request, signal),
        onEvent: (event) => this.#record(job, event),
      });
      clock = this.#limit(agent);
      await job.run.done;
    } catch (error) {
      this.#record(job, { type: "finished", outcome: "failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      clearInterval(clock);
      job.run = undefined;
      if (job.inbox.length > 0) agent.state = "waiting";
      this.#fill();
    }
  }

  /** Stops an agent that works for too long. */
  #limit(agent: Agent): NodeJS.Timeout {
    const minutes = this.#options.maxMinutes ?? 60;
    let seconds = 0;
    const clock = setInterval(() => {
      if (this.pending.some((pending) => pending.agent === agent) || ++seconds < minutes * 60) return;
      clearInterval(clock);
      void this.stop(agent, `It reached the limit of ${minutes} minutes.`);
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
