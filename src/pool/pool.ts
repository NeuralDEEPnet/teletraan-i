import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import timers from "node:timers/promises";
import { z } from "zod";
import { withStore, writeWhole } from "../store.ts";
import { askChat, askOllama, NoAnswer } from "./ask.ts";
import { givenIn, leastOf, shorten, sizeOf } from "./fit.ts";
import { isKey, isServiceName, openKeys, type Keys } from "./keys.ts";
import { clearedUp, didYouMean, rescued } from "./rescue.ts";
import { judge } from "./rest.ts";
import { isHere, isNear, knownSources, ownSource, ranked, serverOf, waysTo, type Model, type Setup, type Source } from "./sources.ts";
import { doneNow, itemsFor, messagesFor, pause, toolsFor, type Answer, type Asked, type Files, type Message } from "./translate.ts";

// The free pool: every AI that the person can use for nothing, in one place. A job goes to the first one that can take
// it, and on to the next when that one is used up. Each service gets one account, which is the person's own.

const settingsShape = z.object({
  sources: z.record(z.string(), z.object({
    isOn: z.boolean(), account: z.string().optional(), name: z.string().optional(), url: z.string().optional(), isOllama: z.boolean().optional(), keyAt: z.string().optional(), model: z.string().optional(),
    /** When the person last connected it. */
    addedAt: z.string().optional(),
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
  /**
   * Asks the person whether AIs of this service may learn from the project. Undefined if nobody was there to answer.
   * When `signal` says so, nobody needs an answer any more.
   */
  agree(source: Source, signal: AbortSignal): Promise<boolean | undefined>;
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
const tooTight = "Your task and what you wrote since fill almost all that it can hold. A new job with less in it works better.";
const addressOf = ({ url }: Source, setup: Setup | undefined) => url.replace("{account}", setup?.account ?? "");
const minutes = 60_000;
/** Cheap to ask, and the person can start one at any time. A list in the cloud hardly ever changes. */
const freshFor = (source: Source) => (source.kind === "here" ? 20_000 : 6 * 60 * minutes);
const time = (at: number) => {
  const isToday = new Date(at).toDateString() === new Date().toDateString();
  return new Date(at).toLocaleString([], { hour: "2-digit", minute: "2-digit", ...(!isToday && { weekday: "long" }) });
};
export const whereOf = ({ kind, name, url }: Source) => (kind !== "here" ? `at ${name}` : isHere(url) ? `on this computer, in ${name}` : `in your own network, at ${name}`);
/** What a yes to learning counts for. A service that the person added is another one when it has another address. */
const yesFor = ({ id, url, isOwn }: Source) => (isOwn ? `${id} ${url}` : id);
/** What the lists and rests of a service depend on. */
const markOf = (setup: Setup | undefined) => JSON.stringify([setup?.isOn, setup?.url, setup?.account, setup?.keyAt, setup?.model, setup?.addedAt]);
const nameOf = ({ source, model }: Route) => `${model.id} ${whereOf(source)}`;

/** Waits until a moment, and a little longer, because no two clocks are the same. */
const sleep = (until: number, signal: AbortSignal) => timers.setTimeout(Math.min(Math.max(0, until - Date.now()) + 200, 2 ** 31 - 1), undefined, { signal });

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
  /** How each one was set up when this window last looked. */
  readonly #marks = new Map<string, string>();
  /** Those whose key can be another one since then. */
  readonly #newKeys = new Set<string>();
  readonly #rests = new Map<string, Rest>();
  /** Questions about AIs that learn: open ones, and those with a no, which counts while this program runs. A yes is in the settings. */
  readonly #answers = new Map<string, Promise<boolean | "nobody" | "stopped">>();

  constructor({ folder = join(homedir(), ".teletraan"), keys = openKeys(folder), sources = knownSources }: PoolOptions = {}) {
    this.#file = join(folder, "pool.json");
    this.#keys = keys;
    this.#known = sources;
  }

  // ---------- What the person set up ----------

  async #settings(): Promise<Settings> {
    const text = await readFile(this.#file, "utf8").catch(({ code }: NodeJS.ErrnoException) => (code === "ENOENT" ? "{}" : ""));
    let settings: Settings;
    try {
      settings = settingsShape.parse(JSON.parse(text));
    } catch {
      throw new Error(`Teletraan I can't read the settings of the free pool in ${this.#file}. Mend that file, or delete it.`);
    }
    // The person can have changed something in any window.
    for (const id of new Set([...this.#marks.keys(), ...Object.keys(settings.sources)])) {
      const mark = markOf(settings.sources[id]);
      if (this.#marks.get(id) === mark) continue;
      this.#marks.set(id, mark);
      this.#newKeys.add(id);
      for (const known of [this.#lists, this.#last, this.#silent, this.#why]) known.delete(id);
      for (const route of this.#rests.keys()) if (route === id || route.startsWith(`${id}/`)) this.#rests.delete(route);
    }
    return settings;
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
    return this.#keys.get(id, this.#newKeys.delete(id));
  }
  async #askFor(source: Source, setup: Setup | undefined) {
    const key = await this.#keyOf(source, setup).catch(({ message }: Error) => {
      throw new NoAnswer(0, {}, message);
    });
    // Without it, the service would only say no, but it would get what the agent sends.
    if (!key && source.keyPage) throw new NoAnswer(401, {}, noKey);
    // Just now, the person can have given it another address, and this can be the key for that one.
    if (source.isOwn) {
      const now = (await this.#settings()).sources[source.id];
      if (!now?.isOn || now.url !== source.url) throw new NoAnswer(0, {}, "It was changed just now.");
    }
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
  async add(id: string, { key, account, url, name, signal }: { key?: string; account?: string; url?: string; name?: string; signal?: AbortSignal } = {}): Promise<Source> {
    const settings = await this.#settings();
    if (url !== undefined) {
      if (!isServiceName(id)) throw new Error("Give it a short name of small letters, such as my-server.");
      if (this.#known.some((source) => source.id === id)) throw new Error(`${id} is already the name of a service that Teletraan I knows.`);
      if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol) || new URL(url).username || new URL(url).search) throw new Error("That is not an address. One looks like https://api.example.com/v1");
      // Anybody on the way could read the key, and everything that agents send.
      if (new URL(url).protocol === "http:" && !isNear(url)) throw new Error("This address is not safe. Outside of your own network, it must begin with https://");
    }
    const before = settings.sources[id];
    let setup: Setup = { ...before, isOn: true, ...(account && { account }), ...(url && { url: url.replace(/\/+$/, ""), name, isOllama: false }) };
    let source = setup.url && url ? ownSource(id, setup) : this.#find(id, settings);
    if (source.needs && !source.needs.looks.test(setup.account ?? "")) throw new Error(`${source.name} also needs your ${source.needs.name}. ${source.needs.where}`);
    if (key !== undefined) {
      // People choose short ones for a server of their own.
      if (!isKey(key) || (source.keyPage && key.length < 8)) throw new Error("That doesn't look like a key. Copy it again, without anything before or after it.");
      if (source.refuses?.looks.test(key)) throw new Error(source.refuses.why);
    }
    // A key belongs to one address. The next one never gets it, also if it has the same name.
    const isMoved = url !== undefined && serverOf(setup.url) !== serverOf(before?.url);
    const ask = { key: key ?? (isMoved ? undefined : await this.#keyOf(source, before)), patience: 20_000, signal };
    if (source.keyPage && !ask.key) throw new Error(`${source.name} needs a key. Get one from ${source.keyPage}`);
    const unlessGivenUp = <T>(work: Promise<T>) => (signal ? unlessStopped(work, signal) : work);
    try {
      const ways = url === undefined ? [{ source, setup }] : waysTo(setup).map((setup) => ({ source: ownSource(id, setup), setup }));
      const tries = await unlessGivenUp(Promise.allSettled(ways.map(({ source, setup }) => source.models({ ...ask, url: addressOf(source, setup) }))));
      const at = tries.findIndex(({ status }) => status === "fulfilled");
      // If there is no way, a no to the key says the most, and a page that isn't there says the least.
      const noes = tries.flatMap((one) => (one.status === "rejected" ? [one.reason] : []));
      if (at < 0) throw noes.find(({ status }) => status === 401 || status === 403) ?? noes.find(({ status }) => status > 0 && status !== 404) ?? noes[0];
      ({ source, setup } = ways[at]!);
      if ((tries[at] as PromiseFulfilledResult<Model[]>).value.length === 0) throw new Error(`${source.name} has no model that can work as an agent.`);
      if (source.test) await unlessGivenUp(source.test({ ...ask, url: addressOf(source, setup) }));
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof NoAnswer)) throw error;
      if (error.status === 401 || error.status === 403 || (error.status === 400 && key)) throw new Error(`${source.name} doesn't take this key: ${error.message}`);
      throw new Error(`${source.name} doesn't answer: ${error.message}`);
    }
    signal?.throwIfAborted();
    // Nobody may ask the old address from here on, because the key is already the one for the new address.
    if (isMoved && before) await this.#change(({ sources }) => void (sources[id] = { ...before, isOn: false }));
    if (key !== undefined) {
      await this.#keys.set(id, key);
      setup.keyAt = new Date().toISOString();
    } else if (isMoved && before?.keyAt) {
      await this.#keys.remove(id);
      delete setup.keyAt;
    }
    // The person can have paid for more, or mended something, so what it said before no longer counts.
    setup.addedAt = new Date().toISOString();
    await this.#change(({ sources }) => (sources[id] = setup));
    this.#askAgain(id);
    return source;
  }

  /** A no to learning only counts for a service as it was. */
  #askAgain(id: string): void {
    for (const question of this.#answers.keys()) if (question.startsWith(`${id} `)) this.#answers.delete(question);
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
      for (const [project, allowed] of Object.entries(settings.mayLearn)) settings.mayLearn[project] = allowed.filter((one) => one !== id && !one.startsWith(`${id} `));
    });
    this.#askAgain(id);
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
    return source;
  }

  // ---------- Who takes a job ----------

  /** Everything that a job could go to, the best first. */
  async routes(wish?: string, hasBegun = false): Promise<Route[]> {
    const settings = await this.#settings();
    const sources = this.#sources(settings);
    const whole = wish?.trim() ?? "";
    const [, first = "", model] = /^([^/]*)\/?(.*)$/s.exec(whole) ?? [];
    const named = sources.find(({ id }) => id === first.toLowerCase());
    // The name of a model can begin like a service: OpenRouter has one that is called nvidia/nemotron.
    const isPossible = (source: Source) => this.#isOn(source, settings) && (source === named || (source.kind !== "named" && (!named || model !== "")));
    const lists = await Promise.all(sources.filter(isPossible).map(async (source): Promise<Route[]> => {
      const models = await this.#modelsFor(source, settings.sources[source.id], hasBegun);
      const usual = models.slice(0, source.kind === "here" ? 1 : modelsPerSource);
      const chosen = !whole || (source === named && !model) ? usual : models.filter(({ id }) => id === whole || (source === named && id === model));
      return chosen.map((model) => ({ id: `${source.id}/${model.id}`, source, model }));
    }));
    const all = lists.flat();
    if (all.length > 0 || !whole) return all;
    if (named && !this.#isOn(named, settings)) throw new PoolEmpty(`${named.name} is not connected. To connect it, type: /pool add ${named.id}`);
    throw new PoolEmpty(named ? this.#why.get(named.id) ?? `${named.name} has no ${model || "model that can work as an agent"} now.` : `There is no ${whole} in the free pool. To see what there is, type: /pool`);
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

  /**
   * Whether the person lets AIs of this service learn from this project. They are asked once, also if several agents get
   * here together. Once `over`, this job needs no answer any more, and the next one that does asks for itself.
   */
  async #mayLearn(source: Source, job: Job, over: AbortSignal): Promise<boolean | "nobody"> {
    const yes = yesFor(source);
    const question = `${yes} ${job.project}`;
    for (;;) {
      over.throwIfAborted();
      if ((await this.#settings()).mayLearn[job.project]?.includes(yes)) return true;
      let answer = this.#answers.get(question);
      if (!answer) {
        answer = job.agree(source, over).then(async (allow) => {
          if (over.aborted) return "stopped";
          if (allow) await this.#change(({ mayLearn }) => void (mayLearn[job.project] = [...new Set([...(mayLearn[job.project] ?? []), yes])]));
          return allow ?? "nobody";
        });
        this.#answers.set(question, answer);
        // Only a no of the person stays here. A yes is in the settings, so that they can take it back in any window.
        const forget = () => void (this.#answers.get(question) === answer && this.#answers.delete(question));
        answer.then((said) => said === false || forget(), forget);
      }
      const said = await unlessStopped(answer, over);
      // The one who asked was stopped before anybody answered. Then the next one asks.
      if (said !== "stopped") return said;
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
    /** What was left out for each one that can't hold it. It stays out, because an AI is slow when the beginning changes each time. */
    const leftOut = new Map<string, Set<string>>();
    /** Those that take nothing but the plainest question. */
    const plain = new Set<string>();
    /** Those that don't take this conversation at all, why, and until when nobody asks them again. */
    const refused = new Map<string, { said: string; until: number }>();
    /** The same for those that failed again and again. */
    const broken = new Map<string, { said: string; until: number }>();
    /** How much one took at most, in our tokens, if that was less than it says itself. */
    const most = new Map<string, number>();
    /** What each one answered last, if that could be an example. */
    const unsure = new Map<string, { question: AskedFor; answer: Answer }>();
    /** Services for which nobody was there to say yes or no. */
    const absent = new Set<string>();
    let length = 0;
    /** The other calls of the last answer, and the one that has to be done before them. */
    let rest: { items: ReturnType<typeof itemsFor>; id: string; filled: number } | undefined;
    const nextOf = (items: ReturnType<typeof itemsFor>, filled: number): Answered | undefined => {
      const { value } = items.next();
      const id = value?.at(-1)?.call_id as string | undefined;
      rest = id ? { items, id, filled } : undefined;
      return value && { items: value, filled };
    };
    /** Whether anybody was asked yet. */
    let hasBegun = false;
    /** How many steps were done since the last time that the conversation was summed up, and how often that were too few. */
    let [steps, inVain] = [Infinity, 0];
    /** Whether Codex should sum up next, and whether it is leaving out things for that, because all of it is too long. */
    let [isPaused, isShrinking] = [false, false];

    const choose = (routes: Route[], skipped: Map<string, string>, needsYes: (route: Route) => boolean): Route | undefined => {
      const usable = routes.filter((route) => !skipped.has(route.id) && !this.#restOf(route.source, route.id));
      const same = usable.find(({ id }) => id === current?.id);
      // It stays with one for a while, because a change costs time, and then goes back to a better one.
      return same && Date.now() - current!.since < 3 * minutes && !(needsYes(same) && !needsYes(usable[0]!)) ? same : usable[0];
    };

    /** Asks one. Without `isTight`, it has to have room for some steps besides the task itself. */
    const askOne = async ({ source, model, id }: Route, question: AskedFor, isTight: boolean) => {
      const { input, tools } = question;
      const { signal } = job;
      if (source.kind === "here" && model.room < 8000) throw new NoAnswer(413, {}, `It can only hold ${model.room.toLocaleString("en")} tokens now, which is too little for an agent. Load it again with a larger context, such as ${(32_768).toLocaleString("en")}`);
      const offered = toolsFor(tools, model.sees === true);
      const spoken = messagesFor(input, { route: plain.has(id) ? "" : id, sees: model.sees === true, asked });
      const messages = source.adapt?.(spoken) ?? spoken;
      // This only counts once it answered. Otherwise, one with little room would make all others forget.
      const out = new Set(leftOut.get(id));
      const fit = () => {
        const room = Math.min(model.room, source.most ?? Infinity, most.get(id) ?? Infinity);
        const fits = room - sizeOf(offered) - Math.min(4096, room / 6);
        const forWork = fits - givenIn(messages);
        const isCramped = forWork < Math.max(2000, fits / 5);
        if (isCramped && !isTight) throw new NoAnswer(413, {}, tooTight);
        const sent = shorten(messages, fits, out);
        if (!sent) throw new NoAnswer(413, {}, isCramped ? tooTight : "This is too long for it.");
        return { sent, fits, forWork, isCramped };
      };
      let { sent, fits, forWork, isCramped } = fit();

      const setup = (await this.#settings()).sources[source.id];
      // It can take minutes to load a model, or to read a long conversation without a graphics card.
      const ask = { ...(await this.#askFor(source, setup)), signal, patience: source.kind === "here" ? 30 * minutes : 5 * minutes };
      if (source.prepare) await unlessStopped(source.prepare(ask, model), signal);
      const hear = (messages: Message[]) => (source.isOllama ? askOllama(ask, model.id, messages, offered, model.room) : askChat(ask, model.id, messages, offered, source.extra?.(model)));

      // If it only could not take the second question, there is no need to ask the first one again.
      let answer = unsure.get(id)?.question === question ? unsure.get(id)!.answer : undefined;
      while (!answer) {
        try {
          answer = await hear(sent);
        } catch (error) {
          const less = Math.min(most.get(id) ?? Infinity, sizeOf(sent) + sizeOf(offered)) * 0.75;
          if (!(error instanceof NoAnswer) || judge(error, source.id).kind !== "too long" || less < 3000) throw error;
          // Our count is a guess, and it counted more. With less, it can work.
          most.set(id, less);
          ({ sent, fits, forWork, isCramped } = fit());
        }
      }
      /** Says something to it about its answer. Undefined if nothing more fits. */
      const reply = async (said: string, words: string): Promise<Answer | undefined> => {
        const added: Message[] = [{ role: "assistant", content: said }, { role: "user", content: words }];
        const again = shorten(messages, fits - sizeOf(added), out);
        return again && hear([...again, ...added]).catch((error: Error) => {
          // After any other trouble, somebody has to answer all of it again: this can be a job in the middle of its work.
          if (signal.aborted || !(error instanceof NoAnswer) || judge(error, source.id).kind !== "too long") throw error;
          return undefined;
        });
      };
      for (let parts = 1; parts <= 3 && answer.isCut && answer.calls.length === 0 && answer.text.trim(); parts++) {
        const more: Answer | undefined = await reply(answer.text, "Your answer was too long, so its end was cut off. Go on exactly where it stops, and don't repeat anything.");
        // Nothing more fits. What is there is better than nothing.
        if (!more) break;
        answer = { ...more, text: answer.text + more.text };
      }
      let clear = rescued(answer, offered);
      if (clear?.isUnsure) {
        unsure.set(id, { question, answer });
        const second = await reply(answer.text, didYouMean);
        unsure.delete(id);
        // Another one can have more room, or Codex sums up first.
        if (!second) throw new NoAnswer(413, {}, tooTight);
        clear = clearedUp(answer, second, offered);
      }
      if (!clear) throw new NoAnswer(502, {}, "It wanted to use a tool, but not in a way that anybody understands.");
      if (!clear.text.trim() && clear.calls.length === 0) throw new NoAnswer(502, {}, answer.isCut ? "It thought for so long that no room was left for an answer." : "It answered nothing.");
      if (answer.isCut && clear.calls.length === 0) clear.text += "\n\n(This answer got too long, so its end is missing.)";
      leftOut.set(id, out);
      // Codex sums up a conversation when it fills nine tenths of what it believes to have. It doesn't know which AI is there
      // now, and what is left out for that one. So it hears how full that one is with this answer, and sums up in time. The
      // task itself doesn't count, because it stays: otherwise, a long one would be summed up again after every step. If
      // there is hardly more room than for the task, only a question that doesn't fit has it sum up.
      const least = leastOf([...messages, { role: "assistant", content: clear.text, tool_calls: clear.calls }], forWork / 4);
      const fullness = isCramped ? 0 : 1 - (fits - least) / forWork;
      const before = [...input.map((item) => (typeof item.arguments === "string" ? item.arguments : "")), ...[...asked.values()].map(({ given }) => given)].join("\n");
      return nextOf(itemsFor(clear, id, { ...job, asked, before }), Math.round(Math.min(1, Math.max(0, fullness * 1.25)) * job.room))!;
    };

    const answerTo = async (question: AskedFor, over: AbortSignal): Promise<Answered> => {
      // After Codex summed up the conversation, it is another one.
      if (question.input.length < length * 0.7) refused.clear();
      length = question.input.length;
      // Only for that, Codex offers no tools.
      const isSummary = !question.tools?.length;
      if (isSummary && steps < 3 && inVain >= 3) throw new PoolEmpty("This job is too long for this AI. It only sums up what it did, again and again. A new job with a smaller task works better.");
      const began = Date.now();
      /** Who can't answer this one, and why. */
      const skipped = new Map([...refused, ...broken].filter(([, { until }]) => until > began).map(([id, { said }]) => [id, said]));
      const tooLong = new Set<string>();
      const tight = new Set<string>();
      let isTight = false;
      /** How often each one failed now, and how long that took. */
      const failed = new Map<string, { times: number; took: number }>();
      /** How often it waited for one that is back soon. */
      let waits = 0;
      /** Whether the person was asked for a yes. */
      let isAsking = false;
      /** Whether there is something that Codex can sum up or leave out. */
      const hasWork = question.input.some(({ type }) => type === "function_call" || type === "custom_tool_call");
      const giveBreak = (id: string, said: string) => {
        skipped.set(id, said);
        broken.set(id, { said, until: Date.now() + 5 * minutes });
      };
      const tryAgain = (ids: string[]) => ids.forEach((id) => [skipped, failed, broken].forEach((list) => list.delete(id)));
      const waitUntil = async (soonest: number) => {
        if (waits++ === 0 && soonest - Date.now() > 10_000) job.tell(`${reason} No other AI in the pool is free now. Goes on in ${Math.ceil((soonest - Date.now()) / 1000)} seconds.`.trim());
        await sleep(soonest, job.signal);
      };
      for (;;) {
        const all = await unlessStopped(this.routes(job.wish, hasBegun), job.signal);
        // What needs a yes from the person comes last, because they can be away.
        const allowed = (await this.#settings()).mayLearn[job.project] ?? [];
        const needsYes = ({ source, model }: Route) => (model.learns === true || source.learns === "maybe") && !allowed.includes(yesFor(source));
        const routes = [...all.filter((route) => !needsYes(route)), ...all.filter(needsYes)];
        const route = choose(routes, skipped, needsYes);
        if (!route || (needsYes(route) && !isAsking)) {
          const left = routes.filter((other) => !skipped.has(other.id) && !(route && needsYes(other)));
          const resting = left.flatMap((route) => this.#restOf(route.source, route.id) ?? []);
          // One of them is back just now.
          if (resting.length < left.length) continue;
          const soonest = Math.min(...resting.map(({ until }) => until));
          // Many limits only count a minute.
          if (soonest - Date.now() < 90_000 && waits < 6 && !isShrinking) {
            await waitUntil(soonest);
            continue;
          }
          if (tight.size > 0 && !isTight) {
            isTight = true;
            for (const id of tight) for (const list of [skipped, tooLong]) list.delete(id);
            continue;
          }
          // This happens when a larger one is used up: those that are left can't hold all of it. Codex only sums up between two
          // steps, so it gets one that does nothing. If the summary itself is too long, Codex leaves out the oldest things.
          if (tooLong.size > 0 && hasWork && !isSummary && !isPaused && steps > 0) {
            isPaused = true;
            return { items: [pause()], filled: job.room };
          }
          const nobody = () => nobodyLeft({ routes, resting, skipped, isNamed: job.wish !== undefined, isTooLong: tooLong.size > 0 });
          if (tooLong.size > 0 && hasWork && isSummary) {
            isShrinking = true;
            throw nobody();
          }
          if (!route) {
            if (routes.length === 0) throw new PoolEmpty(this.#whyNobody());
            const untried = [...broken.keys()].filter((id) => skipped.has(id) && !failed.has(id));
            if (untried.length === 0) throw nobody();
            tryAgain(untried);
            continue;
          }
        }
        const { source } = route;
        if (needsYes(route)) {
          isAsking = true;
          const free = Math.min(...routes.filter((other) => !needsYes(other)).flatMap((other) => (skipped.has(other.id) ? broken.get(other.id)?.until ?? [] : this.#restOf(other.source, other.id)?.until ?? 0)));
          // The person can be away for hours. If one that needs no yes is back before that, the job goes on with it.
          const isOver = new AbortController();
          const back = free === Infinity ? [] : [sleep(free, isOver.signal).then(() => "back" as const, () => "back" as const)];
          const said = absent.has(source.id) ? "nobody" : await Promise.race([this.#mayLearn(source, job, over), ...back]).finally(() => isOver.abort());
          job.signal.throwIfAborted();
          if (said === "back") tryAgain([...broken].filter(([, { until }]) => until <= Date.now()).map(([id]) => id));
          if (said === "nobody") absent.add(source.id);
          const why = said === "nobody" ? `Nobody was there to allow AIs from ${source.name} that may learn from this project.` : `You didn't want AIs from ${source.name} that may learn from this project. That counts until Teletraan I starts again.`;
          if (said === "nobody" || said === false) routes.filter((other) => other.source === source && needsYes(other)).forEach(({ id }) => skipped.set(id, why));
          // Meanwhile, the person can have changed something, so it looks again who is there.
          continue;
        }
        const isNew = route.id !== current?.id;
        // Otherwise, nobody could tell this from an agent that is stuck.
        const slow = isNew && source.kind === "here" ? setTimeout(() => job.tell(`Waits for ${nameOf(route)}. The first answer can take some minutes, above all without a graphics card.`), 10_000) : undefined;
        const start = Date.now();
        try {
          hasBegun = true;
          const answered = await askOne(route, question, isTight);
          this.#rests.delete(route.id);
          this.#rests.delete(source.id);
          broken.delete(route.id);
          if (isNew) job.tell(current ? `${reason} Goes on with ${nameOf(route)}.`.trim() : `Works with ${nameOf(route)}.`);
          // Also if it is the same one, but a better one was asked in vain. That one gets its next chance later.
          if (isNew || failed.size > 0) current = { id: route.id, since: Date.now() };
          if (isSummary) [steps, inVain] = [0, steps < 3 ? inVain + 1 : 0];
          else steps++;
          [isPaused, isShrinking] = [false, false];
          return answered;
        } catch (error) {
          job.signal.throwIfAborted();
          if (!(error instanceof NoAnswer)) throw error;
          const now = Date.now();
          const tries = this.#noes([route.id, source.id], start);
          const verdict = judge(error, source.id, tries);
          // Somebody closed it, or it crashed. The words for that in Node help nobody.
          const isClosed = source.kind === "here" && error.status === 0 && /hang up|aborted|ECONN(REFUSED|RESET)/i.test(error.message);
          const said = isClosed ? `${nameOf(route)} doesn't answer. Is ${source.name} still open?` : `${nameOf(route)} ${error.status === 0 ? "doesn't answer" : "says"}: ${error.message.replace(/[.:]?$/, ".")}`;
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
            // One that says so again and again has to wait longer than it wants, so that others get their turn.
            this.#letRest(verdict.isAll ? source.id : route.id, { until: Math.max(verdict.until, now + Math.min(1000 * 2 ** tries, minutes)), why: "used up", said: reason }, tries);
          } else if (verdict.kind === "trouble") {
            // The person can start one on this computer again at any time.
            this.#letRest(route.id, { until: now + Math.min(15_000 * 2 ** tries, source.kind === "here" ? minutes : 10 * minutes), why: "trouble", said }, tries);
            if (count.times >= 4 || count.took > 4 * minutes) giveBreak(route.id, said);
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
            if (count.times >= 2) giveBreak(route.id, said);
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
    return async (question) => {
      // If anything else came in between, such as a word of the person, the AI decides again. It only hears of what was done.
      const [given, id] = [rest, doneNow(question.input)];
      rest = undefined;
      const next = given && given.id === id ? nextOf(given.items, given.filled) : undefined;
      if (next) return next;
      const isAnswered = new AbortController();
      try {
        return await answerTo(question, AbortSignal.any([job.signal, isAnswered.signal]));
      } finally {
        // Somebody could still wait for a yes that this job no longer needs.
        isAnswered.abort();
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
