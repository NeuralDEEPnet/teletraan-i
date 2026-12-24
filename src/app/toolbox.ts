import { spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { github } from "../builds.ts";
import { aboutAsking, clean } from "../console.ts";
import { lookAt } from "../core.ts";
import { askWhatIsLeft } from "../plan.ts";
import type { Pool } from "../pool/pool.ts";
import { adviceOn, beforeYouConnect, changePool, placeOf, privacyOf, standingOf } from "../pool/words.ts";
import { canMakeSandbox, pool as ownPool, providers, sandboxStep } from "../room.ts";
import { commandFor, installWith } from "../which.ts";
import type { PoolRow, ToolCalls, ToolsView, ToolView } from "./view.ts";

export interface Toolbox {
  view(): ToolsView;
  calls: ToolCalls;
  /** Looks again which tools can be used. */
  look(): Promise<void>;
  /** Asks the tools how much is left of the person's plans, if that was more than a minute ago. */
  measure(): Promise<void>;
  /** Where a person signs in to a tool, if its program gave a link. */
  signInPage(tool: string): string | undefined;
  /** Where a person gets a key for a service of the free pool, or reads its terms. */
  poolPage(about: "key" | "terms", id: string): string | undefined;
  /** Ends every sign-in that was not finished. */
  close(): void;
}

/** Shows which tools can be used, and helps the person sign in to them. All windows share one. */
export function openToolbox(onChange: () => void, pool: Pool = ownPool): Toolbox {
  let tools: ToolView[] = providers.map(({ id, name, commands, helperOnly, isLast, setUp }) => ({ id, name, commands, helperOnly, isLast, setUp, state: "looking" }));
  let inPool: PoolRow[] | undefined;
  let poolAdvice: string | undefined;
  const pages = new Map<string, Record<"key" | "terms", string | undefined>>();
  let missingStep: string | undefined;
  let measuredAt = 0;
  const signIns = new Map<string, { child: ChildProcess; link?: string; code?: string }>();
  /** The last thing that each installer said. */
  const installs = new Map<string, string>();

  const toolOf = (id: string) => tools.find((tool) => tool.id === id);

  async function look(): Promise<void> {
    tools = (await lookAt(providers)).map(({ provider: { id, name, commands, helperOnly, isLast, setUp, installer, canDownload }, readiness: { state, detail, byName }, asksFirst }) => {
      const installLine = state === "not installed" && installer ? installWith(installer).line : undefined;
      return { id, name, commands, helperOnly, isLast, setUp, state, byName, asksFirst, canDownload, installLine, detail: detail && clean(detail), left: state === "ready" ? toolOf(id)?.left : undefined };
    });
    missingStep = (await canMakeSandbox()) ? undefined : sandboxStep;
    onChange();
    void measure();
  }

  async function measure(): Promise<void> {
    if (Date.now() - measuredAt < 60_000 || !tools.some(({ state }) => state === "ready")) return;
    measuredAt = Date.now();
    await Promise.all(providers.map(async (provider) => {
      if (toolOf(provider.id)?.state !== "ready") return;
      const left = await askWhatIsLeft(provider);
      const tool = toolOf(provider.id);
      if (tool) tool.left = left && { ...left, about: clean(left.about) };
    }));
    onChange();
  }

  async function lookAtPool(): Promise<void> {
    const views = await pool.view();
    views.forEach(({ id, keyPage, terms }) => pages.set(id, { key: keyPage, terms }));
    poolAdvice = adviceOn(views);
    inPool = views.map((view) => {
      const { id, name, kind, state, isOn, isOwn, model, models, needs } = view;
      const { terms, ...others } = view;
      const row: PoolRow = {
        id, name, kind, state, isOn, isOwn, needs, model: model && clean(model), models: models.map(clean),
        place: placeOf(view), standing: clean(standingOf(view)), privacy: privacyOf(view), hasKey: view.keyPage !== undefined, hasTerms: terms !== undefined, gives: view.gives, about: beforeYouConnect(others),
      };
      return row;
    });
    onChange();
  }
  /** Shows what is different in the pool, and whether it can take jobs now. */
  const afterChange = () => Promise.all([lookAtPool(), look()]).then(() => {});

  /** Starts the provider's own program, which opens the person's browser. The sign-in stays between those two. */
  function signIn(id: string): void {
    const provider = providers.find((provider) => provider.id === id);
    // What has no sign-in would only start its program, and nobody could see that.
    const own = id === github.id ? github : provider && !provider.setUp && { program: provider.program ?? id, signIn: provider.signIn };
    if (!own || signIns.has(id)) return;
    const [program, ...args] = commandFor(own.program);
    const child = spawn(program, [...args, ...own.signIn], { cwd: homedir(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const entry: { child: ChildProcess; link?: string; code?: string } = { child };
    signIns.set(id, entry);
    let said = "";
    const listen = (chunk: Buffer) => {
      said += chunk;
      // The last one, because some programs show their terms first.
      entry.link = said.match(/https:\/\/\S+/g)?.at(-1);
      // GitHub's program doesn't open the page itself. It gives a code to type there.
      entry.code = said.match(/one-time code: ([\w-]+)/)?.[1];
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

  /** Runs the maker's own installer. Which one that is comes from the plug-in, never from the page. */
  function install(id: string): void {
    const installer = providers.find((provider) => provider.id === id)?.installer;
    if (!installer || installs.has(id)) return;
    const [program, ...args] = installWith(installer).command;
    installs.set(id, "Starting");
    const child = spawn(program, args, { cwd: homedir(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const listen = (chunk: Buffer) => {
      const last = clean(String(chunk)).trim().split("\n").at(-1);
      if (last) installs.set(id, last.slice(0, 200));
      onChange();
    };
    child.stdout.on("data", listen);
    child.stderr.on("data", listen);
    const end = async () => {
      const said = installs.get(id)!;
      await look();
      installs.delete(id);
      const tool = toolOf(id);
      if (tool?.state === "not installed") tool.detail = `That did not work: ${said}`;
      onChange();
    };
    child.once("exit", () => void end()).once("error", () => void end());
    onChange();
  }

  return {
    view: () => ({ tools: tools.map((tool) => ({ ...tool, signingIn: signIns.has(tool.id), installing: installs.get(tool.id) })), missingStep, aboutAsking: aboutAsking(tools), gitHubSignIn: signIns.has(github.id) ? { code: signIns.get(github.id)!.code } : undefined, pool: inPool, poolAdvice }),
    calls: {
      signIn,
      install,
      // Only this one program, because the person's browser can be among those it started.
      cancelSignIn: (id) => void signIns.get(id)?.child.kill(),
      lookAtPool,
      async connectToPool(id, { key, account, url } = {}) {
        await pool.add(id, { key: key?.trim() || undefined, account: account?.trim() || undefined, url: url?.trim() || undefined });
        await afterChange();
      },
      async changePool(what, id, model) {
        await changePool(pool, [what, id, ...(model ? [model] : [])], clean);
        await afterChange();
      },
    },
    look,
    measure,
    signInPage: (id) => signIns.get(id)?.link,
    poolPage: (about, id) => pages.get(id)?.[about],
    close: () => signIns.forEach(({ child }) => child.kill()),
  };
}
