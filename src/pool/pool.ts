import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import timers from "node:timers/promises";
import { z } from "zod";
import { withStore, writeWhole } from "../store.ts";
import { askChat, askOllama, NoAnswer } from "./ask.ts";
import { isKey, openKeys, type Keys } from "./keys.ts";
import { rescued } from "./rescue.ts";
import { judge } from "./rest.ts";
import { isHere, isNear, knownSources, ownSource, ranked, type Model, type Setup, type Source } from "./sources.ts";
import { itemsFor, messagesFor, shortId, toolsFor, type Answer, type Asked, type Files, type Message, type Part } from "./translate.ts";

// The free pool: every AI that the person can use for nothing, in one place. A job goes to the first one that can take
// it, and on to the next when that one is used up. Each service gets one account, which is the person's own.

const settingsShape = z.object({
  sources: z.record(z.string(), z.object({
    isOn: z.boolean(), account: z.string().optional(), name: z.string().optional(), url: z.string().optional(), keyAt: z.string().optional(), model: z.string().optional(),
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
  /** When it said no. */
  at: number;
  /** How often in a row it did. */
  tries: number;
  why: "used up" | "trouble" | "key" | "gone";
  /** The same for the person. */
  said: string;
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
  /** What went wrong, unless it is only used up. */
  trouble?: string;
  /** The model that it uses first, and the others that it has. */
  model?: string;
  models: string[];
  /** The person added this one by its address. */
  isOwn: boolean;
  left?: { used: number; of: number };
}

/** The project that wants an answer, and what the person said about it. */
export interface Job extends Omit<Files, "asked"> {
  project: string;
  /** What the person asked for: a service, or one of its models such as openrouter/z-ai/glm-5.3:free. */
  wish?: string;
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
/** Only a hostile service has names that could change a screen or fill it. */
const isUsual = ({ id }: Model) => id.length < 200 && !/[\p{Cc}\p{Cf}]/u.test(id);
const noKey = "Its key is not on this computer.";
const addressOf = ({ url }: Source, setup: Setup | undefined) => url.replace("{account}", setup?.account ?? "");
const minutes = 60_000;
/** Cheap to ask, and the person can start one at any time. A list in the cloud hardly ever changes. */
const freshFor = (source: Source) => (source.kind === "here" ? 20_000 : 6 * 60 * minutes);
const time = (at: number) => {
  const isToday = new Date(at).toDateString() === new Date().toDateString();
  return new Date(at).toLocaleString([], { hour: "2-digit", minute: "2-digit", ...(!isToday && { weekday: "long" }) });
};
export const whereOf = ({ kind, name, url }: Source) => (kind !== "here" ? `at ${name}` : isHere(url) ? `on this computer, in ${name}` : `in your own network, at ${name}`);
const nameOf = ({ source, model }: Route) => `${model.id} ${whereOf(source)}`;

/** Waits until a moment, and a little longer, because no two clocks are the same. */
const sleep = (until: number, signal: AbortSignal) => timers.setTimeout(Math.max(0, until - Date.now()) + 200, undefined, { signal });

/** Waits for something that somebody else may still need, but not longer than this agent works. */
const unlessStopped = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });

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
  /** The last list that each one gave. */
  readonly #last = new Map<string, Model[]>();
  /** Until when nobody waits for one that didn't give its list. */
  readonly #silent = new Map<string, number>();
  /** Why one gave no list, for the person. */
  readonly #why = new Map<string, string>();
  /** Which key of each one this window knows, by the time when the person gave it. */
  readonly #keysSeen = new Map<string, string | undefined>();
  readonly #rests = new Map<string, Rest>();
  /** Questions about AIs that learn: open ones, and those with a no, which counts while this program runs. A yes is in the settings. */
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

  /** The key that is kept for it, if any. */
  async #keyOf({ id, keyPage }: Source, setup: Setup | undefined): Promise<string | undefined> {
    if (!keyPage && !setup?.keyAt) return undefined;
    const isNew = this.#keysSeen.has(id) && this.#keysSeen.get(id) !== setup?.keyAt;
    this.#keysSeen.set(id, setup?.keyAt);
    return this.#keys.get(id, isNew);
  }
  async #askFor(source: Source, setup: Setup | undefined) {
    const key = await this.#keyOf(source, setup).catch(({ message }: Error) => {
      throw new NoAnswer(0, {}, message);
    });
    // Without it, the service would only say no, but it would get what the agent sends.
    if (!key && source.keyPage) throw new NoAnswer(401, {}, noKey);
    return { url: addressOf(source, setup), key };
  }

  #models(source: Source, setup: Setup | undefined): Promise<Model[]> {
    const { id } = source;
    const list = this.#lists.get(id);
    if (list && Date.now() - list.at < freshFor(source)) return list.models;
    const models = (async () => {
      const ask = await this.#askFor(source, setup);
      const all = ranked(await source.models({ ...ask, patience: source.kind === "here" ? 3000 : 20_000 }), source.wanted).filter(isUsual);
      const chosen = all.find(({ id }) => id === setup?.model);
      return chosen ? [chosen, ...all.filter((model) => model !== chosen)] : all;
    })();
    this.#lists.set(id, { at: Date.now(), models });
    // In between, the person can have changed something about it.
    const counts = () => this.#lists.get(id)?.models === models;
    models.then((list) => {
      if (!counts()) return;
      this.#last.set(id, list);
      this.#silent.delete(id);
      this.#why.delete(id);
    }, () => {
      if (!counts()) return;
      // Next time, it can be there again.
      this.#lists.delete(id);
      this.#silent.set(id, Date.now() + (source.kind === "here" ? 15_000 : 5 * minutes));
    });
    return models;
  }

  /**
   * The same for a job. One that has begun goes on with the last list, and doesn't wait for a new one: a program can
   * just start again, or the network can be away for a moment.
   */
  async #modelsFor(source: Source, setup: Setup | undefined, hasBegun: boolean): Promise<Model[]> {
    const last = hasBegun ? this.#last.get(source.id) : undefined;
    const isSilent = (this.#silent.get(source.id) ?? 0) > Date.now();
    // Whoever begins a new job may just have started a program on this computer, and that is quick to find out.
    if (isSilent && (hasBegun || source.kind !== "here")) return last ?? [];
    const models = this.#models(source, setup).catch((error: Error) => {
      const isKey = error instanceof NoAnswer && judge(error, source.id).kind === "key";
      this.#why.set(source.id, isKey ? this.#refuseKey(source, error) : `${source.name} doesn't answer: ${error.message.replace(/[.:]?$/, ".")}`);
      return last ?? [];
    });
    return last ?? models;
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

  /** Services that the person connected, and that only get a job if they are named for it. */
  async onlyByName(): Promise<string[]> {
    const settings = await this.#settings();
    return this.#sources(settings).filter((source) => source.kind === "named" && this.#isOn(source, settings)).map(({ id }) => id);
  }

  async view(): Promise<SourceView[]> {
    const settings = await this.#settings();
    return Promise.all(this.#sources(settings).map(async (source): Promise<SourceView> => {
      const { id, name, kind, gives, about, learns, terms, keyPage, needs } = source;
      const setup = settings.sources[id];
      const isOn = this.#isOn(source, settings);
      const shown = { id, name, kind, gives, about, learns, terms, keyPage, needs: needs && { name: needs.name, where: needs.where }, isOn, isOwn: source.isOwn === true, models: [] as string[] };
      if (!isOn) return { ...shown, state: "off" };
      if (this.#restOf(source)?.why === "key") return { ...shown, state: "key refused" };
      const models = await this.#models(source, setup).catch((error) => error as Error);
      if (models instanceof Error) return models instanceof NoAnswer && (models.status === 401 || models.status === 403) ? { ...shown, state: "key refused" } : { ...shown, state: "silent", trouble: models.message };
      const ids = models.map((model) => model.id);
      if (ids.length === 0) return { ...shown, state: "empty" };
      const all = models.slice(0, modelsPerSource).map((model) => this.#restOf(source, `${id}/${model.id}`));
      const rest = all.every((rest) => rest) ? all.toSorted((a, b) => a!.until - b!.until)[0] : undefined;
      const left = source.left && (await this.#askFor(source, setup).then((ask) => source.left!({ ...ask, patience: 5000 })).catch(() => undefined));
      return { ...shown, models: ids, model: ids[0], state: rest ? "resting" : "ready", until: rest && new Date(rest.until).toISOString(), trouble: rest?.why === "used up" ? undefined : rest?.said, left };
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
    const before = settings.sources[id];
    const setup: Setup = { ...before, isOn: true, ...(account && { account }), ...(url && { url: url.replace(/\/+$/, ""), name }) };
    const source = setup.url && url ? ownSource(id, setup) : this.#find(id, settings);
    if (source.needs && !source.needs.looks.test(setup.account ?? "")) throw new Error(`${source.name} also needs your ${source.needs.name}. ${source.needs.where}`);
    if (key !== undefined) {
      if (!isKey(key)) throw new Error("That doesn't look like a key. Copy it again, without anything before or after it.");
      if (source.refuses?.looks.test(key)) throw new Error(source.refuses.why);
    }
    // A key belongs to one address. The next one never gets it, also if it has the same name.
    const isMoved = url !== undefined && setup.url !== before?.url;
    const ask = { url: addressOf(source, setup), key: key ?? (isMoved ? undefined : await this.#keyOf(source, before)), patience: 20_000 };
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
    if (key !== undefined) {
      await this.#keys.set(id, key);
      this.#keysSeen.set(id, (setup.keyAt = new Date().toISOString()));
    } else if (isMoved && before?.keyAt) {
      await this.#keys.remove(id);
      delete setup.keyAt;
    }
    await this.#change(({ sources }) => (sources[id] = setup));
    this.#forget(id);
    return source;
  }

  #forget(id: string): void {
    for (const known of [this.#lists, this.#last, this.#silent, this.#why, this.#keysSeen]) known.delete(id);
    for (const question of this.#answers.keys()) if (question.startsWith(`${id} `)) this.#answers.delete(question);
    for (const route of this.#rests.keys()) if (route === id || route.startsWith(`${id}/`)) this.#rests.delete(route);
  }

  /** Takes a service out, and its key off this computer. */
  async remove(id: string): Promise<Source> {
    const settings = await this.#settings();
    const source = this.#find(id, settings);
    // This comes first. If it fails, the service stays on the list, so that nobody forgets the key.
    if (source.keyPage || settings.sources[id]?.keyAt) await this.#keys.remove(id);
    await this.#change((settings) => {
      // One on this computer would be found again right away.
      if (source.kind === "here" && !source.isOwn) settings.sources[id] = { ...settings.sources[id], isOn: false };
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
    if (!this.#isOn(source, settings)) throw new Error(`${source.name} is not connected yet.`);
    const models = await this.#models(source, settings.sources[id]);
    if (!models.some((one) => one.id === model)) throw new Error(`${source.name} has no ${model}. It has: ${models.slice(0, 12).map((one) => one.id).join(", ")}`);
    await this.#change(({ sources }) => void (sources[id] = { ...sources[id], isOn: true, model }));
    this.#lists.delete(id);
    this.#last.delete(id);
    return source;
  }

  // ---------- Who takes a job ----------

  /** Everything that a job could go to, the best first. */
  async routes(wish?: string, hasBegun = false): Promise<Route[]> {
    const settings = await this.#settings();
    const sources = this.#sources(settings);
    const [, wanted = "", model] = /^([^/]*)\/?(.*)$/s.exec(wish?.trim() ?? "") ?? [];
    const named = sources.find(({ id }) => id === wanted.toLowerCase());
    const isPossible = (source: Source) => this.#isOn(source, settings) && (named ? source === named : source.kind !== "named");
    if (named && !this.#isOn(named, settings)) throw new PoolEmpty(`${named.name} is not connected. To connect it, type: /pool add ${named.id}`);
    const lists = await Promise.all(sources.filter(isPossible).map(async (source): Promise<Route[]> => {
      const models = await this.#modelsFor(source, settings.sources[source.id], hasBegun);
      // The person can name a model that is not on the list, and also one alone.
      const chosen = wish && (!named || model) ? models.filter(({ id }) => id === (named ? model : wish.trim())) : models.slice(0, source.kind === "here" ? 1 : modelsPerSource);
      return chosen.map((model) => ({ id: `${source.id}/${model.id}`, source, model }));
    }));
    const all = lists.flat();
    if (all.length > 0 || !wish) return all;
    throw new PoolEmpty(named ? `${named.name} has no ${model || "model that can work as an agent"} now.` : `There is no ${wish} in the free pool. To see what there is, type: /pool`);
  }

  /** How much of a conversation an agent should keep. What a smaller model can't hold is left out when it gets there. */
  async room(wish: string | undefined, signal: AbortSignal): Promise<number> {
    const rooms = (await unlessStopped(this.routes(wish), signal)).map(({ source, model }) => Math.min(model.room, source.most ? 0 : Infinity));
    return Math.min(Math.max(16_384, ...rooms), 128_000);
  }

  /** Why nobody is there at all. A program of this computer that isn't running is nothing special. */
  #whyNobody(): string {
    const why = [...this.#why].filter(([id]) => !this.#known.some((source) => source.id === id && source.kind === "here")).map(([, why]) => why);
    return ["There is no AI in the free pool that answers now.", ...why, `To see ${why.length > 0 ? "all of them" : "why"}, type: /pool`].join(" ");
  }

  /** What keeps a whole service from an answer, or one of its routes. */
  #restOf(source: Source, route = ""): Rest | undefined {
    const rests = [this.#rests.get(route), this.#rests.get(source.id)].filter((rest) => rest && rest.until > Date.now()) as Rest[];
    return rests.sort((a, b) => b.until - a.until)[0];
  }
  /** How often in a row these said no before this moment. Several agents can hear the same no, and that counts once. */
  #noes(ids: string[], began: number): number {
    return Math.max(...ids.map((id) => this.#rests.get(id)).map((rest) => (rest ? rest.tries - Number(rest.at >= began) : 0)));
  }
  #letRest(id: string, rest: Omit<Rest, "at" | "tries">, tries = 0): void {
    this.#rests.set(id, { ...rest, at: Date.now(), tries: tries + 1 });
  }
  /** Tries it again after a while, because the person can give it a new key in another window. */
  #refuseKey({ id, name }: Source, { message }: Error): string {
    const said = `${message === noKey ? `The key for ${name} is no longer on this computer.` : `${name} no longer takes your key.`} To give it a new one, type: /pool add ${id}`;
    this.#letRest(id, { until: Date.now() + 5 * minutes, why: "key", said });
    // Who asked can't do more about it, and the next question finds out by itself.
    this.#keys.get(id, true).catch(() => {});
    return said;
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
        if (allow) {
          await this.#change(({ mayLearn }) => void (mayLearn[job.project] = [...new Set([...(mayLearn[job.project] ?? []), source.id])]));
          // Only the settings hold a yes, so that the person can take it back in any window.
          this.#answers.delete(question);
        }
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
    const asked: Asked = new Map();
    /** Services whose lost key the person heard of. */
    const told = new Set<string>();
    /** Why it left the last one. */
    let reason = "";
    /** What was left out for a model that can't hold it. It stays out, because an AI is slow when the beginning changes each time. */
    const leftOut = new Set<string>();
    /** Those that take nothing but the plainest question. */
    const plain = new Set<string>();
    /** Those that don't take this conversation at all, why, and until when nobody asks them again. */
    const refused = new Map<string, { said: string; until: number }>();
    /** How much one took at most, in our tokens, if that was less than it says itself. */
    const most = new Map<string, number>();
    let length = 0;
    /** How many steps came since the last time that the conversation was summed up, and how often that were too few. */
    let [steps, inVain] = [Infinity, 0];

    const choose = (routes: Route[], skipped: Map<string, string>): Route | undefined => {
      const usable = routes.filter((route) => !skipped.has(route.id) && !this.#restOf(route.source, route.id));
      const same = usable.find(({ id }) => id === current?.id);
      // It stays with one for a while, because a change costs time, and then goes back to a better one.
      return same && Date.now() - current!.since < 3 * minutes ? same : usable[0];
    };

    /** Asks one. Without `isTight`, it has to have room for some steps besides the task itself. */
    const askOne = async ({ source, model, id }: Route, { input, tools }: AskedFor, isTight: boolean) => {
      const { signal } = job;
      if (source.kind === "here" && model.room < 8000) throw new NoAnswer(413, {}, `It can only hold ${model.room.toLocaleString("en")} tokens now, which is too little for an agent. Load it again with a larger context, such as ${(32_768).toLocaleString("en")}`);
      const offered = toolsFor(tools, model.sees === true);
      const spoken = messagesFor(input, { route: plain.has(id) ? "" : id, sees: model.sees === true, asked });
      const messages = source.adapt?.(spoken) ?? spoken;
      /** What goes there, and how much of the room for its work is full. */
      const fit = () => {
        const room = Math.min(model.room, source.most ?? Infinity, most.get(id) ?? Infinity);
        const fits = room - sizeOf(offered) - Math.min(4096, room / 6);
        const forWork = fits - sizeOf(messages.filter(isGiven).map(withoutPictures));
        const hasRoom = forWork >= Math.max(2000, fits / 5);
        if (!hasRoom && !isTight) throw new NoAnswer(413, {}, tooTight);
        const sent = shorten(messages, fits, leftOut);
        if (!sent) throw new NoAnswer(413, {}, "This is too long for it.");
        return { sent, fullness: hasRoom ? 1 - (fits - leastOf(messages, forWork / 5)) / forWork : 0 };
      };
      let { sent, fullness } = fit();

      const setup = (await this.#settings()).sources[source.id];
      // It can take minutes to load a model, or to read a long conversation without a graphics card.
      const ask = { ...(await this.#askFor(source, setup)), signal, patience: source.kind === "here" ? 30 * minutes : 5 * minutes };
      if (source.prepare) await unlessStopped(source.prepare(ask, model), signal);
      const hear = (more: Message[] = []) => (source.isOllama ? askOllama(ask, model.id, [...sent, ...more], offered, model.room) : askChat(ask, model.id, [...sent, ...more], offered, source.extra?.(model)));

      let answer: Answer | undefined;
      while (!answer) {
        try {
          answer = await hear();
        } catch (error) {
          const less = Math.min(most.get(id) ?? Infinity, sizeOf(sent) + sizeOf(offered)) * 0.75;
          if (!(error instanceof NoAnswer) || judge(error, source.id).kind !== "too long" || less < 3000) throw error;
          // Our count is a guess, and it counted more. With less, it can work.
          most.set(id, less);
          ({ sent, fullness } = fit());
        }
      }
      for (let parts = 1; answer.isCut && answer.calls.length === 0 && answer.text.trim(); parts++) {
        if (parts > 3) throw new NoAnswer(502, {}, "Its answer never came to an end.");
        const more: Answer = await hear([{ role: "assistant", content: answer.text }, { role: "user", content: "Your answer was too long, so its end was cut off. Go on exactly where it stops, and don't repeat anything." }]);
        answer = { ...more, text: answer.text + more.text };
      }
      const clear = rescued(answer, offered);
      if (!clear) throw new NoAnswer(502, {}, "It wanted to use a tool, but not in a way that anybody understands.");
      if (!clear.text.trim() && clear.calls.length === 0) throw new NoAnswer(502, {}, answer.isCut ? "It thought for so long that no room was left for an answer." : "It answered nothing.");
      return { answer: clear, fullness };
    };

    return async (question) => {
      // After Codex summed up the conversation, it is another one.
      if (question.input.length < length * 0.7) refused.clear();
      length = question.input.length;
      // Only for that, Codex offers no tools.
      const isSummary = !question.tools?.length;
      if (isSummary) inVain = steps < 3 ? inVain + 1 : 0;
      steps = isSummary ? 0 : steps + 1;
      if (inVain > 3) throw new PoolEmpty("This job is too long for this AI. It only sums up what it did, again and again. A new job with a smaller task works better.");
      const began = Date.now();
      /** Who can't answer this one, and why. */
      const skipped = new Map([...refused].filter(([, { until }]) => until > began).map(([id, { said }]) => [id, said]));
      const tooLong = new Set<string>();
      const tight = new Set<string>();
      let isTight = false;
      /** How often each one failed now, and how long that took. */
      const failed = new Map<string, { times: number; took: number }>();
      for (let waits = 0; ; ) {
        const all = await unlessStopped(this.routes(job.wish, current !== undefined), job.signal);
        // What needs a yes from the person comes last, because they can be away.
        const allowed = (await this.#settings()).mayLearn[job.project] ?? [];
        const needsYes = ({ source, model }: Route) => (model.learns === true || source.learns === "maybe") && !allowed.includes(source.id);
        const routes = [...all.filter((route) => !needsYes(route)), ...all.filter(needsYes)];
        const route = choose(routes, skipped);
        if (!route) {
          const left = routes.filter(({ id }) => !skipped.has(id));
          const resting = left.flatMap((route) => this.#restOf(route.source, route.id) ?? []);
          // One of them is back just now.
          if (resting.length < left.length) continue;
          const soonest = Math.min(...resting.map(({ until }) => until));
          // Many limits only count a minute.
          if (soonest - Date.now() < 90_000 && waits++ < 6) {
            if (waits === 1 && soonest - Date.now() > 10_000) job.tell(`${reason} No other AI in the pool is free now. Goes on in ${Math.ceil((soonest - Date.now()) / 1000)} seconds.`.trim());
            await sleep(soonest, job.signal);
          } else if (tight.size > 0 && !isTight) {
            isTight = true;
            for (const id of tight) for (const list of [skipped, tooLong]) list.delete(id);
          } else if (routes.length === 0) throw new PoolEmpty(this.#whyNobody());
          else throw nobodyLeft({ routes, resting, skipped, isNamed: job.wish !== undefined, isTooLong: tooLong.size > 0 && tooLong.size === skipped.size });
          continue;
        }
        const { source } = route;
        if (needsYes(route) && !(await this.#mayLearn(source, job))) {
          routes.filter((other) => other.source === source && needsYes(other)).forEach(({ id }) => skipped.set(id, `You didn't want AIs from ${source.name} that may learn from this project.`));
          continue;
        }
        const isNew = route.id !== current?.id;
        // Otherwise, nobody could tell this from an agent that is stuck.
        const slow = isNew && source.kind === "here" ? setTimeout(() => job.tell(`Waits for ${nameOf(route)}. The first answer can take some minutes, above all without a graphics card.`), 10_000) : undefined;
        const start = Date.now();
        try {
          const { answer, fullness } = await askOne(route, question, isTight);
          this.#rests.delete(route.id);
          this.#rests.delete(source.id);
          if (isNew) job.tell(current ? `${reason} Goes on with ${nameOf(route)}.`.trim() : `Works with ${nameOf(route)}.`);
          // Also if it is the same one, but a better one was asked in vain. That one gets its next chance later.
          if (isNew || failed.size > 0) current = { id: route.id, since: Date.now() };
          // Codex sums up a conversation when it fills nine tenths of what it believes to have. It doesn't know which AI
          // is there now, and what is left out for that one. So it hears how full that one is, and sums up in time. The
          // task itself doesn't count, because it stays: otherwise, a long one would be summed up again after every step.
          return { items: itemsFor(answer, route.id, { ...job, asked }), filled: Math.round(Math.min(1, fullness * 1.25) * job.room) };
        } catch (error) {
          job.signal.throwIfAborted();
          if (!(error instanceof NoAnswer)) throw error;
          const now = Date.now();
          const tries = this.#noes([route.id, source.id], start);
          const verdict = judge(error, source.id, tries);
          const said = `${nameOf(route)} ${error.status === 0 ? "doesn't answer" : "says"}: ${error.message.replace(/[.:]?$/, ".")}`;
          const before = failed.get(route.id) ?? { times: 0, took: 0 };
          const count = { times: before.times + 1, took: before.took + now - start };
          failed.set(route.id, count);
          reason = said;
          if (verdict.kind === "used up") {
            if (verdict.until - now < 12_000 && waits++ < 6) {
              await sleep(verdict.until, job.signal);
              continue;
            }
            const until = time(verdict.until);
            reason = verdict.until - now < 5 * minutes ? `${verdict.isAll ? source.name : route.model.id} needs a break.` : verdict.isAll ? `The free allowance at ${source.name} is used up until ${until}.` : `${nameOf(route)} is used up until ${until}.`;
            this.#letRest(verdict.isAll ? source.id : route.id, { until: verdict.until, why: "used up", said: reason }, tries);
          } else if (verdict.kind === "trouble") {
            // The person can start one on this computer again at any time.
            this.#letRest(route.id, { until: now + Math.min(15_000 * 2 ** tries, source.kind === "here" ? minutes : 10 * minutes), why: "trouble", said }, tries);
            if (count.times >= 4 || count.took > 4 * minutes) skipped.set(route.id, said);
            if (now - start > minutes) {
              job.tell(said);
              reason = "";
            }
          } else if (verdict.kind === "key") {
            reason = this.#refuseKey(source, error);
            if (!told.has(source.id)) job.tell(reason);
            told.add(source.id);
          } else if (verdict.kind === "gone") {
            this.#letRest(route.id, { until: now + (source.kind === "here" ? minutes : 60 * minutes), why: "gone", said }, tries);
            if (count.times >= 2) skipped.set(route.id, said);
          } else if (verdict.kind === "odd" && !plain.has(route.id)) {
            // Some take nothing but the plainest question.
            plain.add(route.id);
          } else {
            skipped.set(route.id, said);
            if (verdict.kind === "odd") refused.set(route.id, { said, until: now + 30 * minutes });
            else tooLong.add(route.id);
            if (error.message === tooTight) tight.add(route.id);
          }
        } finally {
          clearTimeout(slow);
        }
      }
    };
  }
}

/** What the person and the agent read when nobody can go on. */
function nobodyLeft({ routes, resting, skipped, isNamed, isTooLong }: { routes: Route[]; resting: Rest[]; skipped: Map<string, string>; isNamed: boolean; isTooLong: boolean }): PoolEmpty {
  const back = resting.filter(({ why }) => why === "used up" || why === "trouble").map(({ until }) => until);
  const until = back.length > 0 ? Math.min(...back) : undefined;
  if (until && resting.length === routes.length && resting.every(({ why }) => why === "used up")) {
    return new PoolEmpty(isNamed ? `This is used up until ${time(until)}.` : `Every free AI that you connected is used up until ${time(until)}. More of them last longer: /pool shows which there are.`, { until });
  }
  const why = [...new Set([...skipped.values(), ...resting.map(({ said }) => said)])];
  return new PoolEmpty(["No AI in the free pool could take this.", ...why, ...(until ? [`The next one can go on at ${time(until)}.`] : [])].join(" "), { until, isTooLong });
}

// ---------- How much an AI can hold ----------

const tooTight = "Your task and what you wrote since fill almost all that it can hold. A new job with less in it works better.";
/** A picture takes about this much, however large its file is. */
const pictureSize = 1500;
/** About how many tokens something is. Code has more of them for its length than prose, and so do letters that take more than a byte. */
function sizeOf(value: unknown): number {
  let pictures = 0;
  const text = JSON.stringify(value, (name, inner) => (name === "url" && typeof inner === "string" && inner.startsWith("data:") ? (pictures++, "") : inner));
  return Math.ceil(Buffer.byteLength(text) / 3.4) + pictures * pictureSize;
}

type Picture = Extract<Part, { type: "image_url" }>;
const picturesIn = ({ content }: Message): Picture[] => (typeof content === "string" ? [] : content.filter((part) => part.type === "image_url"));
const textIn = (parts: Part[]): Message["content"] => (parts.every((part) => part.type === "text") ? parts.map((part) => (part as { text: string }).text).join("\n\n") : parts);
const withoutPictures = (message: Message): Message => (typeof message.content === "string" ? message : { ...message, content: message.content.filter((part) => part.type === "text") });
/** What Codex keeps when it sums up a conversation: our rules, and what the person said. */
const isGiven = ({ role }: Message) => role === "system" || role === "user";
const isLong = ({ role, content }: Message) => role === "tool" && content.length > 600;

/** What can be left out, by names that stay the same in each question. The newest two of each kind stay. */
const oldOnes = (messages: Message[]): { id: string; size: number }[] => [
  ...messages.flatMap(picturesIn).slice(0, -2).map(({ image_url: { url } }) => ({ id: shortId(url), size: pictureSize - 30 })),
  ...messages.filter(isLong).slice(0, -2).map(({ tool_call_id, content }) => ({ id: tool_call_id!, size: sizeOf(content) - 80 })),
];
const without = (messages: Message[], leftOut: Set<string>): Message[] => messages.map((message) => {
  if (isLong(message)) return leftOut.has(message.tool_call_id!) ? { ...message, content: `${(message.content as string).slice(0, 200)}\n(The rest was left out, because it is long ago. Do it again if you need it.)` } : message;
  if (!picturesIn(message).some(({ image_url: { url } }) => leftOut.has(shortId(url)))) return message;
  return { ...message, content: textIn((message.content as Part[]).map((part) => (part.type === "image_url" && leftOut.has(shortId(part.image_url.url)) ? { type: "text", text: "(It was left out, because it is long ago. Look again if you need it.)" } : part))) };
});

/**
 * How much a conversation takes at least, once everything is left out that can be. A new answer of a tool counts up to
 * `most`, because its middle can go too. Otherwise, an AI with little room would sum up after each file that it reads.
 */
function leastOf(messages: Message[], most: number): number {
  const old = new Set(oldOnes(messages).map(({ id }) => id));
  const tooMuch = messages.filter((message) => isLong(message) && !old.has(message.tool_call_id!)).map(({ content }) => Math.max(0, sizeOf(content) - most));
  return sizeOf(without(messages, old)) - tooMuch.reduce((sum, more) => sum + more, 0);
}

/** Leaves out old pictures and long old answers of tools until the rest fits, and then the middle of the new ones. Undefined if that is not enough. */
export function shorten(messages: Message[], room: number, leftOut: Set<string>): Message[] | undefined {
  let size = sizeOf(without(messages, leftOut));
  if (size > room) {
    // More than needed, so that it takes a while until this has to happen again.
    for (const old of oldOnes(messages).filter(({ id }) => !leftOut.has(id))) {
      if (size < room * 0.6) break;
      leftOut.add(old.id);
      size -= old.size;
    }
  }
  const result = without(messages, leftOut);
  const missing = sizeOf(result) - room;
  if (missing <= 0) return result;
  const long = result.filter(({ role, content }) => role === "tool" && content.length > 2000);
  const each = Math.floor(((long.reduce((sum, { content }) => sum + sizeOf(content), 0) - missing) / long.length) * 3) - 100;
  if (!(each > 1000)) return undefined;
  const cut = result.map((message) => (long.includes(message) && message.content.length > each ? { ...message, content: `${message.content.slice(0, each * 0.6)}\n(The middle was left out, because all of it doesn't fit. Read it in smaller parts.)\n${message.content.slice(-each * 0.4)}` } : message));
  return sizeOf(cut) <= room ? cut : undefined;
}
