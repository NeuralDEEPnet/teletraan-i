import { spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { clean } from "../console.ts";
import { leftOf } from "../plan.ts";
import { canMakeSandbox, providers, sandboxStep } from "../room.ts";
import { commandFor } from "../which.ts";
import type { ToolCalls, ToolsView, ToolView } from "./view.ts";

export interface Toolbox {
  view(): ToolsView;
  calls: ToolCalls;
  /** Looks again which tools can be used. */
  look(): Promise<void>;
  /** Asks the tools how much is left of the person's plans, if that was more than a minute ago. */
  measure(): Promise<void>;
  /** Where a person signs in to a tool, if its program gave a link. */
  signInPage(tool: string): string | undefined;
  /** Ends every sign-in that was not finished. */
  close(): void;
}

/** Shows which tools can be used, and helps the person sign in to them. All windows share one. */
export function openToolbox(onChange: () => void): Toolbox {
  let tools: ToolView[] = providers.map(({ id, name }) => ({ id, name, state: "looking" }));
  let missingStep: string | undefined;
  let measuredAt = 0;
  const signIns = new Map<string, { child: ChildProcess; link?: string }>();

  const toolOf = (id: string) => tools.find((tool) => tool.id === id);

  async function look(): Promise<void> {
    tools = await Promise.all(providers.map(async (provider) => {
      const { state, detail } = await provider.check();
      return { id: provider.id, name: provider.name, state, detail: detail && clean(detail), left: state === "ready" ? toolOf(provider.id)?.left : undefined };
    }));
    missingStep = (await canMakeSandbox()) ? undefined : sandboxStep;
    onChange();
    void measure();
  }

  async function measure(): Promise<void> {
    if (Date.now() - measuredAt < 60_000 || !tools.some(({ state }) => state === "ready")) return;
    measuredAt = Date.now();
    await Promise.all(providers.map(async ({ id, limits }) => {
      if (toolOf(id)?.state !== "ready" || !limits) return;
      const left = leftOf(await limits());
      const tool = toolOf(id);
      if (tool) tool.left = left && { ...left, about: clean(left.about) };
    }));
    onChange();
  }

  /** Starts the provider's own program, which opens the person's browser. The sign-in stays between those two. */
  function signIn(id: string): void {
    const provider = providers.find((provider) => provider.id === id);
    if (!provider || signIns.has(id)) return;
    const [program, ...args] = commandFor(id);
    const child = spawn(program, [...args, ...provider.signIn], { cwd: homedir(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const entry: { child: ChildProcess; link?: string } = { child };
    signIns.set(id, entry);
    let said = "";
    const listen = (chunk: Buffer) => {
      said += chunk;
      entry.link = said.match(/https:\/\/\S+/)?.[0];
      onChange();
    };
    child.stdout.on("data", listen);
    child.stderr.on("data", listen);
    const end = () => {
      signIns.delete(id);
      measuredAt = 0;
      onChange();
      void look();
    };
    // Not "close": a browser that this program had to start keeps the output open.
    child.once("exit", end).once("error", end);
    onChange();
  }

  return {
    view: () => ({ tools: tools.map((tool) => ({ ...tool, signingIn: signIns.has(tool.id) })), missingStep }),
    calls: {
      signIn,
      // Only this one program, because the person's browser can be among those it started.
      cancelSignIn: (id) => void signIns.get(id)?.child.kill(),
    },
    look,
    measure,
    signInPage: (id) => signIns.get(id)?.link,
    close: () => signIns.forEach(({ child }) => child.kill()),
  };
}
