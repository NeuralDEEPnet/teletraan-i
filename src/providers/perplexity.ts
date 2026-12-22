import { createInterface } from "node:readline";
import { endTree, launch, outputOf } from "../process.ts";
import { agentEnv, pathOf } from "../reach.ts";
import { ask, type AgentRun, type Outcome, type Provider, type Readiness, type RunOptions } from "../types.ts";
import { commandFor } from "../which.ts";

const instructions = `You do research for Teletraan I, which runs several agents for a person. You can't see the person's files or computer, only what this task says. Answer in full, say how sure you are, and cite your sources.`;

const ownEnv = (env = process.env) => agentEnv(env, /^(PERPLEXITY|PPLX)_/);

/**
 * Drives the user's own Perplexity CLI, which runs on a Pro or Max plan. The agent works in Perplexity's cloud,
 * so it can't reach this computer. Sign-in stays inside Perplexity's program.
 */
export const perplexity: Provider = {
  id: "perplexity",
  name: "Perplexity",
  website: "https://github.com/perplexityai/perplexity",
  signIn: ["login", "--account-only"],
  about: "web research with sources. It can't see the repository, so put what it needs in the task. The person must approve each use, because it can cost credits",

  async check(from): Promise<Readiness> {
    const env = ownEnv(from);
    try {
      const { text } = await outputOf([...commandFor("perplexity", pathOf(env)), "--json", "account", "status"], env);
      const { signed_in: signedIn, capabilities } = JSON.parse(text);
      if (!signedIn) return { state: "signed out" };
      if (!capabilities.computer.allowed) return { state: "not in this plan" };
      return { state: "ready", detail: capabilities.plan ? `${asName(capabilities.plan)} plan` : "signed in" };
    } catch (error) {
      return { state: "not installed", detail: (error as Error).message };
    }
  },

  start(options: RunOptions): AgentRun {
    const env = ownEnv(options.env);
    const abort = new AbortController();
    let child: ReturnType<typeof launch> | undefined;
    let sessionId: string | undefined;
    let stopping = false;
    const command = () => commandFor(options.executable ?? "perplexity", pathOf(env));

    const work = async (): Promise<{ outcome: Outcome; message?: string }> => {
      if (options.tools?.length) return { outcome: "failed", message: "Perplexity can work for the coordinator, but can't be the coordinator. Start Teletraan I with --tool claude or --tool codex." };
      const answer = await ask(options, {
        action: "Perplexity search",
        detail: options.prompt,
        reason: "This leaves your computer, and uses your Perplexity plan or credits.",
        cwd: options.cwd,
      }, abort.signal);
      if (!answer.allow) return { outcome: "failed", message: `This was not sent to Perplexity. ${answer.reason ?? "The person said no."}` };

      const [program, ...first] = command();
      const place = options.resume ? ["--resume", options.resume] : ["--device", "cloud", "--no-project", ...(options.model ? ["--model", options.model] : [])];
      // What it asks for on the way is refused. That could be the use of the person's own mail or files.
      const args = [...first, "computer", "exec", "--json", "--usage", "--on-interaction", "deny", "--no-save-assets", ...place, "-"];
      const running = (child = launch(program!, args, options.cwd, env));
      running.stdin.on("error", () => {});
      running.stdin.end(options.resume ? options.prompt : `${instructions}\n\n${options.prompt}`);

      let errors = "";
      running.stderr.on("data", (chunk) => (errors = (errors + chunk).slice(-2000)));
      const ended = new Promise<void>((resolve) => running.once("error", (error) => resolve(void (errors = error.message))).once("close", () => resolve()));

      const said: string[] = [];
      const sources: string[] = [];
      let result: { outcome: Outcome; message?: string } | undefined;
      let asksBack = false;
      for await (const line of createInterface({ input: running.stdout })) {
        let event: any;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        const { type, item } = event;
        if (type === "session.started") {
          options.onEvent({ type: "started", sessionId: (sessionId = event.thread_id as string) });
          options.onEvent({ type: "notice", text: `Perplexity works on this in its own cloud: ${event.web_url}` });
          if (stopping) void halt();
        } else if (type === "item.started" && item.kind === "step") {
          options.onEvent({ type: "tool", tool: item.tool_name ?? "step", detail: item.title });
        } else if (type === "item.completed" && item.kind === "answer_markdown") {
          said.push(item.markdown);
        } else if (type === "item.completed" && item.kind === "sources") {
          sources.push(...item.sources.map(({ number, title, url }: any) => `[${number}] ${title} ${url}`));
        } else if (type === "interaction.requested") {
          options.onEvent({ type: "notice", text: `Perplexity asked for something, which was refused: ${event.title}` });
        } else if (type === "turn.awaiting_reply") {
          asksBack = true;
        } else if (type === "turn.usage" && event.turn_credits !== null) {
          options.onEvent({ type: "notice", text: `This used about ${event.turn_credits} Perplexity credits.` });
        } else if (type === "turn.completed") {
          result = { outcome: "completed" };
        } else if (type === "turn.cancelled") {
          result = { outcome: "stopped" };
        } else if (type === "turn.failed") {
          result = { outcome: "failed", message: event.error?.message ?? "Perplexity could not finish this." };
        } else if (type === "error") {
          // An answer that ends in a question also arrives as an error. The person can reply with another message.
          result = asksBack && event.code === "interaction_required"
            ? { outcome: "completed" }
            : { outcome: "failed", message: event.code === "sign_in_required" ? "Perplexity is not signed in. To sign in, type: /login perplexity" : event.error };
        }
      }
      await ended;
      if (said.length > 0) options.onEvent({ type: "text", text: [said.join("\n\n"), sources.length > 0 && `Sources:\n${sources.join("\n")}`].filter(Boolean).join("\n\n") });
      return result ?? { outcome: "failed", message: errors.trim() || "Perplexity ended early." };
    };

    /** Ending the program is not enough. The agent would work on in Perplexity's cloud, and use credits. */
    const halt = async () => {
      if (!sessionId) return;
      const { ok, text } = await outputOf([...command(), "computer", "session", "stop", sessionId, "--yes"], env);
      if (!ok) options.onEvent({ type: "notice", text: `Perplexity may still be working on this. It said: ${text}` });
    };

    const done = work()
      .catch((error: Error) => ({ outcome: "failed" as Outcome, message: error.message }))
      .then(async ({ outcome, message }) => {
        if (child) await endTree(child);
        const result = stopping ? "stopped" : outcome;
        options.onEvent({ type: "finished", outcome: result, message: stopping ? undefined : message });
        return result;
      });

    return {
      done,
      async stop() {
        stopping = true;
        abort.abort();
        // Without a session yet, the signal tells the program to call it off itself.
        child?.kill("SIGINT");
        await Promise.all([halt(), child && endTree(child)]);
        await done;
      },
    };
  },
};

const asName = (plan: unknown): string => (typeof plan === "string" ? plan : ((plan as any)?.name ?? "paid"));
