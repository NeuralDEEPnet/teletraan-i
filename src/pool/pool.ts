import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { withStore, writeWhole } from "../store.ts";
import { askChat, askOllama, NoAnswer } from "./ask.ts";
import { isKey, openKeys, type Keys } from "./keys.ts";
import { judge } from "./rest.ts";
import { isNear, knownSources, ownSource, ranked, type Model, type Setup, type Source } from "./sources.ts";
import { itemsFor, messagesFor, rescued, toolsFor, type Message, type ReadFile } from "./translate.ts";

// The free pool: every AI that the person can use for nothing, in one place. A job goes to the first one that can take
// it, and on to the next when that one is used up. Each service gets one account, which is the person's own.

const settingsShape = z.object({
  sources: z.record(z.string(), z.object({
    isOn: z.boolean(), account: z.string().optional(), name: z.string().optional(), url: z.string().optional(), model: z.string().optional(),
  })).default({}),
  /** The one that every job begins with. */
  first: z.string().optional(),
  /** Which services may use AIs that learn from a project. The person said so for each project. */
  mayLearn: z.record(z.string(), z.array(z.string())).default({}),
});
type Settings = z.infer<typeof settingsShape>;

/** One model at one service. */
interface Route {
  id: string;
  source: Source;
  model: Model;
}

interface Rest {
  until: number;
  /** How often in a row it said no. */
  tries: number;
  why: "used up" | "trouble" | "key" | "gone";
}

/** How a source looks to the person. */
export interface SourceView extends Pick<Source, "id" | "name" | "kind" | "gives" | "about" | "learns" | "terms" | "keyPage"> {
  needs?: { name: string; where: string };
  /** Whether jobs can go there. */
  isOn: boolean;
  /** "ready" can take a job now. "resting" can again later. "off" is not set up, or switched off. "silent" doesn't answer. */
  state: "ready" | "resting" | "off" | "silent" | "key refused" | "empty";
  /** When it is back, as an ISO time. */
  until?: string;
  /** The model that it uses first, and the others that it has. */
  model?: string;
  models: string[];
  /** The person added this one by its address. */
  isOwn: boolean;
  left?: { used: number; of: number };
}

/** The project that wants an answer, and what the person said about it. */
export interface Job {
  project: string;
  /** What the person asked for: a service, or one of its models such as openrouter/z-ai/glm-5.3:free. */
  wish?: string;
  read: ReadFile;
  /** Asks the person whether AIs of this service may learn from the project. */
  agree(source: Source): Promise<boolean>;
  tell(text: string): void;
  signal: AbortSignal;
  /** How much the agent believes that it can remember, in tokens. */
  room: number;
}

export interface AskedFor {
  input: any[];
  tools?: any[];
}
export interface Answered {
  items: Record<string, unknown>[];
  /** How much of its memory the agent should believe to be full, in tokens. */
  filled: number;
}

/** No AI can go on with this. */
export class PoolEmpty extends Error {
  /** When one can again, if they are only used up. */
  readonly until?: number;
  /** The conversation is too long for all of them. A shorter one could work. */
  readonly isTooLong: boolean;
  constructor(message: string, { until, isTooLong = false }: { until?: number; isTooLong?: boolean } = {}) {
    super(message);
    [this.until, this.isTooLong] = [until, isTooLong];
  }
}

const modelsPerSource = 4;
const minutes = 60_000;
/** Cheap to ask, and the person can start one at any time. A list in the cloud hardly ever changes. */
const freshFor = (source: Source) => (source.kind === "here" ? 20_000 : 6 * 60 * minutes);
const time = (at: number) => {
  const isToday = new Date(at).toDateString() === new Date().toDateString();
  return new Date(at).toLocaleString([], { hour: "2-digit", minute: "2-digit", ...(!isToday && { weekday: "long" }) });
};
export const whereOf = ({ kind, name }: Source) => (kind === "here" ? `on this computer, in ${name}` : `at ${name}`);
const nameOf = ({ source, model }: Route) => `${model.id} ${whereOf(source)}`;
/** About how many tokens something is. Code has more of them for its length than prose. */
const sizeOf = (value: unknown) => Math.ceil(JSON.stringify(value).length / 3.4);

