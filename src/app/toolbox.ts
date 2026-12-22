import { spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { clean } from "../console.ts";
import { canMakeSandbox, providers, sandboxStep } from "../room.ts";
import { commandFor } from "../which.ts";
import type { ToolCalls, ToolsView, ToolView } from "./view.ts";

export interface Toolbox {
  view(): ToolsView;
  calls: ToolCalls;
  /** Looks again which tools can be used. */
  look(): Promise<void>;
  /** Where a person signs in to a tool, if its program gave a link. */
  signInPage(tool: string): string | undefined;
  /** Ends every sign-in that was not finished. */
  close(): void;
}

/** Shows which tools can be used, and helps the person sign in to them. All windows share one. */
export function openToolbox(onChange: () => void): Toolbox {
  let tools: ToolView[] = providers.map(({ id, name, helperOnly }) => ({ id, name, helperOnly, state: "looking" }));
  let missingStep: string | undefined;
  const signIns = new Map<string, { child: ChildProcess; link?: string }>();

  async function look(): Promise<void> {
    tools = await Promise.all(providers.map(async (provider) => {
      const { state, detail } = await provider.check();
      return { id: provider.id, name: provider.name, helperOnly: provider.helperOnly, state, detail: detail && clean(detail) };
    }));
    missingStep = (await canMakeSandbox()) ? undefined : sandboxStep;
    onChange();
  }

  /** Starts the provider's own program, which opens the person's browser. The sign-in stays between those two. */
  function signIn(id: string): void {
    const provider = providers.find((provider) => provider.id === id);
    if (!provider || signIns.has(id)) return;
    const [program, ...args] = commandFor(provider.program ?? id);
    const child = spawn(program, [...args, ...provider.signIn], { cwd: homedir(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const entry: { child: ChildProcess; link?: string } = { child };
    signIns.set(id, entry);
    let said = "";
    const listen = (chunk: Buffer) => {
      said += chunk;
      // The last one, because some programs show their terms first.
      entry.link = said.match(/https:\/\/\S+/g)?.at(-1);
      onChange();
    };
    child.stdout.on("data", listen);
    child.stderr.on("data", listen);
    const end = () => {
      signIns.delete(id);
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
    signInPage: (id) => signIns.get(id)?.link,
    close: () => signIns.forEach(({ child }) => child.kill()),
  };
}
