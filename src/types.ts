import type { ZodRawShape } from "zod";

/** What every provider plug-in reports, whatever tool it drives. */
export type AgentEvent =
  | { type: "started"; sessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; tool: string; detail: string }
  /** Something the person should know about how this agent runs. */
  | { type: "notice"; text: string }
  | { type: "approval"; request: ApprovalRequest; answer: Answer }
  | { type: "finished"; outcome: Outcome; message?: string };

export type Outcome = "completed" | "stopped" | "failed";

/** The agent is told the reason for a no. */
export type Answer = { allow: true } | { allow: false; reason?: string };

export interface ApprovalRequest {
  /** "command", "file change", or the name of another tool. */
  action: string;
  /** Exactly what would run or change. */
  detail: string;
  /** The agent's own words, which may be wrong. */
  reason?: string;
  cwd: string;
}

export type Approver = (request: ApprovalRequest, signal: AbortSignal) => Promise<Answer>;

/** Something Teletraan I does for an agent. It runs without asking the person, so it must not reach anything new. */
export interface HostTool {
  name: string;
  description: string;
  input: ZodRawShape;
  run(input: any): Promise<string>;
}

export interface RunOptions {
  prompt: string;
  /** Carries on with this earlier session. */
  resume?: string;
  /** Added to the provider's own instructions. */
  instructions?: string;
  /** The agent's own copy. It can change anything in here without asking. */
  cwd: string;
  /** Paths outside the copy that its commands may read, but never change. */
  readOnly: string[];
  tools?: HostTool[];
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
}

export interface Provider {
  id: string;
  /** What people call it. */
  name: string;
  /** The command that starts it, if that is not the id. */
  program?: string;
  /** What the coordinator must know before it gives this tool a task. */
  about?: string;
  /** Set when it can work for the coordinator, but can't be it. */
  helperOnly?: true;
  /** Where the person gets the provider's own program. */
  website: string;
  /** What to pass to that program to sign in. The sign-in itself never passes through Teletraan I. */
  signIn: string[];
  check(env?: NodeJS.ProcessEnv): Promise<Readiness>;
  start(options: RunOptions): AgentRun;
}

/** Asks the approver, and treats any failure to answer as a no. */
export async function ask(options: RunOptions, request: ApprovalRequest, signal: AbortSignal): Promise<Answer> {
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