/** Waits for something that somebody else may still need, but not longer than this agent works. */
const unlessStopped = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
  Promise.race([work, new Promise<never>((_, reject) => (signal.aborted ? reject(signal.reason) : signal.addEventListener("abort", () => reject(signal.reason), { once: true })))]);

export interface PoolOptions {
  folder?: string;
  keys?: Keys;
  sources?: Source[];
}

export class Pool {
  readonly #file: string;
  readonly #keys: Keys;
  readonly #known: Source[];
  readonly #lists = new Map<string, { at: number; models: Promise<Model[]> }>();
  readonly #rests = new Map<string, Rest>();
  /** What the person said about AIs that learn. A no counts while this program runs. */
  readonly #answers = new Map<string, Promise<boolean | undefined>>();

  constructor({ folder = join(homedir(), ".teletraan"), keys = openKeys(folder), sources = knownSources }: PoolOptions = {}) {
    this.#file = join(folder, "pool.json");
    this.#keys = keys;
    this.#known = sources;
  }

  // ---------- What the person set up ----------

  async #settings(): Promise<Settings> {
    const text = await readFile(this.#file, "utf8").catch(({ code }: NodeJS.ErrnoException) => (code === "ENOENT" ? "{}" : ""));
    try {
      return settingsShape.parse(JSON.parse(text));
    } catch {
      throw new Error(`Teletraan I can't read the settings of the free pool in ${this.#file}. Mend that file, or delete it.`);
    }
  }
  /** Changes the settings while no other window can. */
  #change(act: (settings: Settings) => void): Promise<void> {
    return withStore(this.#file, async () => {
      const settings = await this.#settings();
      act(settings);
      await mkdir(dirname(this.#file), { recursive: true, mode: 0o700 });
      await writeWhole(this.#file, `${JSON.stringify(settings, null, 2)}\n`);
    });
  }

  /** All of them, the first one first. */
  #sources({ sources, first }: Settings): Source[] {
    const own = Object.entries(sources).flatMap(([id, setup]) => (setup.url && !this.#known.some((source) => source.id === id) ? ownSource(id, setup) : []));
    const all = [...this.#known.filter(({ kind }) => kind !== "named"), ...own, ...this.#known.filter(({ kind }) => kind === "named")];
    return all.sort((a, b) => Number(b.id === first) - Number(a.id === first));
  }
  /** What runs on this computer needs no yes, because nothing leaves it. */
  #isOn = ({ id, kind }: Source, { sources }: Settings) => sources[id]?.isOn ?? kind === "here";
  #find(id: string, settings: Settings): Source {
    const source = this.#sources(settings).find((source) => source.id === id);
    if (!source) throw new Error(`There is no AI service called ${id}. You can add any that speaks OpenAI's language, with its address: /pool add ${id} https://…`);
    return source;
  }

  async #askFor(source: Source, setup: Setup | undefined, key?: string) {
    return { url: source.url.replace("{account}", setup?.account ?? ""), key: key ?? (source.keyPage || setup?.url ? await this.#keys.get(source.id) : undefined) };
  }

  #models(source: Source, setup: Setup | undefined): Promise<Model[]> {
    const list = this.#lists.get(source.id);
    if (list && Date.now() - list.at < freshFor(source)) return list.models;
    const models = (async () => {
      const ask = await this.#askFor(source, setup);
      const all = ranked(await source.models({ ...ask, patience: source.kind === "here" ? 3000 : 20_000 }), source.wanted);
      const chosen = all.find(({ id }) => id === setup?.model);
      return chosen ? [chosen, ...all.filter((model) => model !== chosen)] : all;
    })();
    this.#lists.set(source.id, { at: Date.now(), models });
    // Next time, it can be there again.
    models.catch(() => this.#lists.delete(source.id));
    return models;
  }

  /** Who a job could go to, by name. This asks nobody in the cloud. */
  async names(): Promise<string[]> {
    const settings = await this.#settings();
    const there = await Promise.all(this.#sources(settings).filter((source) => source.kind !== "named" && this.#isOn(source, settings)).map(async (source) => {
      const isThere = source.kind === "free" ? this.#restOf(source)?.why !== "key" : (await this.#models(source, settings.sources[source.id]).catch(() => [])).length > 0;
      return isThere ? source.name : [];
    }));
    return there.flat();
  }

  async view(): Promise<SourceView[]> {
    const settings = await this.#settings();
    return Promise.all(this.#sources(settings).map(async (source): Promise<SourceView> => {
      const { id, name, kind, gives, about, learns, terms, keyPage, needs } = source;
      const setup = settings.sources[id];
      const isOn = this.#isOn(source, settings);
      const shown = { id, name, kind, gives, about, learns, terms, keyPage, needs: needs && { name: needs.name, where: needs.where }, isOn, isOwn: setup?.url !== undefined, models: [] as string[] };
      if (!isOn) return { ...shown, state: "off" };
      if (this.#restOf(source)?.why === "key") return { ...shown, state: "key refused" };
      const models = await this.#models(source, setup).catch((error) => error as Error);
      if (models instanceof Error) return { ...shown, state: models instanceof NoAnswer && (models.status === 401 || models.status === 403) ? "key refused" : "silent" };
      const ids = models.map((model) => model.id);
      if (ids.length === 0) return { ...shown, state: "empty" };
      const all = models.slice(0, modelsPerSource).map((model) => this.#restOf(source, `${id}/${model.id}`));
      const until = all.every((rest) => rest) ? Math.min(...all.map((rest) => rest!.until)) : undefined;
      const left = await source.left?.({ ...(await this.#askFor(source, setup)), patience: 5000 }).catch(() => undefined);
      return { ...shown, models: ids, model: ids[0], state: until ? "resting" : "ready", until: until ? new Date(until).toISOString() : undefined, left };
    }));
  }

  /** Tells what a person should know before they add a service. */
  async about(id: string): Promise<Source> {
    return this.#find(id, await this.#settings());
  }

  /** Connects a service, once its key was tried. One with an address is a service that isn't on our list. */
  async add(id: string, { key, account, url, name }: { key?: string; account?: string; url?: string; name?: string } = {}): Promise<Source> {
    const settings = await this.#settings();
    if (url !== undefined) {
      if (!/^[a-z][a-z0-9-]{0,40}$/.test(id)) throw new Error("Give it a short name of small letters, such as my-server.");
      if (this.#known.some((source) => source.id === id)) throw new Error(`${id} is already the name of a service that Teletraan I knows.`);
      if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol) || new URL(url).username || new URL(url).search) throw new Error("That is not an address. One looks like https://api.example.com/v1");
      // Anybody on the way could read the key, and everything that agents send.
      if (new URL(url).protocol === "http:" && !isNear(url)) throw new Error("This address is not safe. Outside of your own network, it must begin with https://");
    }
    const setup: Setup = { ...settings.sources[id], isOn: true, ...(account && { account }), ...(url && { url: url.replace(/\/+$/, ""), name }) };
    const source = setup.url && url ? ownSource(id, setup) : this.#find(id, settings);
    if (source.needs && !source.needs.looks.test(setup.account ?? "")) throw new Error(`${source.name} also needs your ${source.needs.name}. ${source.needs.where}`);
    if (key !== undefined) {
      if (!isKey(key)) throw new Error("That doesn't look like a key. Copy it again, without anything before or after it.");
      if (source.refuses?.looks.test(key)) throw new Error(source.refuses.why);
    }
    const ask = { ...(await this.#askFor(source, setup, key)), patience: 20_000 };
    if (source.keyPage && !ask.key) throw new Error(`${source.name} needs a key. Get one from ${source.keyPage}`);
    try {
      const models = await source.models(ask);
      if (models.length === 0) throw new Error(`${source.name} has no model that can work as an agent.`);
      await source.test?.(ask);
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      if (error.status === 401 || error.status === 403 || (error.status === 400 && key)) throw new Error(`${source.name} doesn't take this key: ${error.message}`);
      throw new Error(`${source.name} doesn't answer: ${error.message}`);
    }
    if (key !== undefined) await this.#keys.set(id, key);
    await this.#change(({ sources }) => (sources[id] = { ...sources[id], ...setup }));
    this.#forget(id);
    return source;
  }

  #forget(id: string): void {
    this.#lists.delete(id);
    for (const question of this.#answers.keys()) if (question.startsWith(`${id} `)) this.#answers.delete(question);
    for (const route of this.#rests.keys()) if (route === id || route.startsWith(`${id}/`)) this.#rests.delete(route);
  }

  /** Takes a service out, and its key off this computer. */
  async remove(id: string): Promise<Source> {
    const source = this.#find(id, await this.#settings());
    if (source.keyPage || source.kind === "named") await this.#keys.remove(id);
    await this.#change((settings) => {
      // One on this computer would be found again right away.
      if (source.kind === "here" && !settings.sources[id]?.url) settings.sources[id] = { ...settings.sources[id], isOn: false };
      else delete settings.sources[id];
      if (settings.first === id) delete settings.first;
      for (const allowed of Object.values(settings.mayLearn)) if (allowed.includes(id)) allowed.splice(allowed.indexOf(id), 1);
    });
    this.#forget(id);
    return source;
  }

  /** Has every job begin with this one. */
  async putFirst(id: string): Promise<Source> {
    const settings = await this.#settings();
    const source = this.#find(id, settings);
    if (source.kind === "named") throw new Error(`A job only goes to ${source.name} if you name it. ${source.about ?? "It can cost money."}`);
    if (!this.#isOn(source, settings)) throw new Error(`${source.name} is not connected yet.`);
    await this.#change((settings) => void (settings.first = id));
    return source;
  }

  /** Chooses the model that a service begins with. */
  async choose(id: string, model: string): Promise<Source> {
    const settings = await this.#settings();
    const source = this.#find(id, settings);
    const models = await this.#models(source, settings.sources[id]);
    if (!models.some((one) => one.id === model)) throw new Error(`${source.name} has no ${model}. It has: ${models.slice(0, 12).map((one) => one.id).join(", ")}`);
    await this.#change(({ sources }) => void (sources[id] = { isOn: true, ...sources[id], model }));
    this.#lists.delete(id);
    return source;
  }

  // ---------- Who takes a job ----------

  /** Everything that a job could go to, the best first. */
  async routes(wish?: string): Promise<Route[]> {
    const settings = await this.#settings();
    const sources = this.#sources(settings);
    const [, wanted = "", model] = /^([^/]*)\/?(.*)$/s.exec(wish?.trim() ?? "") ?? [];
    const named = sources.find(({ id }) => id === wanted.toLowerCase());
    const isPossible = (source: Source) => this.#isOn(source, settings) && (named ? source === named : source.kind !== "named");
    if (named && !this.#isOn(named, settings)) throw new PoolEmpty(`${named.name} is not connected. To connect it, type: /pool add ${named.id}`);
    const lists = await Promise.all(sources.filter(isPossible).map(async (source): Promise<Route[]> => {
      const models = await this.#models(source, settings.sources[source.id]).catch((error: Error) => {
        this.#note(source, error);
        return [];
      });
      // The person can name a model that is not on the list, and also one alone.
      const chosen = wish && (!named || model) ? models.filter(({ id }) => id === (named ? model : wish.trim())) : models.slice(0, source.kind === "here" ? 1 : modelsPerSource);
      return chosen.map((model) => ({ id: `${source.id}/${model.id}`, source, model }));
    }));
    const all = lists.flat();
    if (all.length > 0 || !wish) return all;
    throw new PoolEmpty(named ? `${named.name} has no ${model || "model that can work as an agent"} now.` : `There is no ${wish} in the free pool. To see what there is, type: /pool`);
  }

  /** How much of a conversation an agent should keep. What a smaller model can't hold is left out when it gets there. */
  async room(wish?: string): Promise<number> {
    const rooms = (await this.routes(wish)).map(({ source, model }) => Math.min(model.room, source.most ? 0 : Infinity));
    return Math.min(Math.max(16_384, ...rooms), 128_000);
  }

  /** What keeps a whole service from an answer, or one of its routes. */
  #restOf(source: Source, route = ""): Rest | undefined {
    const rests = [this.#rests.get(route), this.#rests.get(source.id)].filter((rest) => rest && rest.until > Date.now()) as Rest[];
    return rests.sort((a, b) => b.until - a.until)[0];
  }
  #letRest(id: string, until: number, why: Rest["why"]): void {
    this.#rests.set(id, { until, why, tries: (this.#rests.get(id)?.tries ?? 0) + 1 });
  }
  /** Tries it again after a while, because the person can give it a new key in another window. */
  #refuseKey(source: Source): void {
    this.#letRest(source.id, Date.now() + 5 * minutes, "key");
    void this.#keys.get(source.id, true);
  }
  /** A service that doesn't even say which models it has. */
  #note(source: Source, error: Error): void {
    const verdict = error instanceof NoAnswer ? judge(error, source.id) : undefined;
    if (verdict?.kind === "key") this.#refuseKey(source);
  }

  /** Whether the person lets AIs of this service learn from this project. They are asked once, also if several agents get here together. */
  async #mayLearn(source: Source, job: Job): Promise<boolean> {
    const question = `${source.id} ${job.project}`;
    for (;;) {
      job.signal.throwIfAborted();
      if ((await this.#settings()).mayLearn[job.project]?.includes(source.id)) return true;
      const answer = this.#answers.get(question) ?? (async () => {
        const allow = await job.agree(source);
        // Nobody answered, if the agent was stopped before that. Then the next one asks.
        if (job.signal.aborted) return void this.#answers.delete(question);
        if (allow) await this.#change(({ mayLearn }) => void (mayLearn[job.project] = [...new Set([...(mayLearn[job.project] ?? []), source.id])]));
        return allow;
      })();
      this.#answers.set(question, answer);
      const said = await unlessStopped(answer, job.signal);
      if (said !== undefined) return said;
    }
  }

