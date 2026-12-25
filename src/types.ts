import type { ZodRawShape } from "zod";

/** What every provider plug-in reports, whatever tool it drives. */
export type AgentEvent =
  | { type: "started"; sessionId: string }
  | { type: "text"; text: string }
  /** "helper" is set when a helper of the agent did this, and says which one. */
  | { type: "tool"; tool: string; detail: string; helper?: string }
  /** The agent has a helper of its own, a subagent, or that one is done. */
  | ({ type: "helper" } & Helper)
  /** Something the person should know about how this agent runs. */
  | { type: "notice"; text: string }
  | { type: "approval"; request: ApprovalRequest; answer: Answer }
  | { type: "finished"; outcome: Outcome; message?: string; usedUp?: UsedUp };

/** The person's plan with a tool has nothing left. */
export interface UsedUp {
  /** When there is more, as an ISO time, if the tool said so. */
  until?: string;
}

/** A subagent that an agent gave a part of its work to. The id is the provider's. */
export interface Helper {
  id: string;
  /** What it is for, in the agent's own words. */
  task: string;
  state: "working" | "finished" | "failed" | "stopped";
}

export type Outcome = "completed" | "stopped" | "failed";

/**
 * The agent is told the reason for a no. A yes can count every time that the same command comes up. A command that
 * Teletraan I itself wrote needs no person. With `isAbsent`, nobody was there to say no, so another job can ask again.
 */
export type Answer = { allow: true; as?: "every time" | "our own" } | { allow: false; reason?: string; isAbsent?: true };

export interface ApprovalRequest {
  /** "command", "file change", "copy of your files", or the name of another tool. */
  action: string;
  /** Exactly what would run or change. */
  detail: string;
  /** The agent's own words, which may be wrong. */
  reason?: string;
  cwd: string;
}

export type Approver = (request: ApprovalRequest, signal: AbortSignal) => Promise<Answer>;

/** Something Teletraan I does for an agent. It runs without asking the person, so it must not reach anything new, or it asks by itself. */
export interface HostTool {
  name: string;
  description: string;
  input: ZodRawShape;
  /** Whether it can answer with a picture. */
  isVisual?: boolean;
  run(input: any): Promise<string | Shown>;
}

/** An answer with something to look at. */
export interface Shown {
  text: string;
  /** A JPEG. */
  picture: Buffer;
}

/** What sandboxed commands need besides the copy, above all to get packages. */
export interface Packages {
  /** Where they may keep what they download, and what tools build for the next time. Next to the copy, so that it doesn't count as a change. */
  folder: string;
  /** Where Teletraan I writes down what it hands to a sandbox. Commands can't change it. */
  notes: string;
  /** What lets them download packages, and nothing else. */
  gate?: {
    /** A proxy on this computer. */
    port: number;
    /** A file with the certificate authorities that they should trust. */
    certificates: string;
    /** Settings for newer versions of Yarn, which don't look for a proxy where all others do. It finds them by itself. */
    yarn: string;
  };
}

export interface RunOptions {
  prompt: string;
  /** Carries on with this earlier session. */
  resume?: string;
  /** Added to the provider's own instructions. */
  instructions?: string;
  /** The agent's own copy. It can change anything in here without asking. The folder around it is ours, and no agent can write there. */
  cwd: string;
  /** The person's own folder, which the copy was made of. Closed, also where it is outside of their home folder. */
  origin?: string;
  /** What stays out of the copy, such as files with keys. The person was told that no agent gets it, so it is closed also where programs are. */
  kept?: string[];
  /** Paths outside the copy that its commands may read, but never change. */
  readOnly: string[];
  tools?: HostTool[];
  /** Not where commands ask first, because they then run without a sandbox. */
  packages?: Packages;
  approve: Approver;
  onEvent: (event: AgentEvent) => void;
  model?: string;
  /** Path to the provider's own installed tool. */
  executable?: string;
  env?: NodeJS.ProcessEnv;
}

export interface AgentRun {
  /** Resolves once the provider's process has ended or been closed. Never rejects. */
  done: Promise<Outcome>;
  stop(): Promise<void>;
}

/** Whether a provider's own program can be used right now. */
export interface Readiness {
  state: "ready" | "signed out" | "not in this plan" | "not installed";
  /** What kind of account it uses, or what went wrong. */
  detail?: string;
  /** What it can still use if somebody names one of these as the model, although it is not ready for any other job. */
  byName?: string[];
}

/** One of the limits of the person's plan with a tool. */
export interface Limit {
  /** How long it counts before it starts again. */
  minutes: number;
  /** How much of it is used, from 0 to 1. */
  used: number;
  /** When it starts again, as an ISO time. */
  until?: string;
}

export interface Provider {
  id: string;
  /** What people call it. */
  name: string;
  /** The command that starts it, if that is not the id. */
  program?: string;
  /** What the coordinator must know before it gives this tool a task. */
  about?: string;
  /**
   * Set when its commands don't run in a sandbox that we can check, on any computer. "ask": each one needs a yes first.
   * "elsewhere": they run in its maker's cloud, and reach nothing here.
   */
  commands?: "ask" | "elsewhere";
  /** Set when it can work for the coordinator, but can't be it. */
  helperOnly?: true;
  /** Set when others go first, wherever Teletraan I chooses a tool by itself. */
  isLast?: true;
  /** Where the person gets the provider's own program. */
  website: string;
  /** The maker's own installer, as one line for the shell of each system. */
  installer?: { posix: string; windows: string };
  /** What to pass to that program to sign in. The sign-in itself never passes through Teletraan I. */
  signIn: string[];
  /** Our own command that sets it up, for one without a sign-in. */
  setUp?: string;
  check(env?: NodeJS.ProcessEnv): Promise<Readiness>;
  /** Whether each command asks first, because the tool can't hold commands in a sandbox on this computer. If it doesn't say, it can. */
  asksFirst?(env?: NodeJS.ProcessEnv): Promise<boolean>;
  /** Set when it can only look at files with commands. Where each of those asks first, it gets tools of ours for that. */
  looksWithCommands?: true;
  /** Whether its sandbox lets commands download packages on this computer. If it doesn't say, it does. */
  canDownload?: boolean;
  /** Asks the provider's program how much of the person's plan is used. That costs nothing. Fails or gives nothing when it doesn't say. */
  limits?(env?: NodeJS.ProcessEnv): Promise<Limit[]>;
  start(options: RunOptions): AgentRun;
}

/** Asks the approver, and treats any failure to answer as a no. */
export async function ask(options: Pick<RunOptions, "approve" | "onEvent">, request: ApprovalRequest, signal: AbortSignal): Promise<Answer> {
  let answer: Answer = { allow: false };
  try {
    if (!signal.aborted) answer = await options.approve(request, signal);
    if (signal.aborted) answer = { allow: false };
  } catch {
    answer = { allow: false };
  }
  options.onEvent({ type: "approval", request, answer });
  return answer;
}
