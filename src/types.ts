/** What every provider plug-in reports, whatever tool it drives. */
export type AgentEvent =
  | { type: "started"; sessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; detail: string }
  | { type: "approval"; request: ApprovalRequest; decision: Decision }
  | { type: "finished"; outcome: Outcome; message?: string };

export type Outcome = "completed" | "stopped" | "failed";
export type Decision = "allow" | "deny";

export interface ApprovalRequest {
  provider: string;
  /** Short label such as "Bash" or "command". */
  action: string;
  /** Exactly what would run or change. */
  detail: string;
  cwd: string;
}

export type Approver = (request: ApprovalRequest, signal: AbortSignal) => Promise<Decision>;

export interface RunOptions {
  prompt: string;
  cwd: string;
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

export interface Provider {
  id: string;
  start(options: RunOptions): AgentRun;
}

/** Asks the approver, and treats any failure to answer as a denial. */
export async function decide(
  options: RunOptions,
  request: ApprovalRequest,
  signal: AbortSignal,
): Promise<Decision> {
  let decision: Decision = "deny";
  try {
    if (!signal.aborted && (await options.approve(request, signal)) === "allow" && !signal.aborted) {
      decision = "allow";
    }
  } catch {
    // Fail closed.
  }
  options.onEvent({ type: "approval", request, decision });
  return decision;
}