  /** Puts a new job in line, and gives back what answers its questions one after the other. */
  open(job: Job): (question: AskedFor) => Promise<Answered> {
    let current: { id: string; since: number } | undefined;
    /** Services whose lost key the person heard of. */
    const told = new Set<string>();
    /** Why it left the last one. */
    let reason = "";
    /** Long answers of tools from before, which were left out for a model that can't hold them. They stay out, because an AI is slow when the beginning changes each time. */
    const leftOut = new Set<string>();

    const choose = (routes: Route[], skipped: Map<string, string>): Route | undefined => {
      const usable = routes.filter((route) => !skipped.has(route.id) && !this.#restOf(route.source, route.id));
      const same = usable.find(({ id }) => id === current?.id);
      // It stays with one for a while, because a change costs time, and then goes back to a better one.
      return same && Date.now() - current!.since < 3 * minutes ? same : usable[0];
    };

    const askOne = async ({ source, model, id }: Route, { input, tools }: AskedFor, isPlain: boolean) => {
      const { signal } = job;
      const setup = (await this.#settings()).sources[source.id];
      // It can take minutes to load a model, or to read a long conversation without a graphics card.
      const ask = { ...(await this.#askFor(source, setup)), signal, patience: source.kind === "here" ? 30 * minutes : 5 * minutes };
      if (source.kind === "here" && model.room < 8000) throw new NoAnswer(413, {}, `It can only hold ${model.room.toLocaleString("en")} tokens now, which is too little for an agent. Load it again with a larger context, such as ${(32_768).toLocaleString("en")}`);
      if (source.prepare) await unlessStopped(source.prepare(ask, model), signal);
      const offered = toolsFor(tools, model.sees === true);
      const spoken = messagesFor(input, { route: isPlain ? "" : id, sees: model.sees === true });
      const adapted = source.adapt?.(spoken) ?? spoken;
      const room = Math.min(model.room, source.most ?? Infinity);
      const fits = room - sizeOf(offered) - Math.min(4096, room / 6);
      const messages = shorten(adapted, fits, leftOut);
      if (!messages) throw new NoAnswer(413, {}, "This is too long for it.");
      const answer = await (source.isOllama ? askOllama(ask, model.id, messages, offered, model.room) : askChat(ask, model.id, messages, offered, source.extra?.(model)));
      const clear = rescued(answer, offered);
      if (!clear) throw new NoAnswer(502, {}, "It wanted to use a tool, but not in a way that anybody understands");
      if (!clear.text.trim() && clear.calls.length === 0) throw new NoAnswer(502, {}, "It answered nothing");
      return { answer: clear, fullness: leastOf(adapted) / fits };
    };

    return async (question) => {
      /** Who can't answer this one, and why. */
      const skipped = new Map<string, string>();
      const plain = new Set<string>();
      const tooLong = new Set<string>();
      for (let waits = 0; ; ) {
        job.signal.throwIfAborted();
        const all = await this.routes(job.wish);
        // What needs a yes from the person comes last, because they can be away.
        const allowed = (await this.#settings()).mayLearn[job.project] ?? [];
        const needsYes = ({ source, model }: Route) => model.learns === true && !allowed.includes(source.id);
        const routes = [...all.filter((route) => !needsYes(route)), ...all.filter(needsYes)];
        const route = choose(routes, skipped);
        if (!route) {
          const resting = routes.flatMap((route) => (skipped.has(route.id) ? [] : this.#restOf(route.source, route.id)!));
          const soonest = Math.min(...resting.map(({ until }) => until));
          // Many limits only count a minute.
          if (soonest - Date.now() < 90_000 && waits++ < 6) {
            if (waits === 1 && soonest - Date.now() > 10_000) job.tell(`${reason} Every other AI in the pool is taking a break too. Goes on in ${Math.ceil((soonest - Date.now()) / 1000)} seconds.`.trim());
            await sleep(Math.max(0, soonest - Date.now()) + 200, undefined, { signal: job.signal });
            continue;
          }
          const usedUp = resting.filter(({ why }) => why === "used up").map(({ until }) => until);
          if (usedUp.length > 0) throw new PoolEmpty(`Every free AI that you connected is used up until ${time(Math.min(...usedUp))}. More of them last longer: /pool shows which there are.`, { until: Math.min(...usedUp) });
          throw new PoolEmpty(routes.length === 0 ? "There is no AI in the free pool that answers now. To see why, type: /pool" : `No AI in the free pool could take this. ${[...new Set([...skipped.values(), reason])].filter(Boolean).join(" ")}`, { isTooLong: tooLong.size > 0 && tooLong.size === skipped.size });
        }
        const { source } = route;
        if (needsYes(route) && !(await this.#mayLearn(source, job))) {
          routes.filter((other) => other.source === source && needsYes(other)).forEach(({ id }) => skipped.set(id, `You didn't want AIs from ${source.name} that may learn from this project.`));
          continue;
        }
        const isNew = route.id !== current?.id;
        // Otherwise, nobody could tell this from an agent that is stuck.
        const slow = isNew && source.kind === "here" ? setTimeout(() => job.tell(`Waits for ${nameOf(route)}. The first answer can take some minutes, above all without a graphics card.`), 10_000) : undefined;
        try {
          const { answer, fullness } = await askOne(route, question, plain.has(route.id));
          this.#rests.delete(route.id);
          this.#rests.delete(source.id);
          if (isNew) {
            job.tell(current ? `${reason} Goes on with ${nameOf(route)}.`.trim() : `Works with ${nameOf(route)}.`);
            current = { id: route.id, since: Date.now() };
          }
          // Codex sums up a conversation when it fills nine tenths of what it believes to have. It doesn't know which AI
          // is there now, and what is left out for that one. So it hears how full that one is, and sums up in time.
          return { items: itemsFor(answer, route.id, job.read), filled: Math.round(Math.min(1, fullness * 1.25) * job.room) };
        } catch (error) {
          job.signal.throwIfAborted();
          if (!(error instanceof NoAnswer)) throw error;
          const now = Date.now();
          const verdict = judge(error, source.id, this.#rests.get(route.id)?.tries);
          const said = `${route.model.id} ${whereOf(source)} says: ${error.message}.`.replace(/\.\.$/, ".");
          if (verdict.kind === "used up") {
            if (verdict.until - now < 12_000 && waits++ < 6) {
              await sleep(verdict.until - now + 200, undefined, { signal: job.signal });
              continue;
            }
            this.#letRest(verdict.isAll ? source.id : route.id, verdict.until, "used up");
            reason = verdict.until - now < 5 * minutes ? `${verdict.isAll ? source.name : route.model.id} needs a break.` : `${verdict.isAll ? `The free allowance at ${source.name}` : `${route.model.id} ${whereOf(source)}`} is used up until ${time(verdict.until)}.`;
          } else if (verdict.kind === "trouble") {
            this.#letRest(route.id, now + Math.min(15_000 * 2 ** (this.#rests.get(route.id)?.tries ?? 0), 10 * minutes), "trouble");
            reason = said;
          } else if (verdict.kind === "key") {
            this.#refuseKey(source);
            reason = `${source.name} no longer takes your key. To give it a new one, type: /pool add ${source.id}`;
            if (!told.has(source.id)) job.tell(reason);
            told.add(source.id);
          } else if (verdict.kind === "gone") {
            this.#letRest(route.id, now + 12 * 60 * minutes, "gone");
            reason = said;
          } else if (verdict.kind === "odd" && !plain.has(route.id)) {
            // Some take nothing but the plainest question.
            plain.add(route.id);
          } else {
            skipped.set(route.id, said);
            if (verdict.kind === "too long") tooLong.add(route.id);
            reason = said;
          }
        } finally {
          clearTimeout(slow);
        }
      }
    };
  }
}

const isLong = ({ role, content }: Message) => role === "tool" && content.length > 600;
const shortened = (message: Message): Message => ({ ...message, content: `${(message.content as string).slice(0, 200)}\n(The rest was left out, because it is long ago. Do it again if you need it.)` });
/** What can be left out. The newest ones stay. */
const oldAnswers = (messages: Message[]): Message[] => messages.filter(isLong).slice(0, -2);

/** How much a conversation takes at least, once everything is left out that can be. */
function leastOf(messages: Message[]): number {
  const old = new Set(oldAnswers(messages));
  return sizeOf(messages.map((message) => (old.has(message) ? shortened(message) : message)));
}

/** Leaves out long answers of tools, the oldest first, until the rest fits. Undefined if that is not enough. */
export function shorten(messages: Message[], room: number, leftOut: Set<string>): Message[] | undefined {
  const short = (message: Message): Message => (leftOut.has(message.tool_call_id ?? "") && isLong(message) ? shortened(message) : message);
  let size = sizeOf(messages.map(short));
  if (size > room) {
    // More than needed, so that it takes a while until this has to happen again.
    for (const message of oldAnswers(messages).filter((message) => !leftOut.has(message.tool_call_id!))) {
      if (size < room * 0.6) break;
      leftOut.add(message.tool_call_id!);
      size -= sizeOf(message.content) - 80;
    }
  }
  const result = messages.map(short);
  return sizeOf(result) <= room ? result : undefined;
}
