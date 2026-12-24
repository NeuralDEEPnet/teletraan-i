import { isIPv4 } from "node:net";
import { totalmem } from "node:os";
import { read, send, all, askChat, NoAnswer, type Question } from "./ask.ts";
import type { Message } from "./translate.ts";

// Where the free pool gets its AIs from. What is said here about each service was read in its own terms on this day.
// These change often, so read them again before you change something here. docs/free-ais.md says more.
export const termsRead = "2026-12-24";

/** One model that can take a job. */
export interface Model {
  id: string;
  /** How much it can hold at once, in tokens. */
  room: number;
  /** Whether it can look at pictures. */
  sees?: boolean;
  /** Whether whoever runs it may use what an agent sends to train AI. Then the person is asked once for each project. */
  learns?: boolean;
}

/** What the person set up for a service. None of it is secret. */
export interface Setup {
  isOn: boolean;
  /** Which account it is, for a service that has that in its address. */
  account?: string;
  /** For one that the person added: what it is called, and where it is. */
  name?: string;
  url?: string;
  /** Whether that is an Ollama, which has a language of its own. */
  isOllama?: boolean;
  /** When the person gave its key, if it has one. By this, another window knows that there is a new one. */
  keyAt?: string;
  /** When the person last connected it. */
  addedAt?: string;
  /** The model that the person wants from it. */
  model?: string;
}

type Ask = Omit<Question, "body">;

export interface Source {
  id: string;
  name: string;
  /**
   * "here" runs on this computer or in this home. "free" is an allowance that a service gives out for this. "named" only gets a job
   * if the person names it, because it costs money, or because its terms only allow a trial.
   */
  kind: "here" | "free" | "named";
  url: string;
  /** Whether the person added it by its address. It can need a key, but doesn't have to. */
  isOwn?: true;
  /** Whether it speaks Ollama's own language, and not the one that most speak. */
  isOllama?: true;
  /** What is free, in a few words. */
  gives?: string;
  /** Whether it may use what an agent sends to train AI. "asks" if only some of its models do. The person is asked before anything goes to one that may. */
  learns: "no" | "maybe" | "asks";
  /** The same for people, as a sentence, and what else they should know before they use it. */
  about?: string;
  terms?: string;
  /** Where the person gets a key. */
  keyPage?: string;
  /** Something that its address needs besides the key. */
  needs?: { name: string; looks: RegExp; where: string };
  /** Looks like a key that can do too much. */
  refuses?: { looks: RegExp; why: string };
  /** Never sends more than this at once, because the free allowance is smaller than what the model could hold. */
  most?: number;
  /** Models to use, the best first. Without a list from the service, these are all. */
  wanted?: (string | RegExp)[];
  /** Asks which models there are now. */
  models(ask: Ask): Promise<Model[]>;
  /** Makes sure that the key works, if a look at the models doesn't tell. */
  test?(ask: Ask): Promise<void>;
  /** Gets a model ready before it is asked. */
  prepare?(ask: Ask, model: Model): Promise<void>;
  /** What to send besides the usual. */
  extra?(model: Model): Record<string, unknown>;
  /** Changes what only this service wants in another way. */
  adapt?(messages: Message[]): Message[];
  /** Says how much of today's allowance is used, if it tells. */
  left?(ask: Ask): Promise<{ used: number; of: number } | undefined>;
}

/** Whether something can hold a conversation. Lists also name models for pictures, speech and search. */
const isTalker = (id: string) => !/embed|rerank|whisper|tts|stt|audio|speech|voice|image|video|music|lyria|veo|guard|safety|moderation|ocr|transcri|translat|parse|detector|reward|starcoder|gliner|nv-?clip|live|realtime|bge-|robotics|computer-use|deep-research|antigravity/i.test(id);

const usual = 32_768;
/** What each program calls it. */
const roomOf = (model: any): number => Number(model.loaded_context_length ?? model.meta?.n_ctx ?? model.max_model_len ?? model.context_length ?? model.context_window ?? model.max_context_length) || usual;

/** Asks in the way that almost all of them understand. */
async function listed(ask: Ask): Promise<any[]> {
  const { data } = await read({ ...ask, url: `${ask.url}/models` });
  if (!Array.isArray(data)) throw new NoAnswer(0, {}, "What came back is not a list of models.");
  return data.filter(({ id }) => typeof id === "string");
}
const usualModels = async (ask: Ask): Promise<Model[]> =>
  (await listed(ask)).filter(({ id }) => isTalker(id)).map((model) => ({ id: model.id, room: roomOf(model), sees: model.architecture?.input_modalities?.includes("image") ?? model.supports_vision ?? false }));

const versionOf = (id: string) => [...id.matchAll(/\d+/g)].map(([number]) => number.padStart(5, "0")).join(".");
/** Puts the wanted models first, and newer ones before older ones. Those that may learn come last. */
export function ranked(models: Model[], wanted: (string | RegExp)[] = []): Model[] {
  const place = ({ id }: Model) => {
    const at = wanted.findIndex((want) => (typeof want === "string" ? want === id : want.test(id)));
    return at < 0 ? wanted.length : at;
  };
  return [...models].sort((a, b) => Number(a.learns ?? false) - Number(b.learns ?? false) || place(a) - place(b) || versionOf(b.id).localeCompare(versionOf(a.id)));
}

const gigabyte = 1024 ** 3;
/** How much of a conversation a model on this computer should hold. More takes more memory, and with less an agent forgets too soon. */
export const roomHere = (memory = totalmem()): number => (memory > 40 * gigabyte ? 65_536 : memory > 11 * gigabyte ? 32_768 : 16_384);

/** A model for this computer, for somebody who has none yet. Each of the two smaller ones found and mended a bug on a computer without a graphics card. */
export const fitting = (memory = totalmem()): { model: string; gigabytes: number } | undefined =>
  memory > 40 * gigabyte ? { model: "qwen3.8:27b", gigabytes: 18 } : memory > 14 * gigabyte ? { model: "mimo-v2.6:9b", gigabytes: 7 } : memory > 7 * gigabyte ? { model: "qwen3.5:4b", gigabytes: 3 } : undefined;

/** Ollama says of each model what it can do. Its models in the cloud cost money, so they are left out. */
async function ollamaModels(ask: Ask): Promise<Model[]> {
  const [{ models }, { models: loaded = [] }] = await Promise.all(["tags", "ps"].map((list) => read({ ...ask, url: `${ask.url}/api/${list}` })));
  if (!Array.isArray(models)) throw new NoAnswer(0, {}, "What came back is not a list of models.");
  return models
    .filter(({ name, remote_model, remote_host, capabilities }: any) => !remote_model && !remote_host && !/[:-]cloud$/.test(name) && (capabilities === undefined || capabilities.includes("tools")))
    .map(({ name, details, capabilities }: any) => {
      const most = details?.context_length ?? Infinity;
      const now = loaded.find((model: any) => model.name === name)?.context_length ?? 0;
      // To load it again with another size takes long, so one that is there with more keeps it.
      return { id: name, room: Math.min(most, Math.max(roomHere(), now)), sees: capabilities?.includes("vision") };
    });
}

const lmStudioList = (url: string) => url.replace(/\/v1$/, "/api/v1/models");
async function lmStudioModels(ask: Ask): Promise<Model[]> {
  const { models = [] } = await read({ ...ask, url: lmStudioList(ask.url) });
  return models.filter(({ type, capabilities }: any) => type === "llm" && capabilities?.trained_for_tool_use !== false).map(({ key, max_context_length, loaded_instances = [], capabilities }: any) => ({
    id: loaded_instances[0]?.id ?? key,
    room: loaded_instances[0]?.config?.context_length ?? Math.min(max_context_length ?? Infinity, roomHere()),
    sees: capabilities?.vision === true,
  }));
}

/** What LM Studio loads right now. Without this, it would load a model twice for two agents. */
const loading = new Map<string, Promise<void>>();
/** Has LM Studio load a model with enough room for an agent. By itself, it would give it only as much as a short chat needs. */
function loadThere({ url, patience }: Ask, { id, room }: Model): Promise<void> {
  const list = lmStudioList(url);
  const load = async () => {
    const { models = [] } = await read({ url: list });
    const isLoaded = models.some(({ key, loaded_instances: loaded = [] }: any) => (key === id && loaded.length > 0) || loaded.some((one: any) => one.id === id));
    if (!isLoaded) await read({ url: `${list}/load`, body: { model: id, context_length: room }, patience });
  };
  const work = loading.get(`${list} ${id}`) ?? load().finally(() => loading.delete(`${list} ${id}`));
  loading.set(`${list} ${id}`, work);
  return work;
}

const localWanted = [/^muse-glimmer/, /^qwen3\.8/, /^qwen4/, /^devstral/, /^gpt-oss/, /^mimo/, /^qwen3\.5/, /^glm/, /^gemma4/, /^granite4/];

/** Programs that run AIs on the person's own computer, by where they answer. */
const here: Source[] = [
  { id: "ollama", name: "Ollama", kind: "here", url: "http://127.0.0.1:11434", isOllama: true, learns: "no", wanted: localWanted, models: ollamaModels },
  { id: "lmstudio", name: "LM Studio", kind: "here", url: "http://127.0.0.1:1234/v1", learns: "no", wanted: localWanted.map(({ source }) => new RegExp(source.slice(1))), models: lmStudioModels, prepare: loadThere },
  {
    id: "llamacpp", name: "llama.cpp", kind: "here", url: "http://127.0.0.1:9931/v1", learns: "no",
    async models(ask) {
      // Something else can be on this port, and this is an address that only llama.cpp has.
      await read({ ...ask, url: ask.url.replace(/\/v1$/, "/props") });
      return usualModels(ask);
    },
  },
  {
    id: "jan", name: "Jan", kind: "here", url: "http://127.0.0.1:1337/v1", learns: "no",
    // It also lists models that the person uses in the cloud.
    models: async (ask) => (await listed(ask)).filter(({ id, owned_by }) => owned_by !== "remote" && isTalker(id)).map((model) => ({ id: model.id, room: 16_384 })),
  },
  { id: "docker", name: "Docker Model Runner", kind: "here", url: "http://127.0.0.1:12434/engines/v1", learns: "no", models: async (ask) => (await usualModels(ask)).map((model) => ({ ...model, room: Math.min(model.room, 16_384) })) },
];

/** Makes sure that each step has the mark that Google wants to see again. A step that another AI took has none, and Google says to put this there. */
export function withMarks(messages: Message[]): Message[] {
  const since = messages.findLastIndex(({ role }) => role === "user");
  return messages.map((message, index) => {
    const [first, ...others] = message.tool_calls ?? [];
    if (index < since || !first || (first.extra_content as any)?.google?.thought_signature) return message;
    return { ...message, tool_calls: [{ ...first, extra_content: { google: { thought_signature: "skip_thought_signature_validator" } } }, ...others] };
  });
}

/** Free allowances that services give out themselves, for people with an account and a key of their own. */
const free: Source[] = [
  {
    id: "openrouter", name: "OpenRouter", kind: "free", url: "https://openrouter.ai/api/v1", learns: "asks",
    gives: "50 requests a day, with models from many makers. 1,000 a day after you once bought credit for 10 dollars.",
    about: "It passes what you send on to other services. Teletraan only lets it use those that promise to keep nothing. Before it uses one that may learn from your files, it asks you, once for each project.",
    terms: "https://openrouter.ai/docs/guides/privacy/provider-logging", keyPage: "https://openrouter.ai/keys",
    extra: ({ learns }) => (learns ? {} : { provider: { data_collection: "deny" } }),
    wanted: [/glm-5.*:free$/, "particle-ai/particle-1:free", /intellect.*:free$/, /flint.*:free$/, /nemotron.*(ultra|super).*:free$/, /gemma-4-31b.*:free$/],
    async models({ url, signal, patience }) {
      const ask = { signal, patience };
      // Everybody can read both lists. The second one names who promises to keep nothing.
      const [models, { data: keepNothing = [] }] = await Promise.all([listed({ ...ask, url }), read({ ...ask, url: `${url}/endpoints/zdr` }).catch(() => ({}))]);
      const safe = new Set(keepNothing.map(({ model_id }: any) => model_id));
      return models
        // A name that begins like this only points to another one. The others are too small for an agent.
        .filter(({ id, supported_parameters = [], pricing }) => id.endsWith(":free") && !id.startsWith("~") && Number(pricing?.prompt) === 0 && supported_parameters.includes("tools") && isTalker(id) && !/toolcall|-1\.7b|nano/.test(id))
        .map((model) => ({ id: model.id, room: roomOf(model), sees: model.architecture?.input_modalities?.includes("image") ?? false, learns: !safe.has(model.id) }));
    },
    test: async (ask) => void (await read({ ...ask, url: `${ask.url}/key` })),
    async left(ask) {
      const { data } = await read({ ...ask, url: `${ask.url}/key` });
      const { used, limit } = data?.free_model_daily_requests ?? {};
      return typeof used === "number" && limit > 0 ? { used, of: limit } : undefined;
    },
  },
  {
    id: "cloudflare", name: "Cloudflare Workers AI", kind: "free", url: "https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1", learns: "no",
    gives: "10,000 of its units a day, which is one short job.",
    about: "This is only free with a free plan. On a paid plan, Cloudflare charges for what goes beyond it, and Teletraan can't tell. It says that it doesn't train on what you send.",
    terms: "https://developers.cloudflare.com/workers-ai/platform/data-usage/", keyPage: "https://dash.cloudflare.com/?to=/:account/ai/workers-ai",
    needs: { name: "account id", looks: /^[0-9a-f]{32}$/, where: "It is on the same page, under Use REST API." },
    refuses: { looks: /^cfk_/, why: "That key can do everything in your Cloudflare account. Make one that is only for Workers AI." },
    // Its whole list also has models that cost money on this plan.
    models: async () => [
      { id: "@cf/zai-org/glm-4.7-flash", room: 131_072 }, { id: "@cf/google/gemma-4-26b-a4b-it", room: 256_000, sees: true },
      { id: "@cf/qwen/qwen3.8-27b", room: 262_144 }, { id: "@cf/openai/gpt-oss-120b", room: 128_000 },
    ],
    test: async (ask) => void (await read({ ...ask, url: ask.url.replace(/\/v1$/, "/models/search?per_page=1") })),
  },
  {
    id: "groq", name: "Groq", kind: "free", url: "https://api.groq.com/openai/v1", learns: "no", most: 7_500,
    gives: "Very fast, but only for the first steps of a small job: 8,000 tokens a minute, and 100 requests a day for each model.",
    about: "This is only free with a free plan. On a paid plan, Groq charges for each use, and Teletraan can't tell. It says that it doesn't train on what you send.",
    terms: "https://console.groq.com/docs/legal/services-agreement", keyPage: "https://console.groq.com/keys",
    wanted: ["openai/gpt-oss-120b", /qwen/, "openai/gpt-oss-20b"],
    models: async (ask) => (await usualModels(ask)).filter(({ id }) => /gpt-oss|qwen|glm|kimi|deepseek/.test(id)),
  },
];

/** Asks for one word, for a service where nothing else tells whether a key works. */
async function greet({ url, ...ask }: Ask, model: string): Promise<void> {
  const answer = await send({ ...ask, url: `${url}/chat/completions`, patience: 60_000, body: { model, messages: [{ role: "user", content: "Say hi." }], max_tokens: 8 } });
  const body = await all(answer, 100_000);
  // Any other trouble says nothing about the key.
  if (answer.statusCode === 401 || answer.statusCode === 403) throw new NoAnswer(answer.statusCode, answer.headers, body, ask.key);
}

/** One that costs money for each use, and needs nothing special. */
const paid = (id: string, name: string, url: string, keyPage: string, learns: Source["learns"], about: string, wanted?: Source["wanted"]): Source => ({ id, name, kind: "named", url, keyPage, learns, about: `It costs money for each use. ${about}`, wanted, models: usualModels });
/** Services that cost money for each use, or that only allow a trial. The person can still connect one, and name it for a job. */
const named: Source[] = [
  {
    id: "google", name: "Google AI Studio", kind: "named", learns: "maybe", url: "https://generativelanguage.googleapis.com/v1beta/openai", keyPage: "https://aistudio.google.com/apikey", terms: "https://ai.google.dev/gemini-api/terms",
    about: "Gemini with a key. In the EU, Iceland, Liechtenstein, Norway, Switzerland and the UK, Google allows this only with billing switched on, so it costs money. Elsewhere it has a free allowance, and then Google may learn from what you send.",
    wanted: [/^gemini-[\d.]+-flash$/, /^gemini-(helium|4)/, /^gemini-[\d.]+-flash-lite$/],
    async models(ask) {
      return (await listed(ask)).map(({ id }) => id.replace(/^models\//, "")).filter((id) => /^(gemini|gemma-4)/.test(id) && isTalker(id) && !/preview|latest|exp|-\d{3}$/.test(id)).map((id) => ({ id, room: 1_000_000, sees: true }));
    },
    adapt: withMarks,
  },
  {
    id: "nvidia", name: "NVIDIA", kind: "named", learns: "maybe", url: "https://integrate.api.nvidia.com/v1", keyPage: "https://build.nvidia.com/settings/api-keys",
    terms: "https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf",
    about: "Large models, free, but only to try them out. NVIDIA doesn't allow it for real work, and may use what you send to improve its AI. Don't send anything confidential.",
    wanted: [/kimi-k3/, /glm-5/, /nemotron-3-ultra/, /minimax-m3/, /step-5/, /inkling/, /nemotron-3.*super/, /laguna/, /qwen4/],
    models: async (ask) => (await usualModels(ask)).filter(({ id }) => /kimi|glm|nemotron-3|minimax|step-5|inkling|laguna|qwen4|gpt-oss/.test(id) && !/nano|omni/.test(id)),
    test: (ask) => greet(ask, "nvidia/nemotron-3-ultra-550b-a55b"),
  },
  paid("mistral", "Mistral", "https://api.mistral.ai/v1", "https://console.mistral.ai/api-keys", "maybe", "In the EU, only businesses can use this. It may train on what you send until you switch that off in its settings.", [/^mistral-large/, /^mistral-medium/]),
  paid("deepseek", "DeepSeek", "https://api.deepseek.com/v1", "https://platform.deepseek.com/api_keys", "maybe", "It keeps what you send in China, and may use it to improve its AI."),
  paid("kimi", "Kimi", "https://api.moonshot.ai/v1", "https://platform.kimi.ai/console/api-keys", "maybe", "It may use what you send to improve its AI.", [/^kimi-k3\.1-pro$/, /^kimi-k3$/]),
  paid("grok", "Grok", "https://api.grok.com/v1", "https://console.x.ai/team/default/api-keys", "no", "It says that it doesn't train on what you send. It is made for businesses.", [/^grok-4\.\d$/]),
  paid("huggingface", "Hugging Face", "https://router.huggingface.co/v1", "https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained", "maybe", "It passes what you send on to another service, whose own rules count."),
  paid("cerebras", "Cerebras", "https://api.cerebras.ai/v1", "https://cloud.cerebras.ai", "no", "It says that it doesn't train on what you send."),
  paid("together", "Together AI", "https://api.together.ai/v1", "https://api.together.ai/settings/projects/~current/api-keys", "no", "It says that it doesn't train on what you send."),
  paid("fireworks", "Fireworks AI", "https://api.fireworks.ai/inference/v1", "https://app.fireworks.ai/settings/users/api-keys", "no", "It says that it doesn't train on what you send."),
];

export const knownSources: Source[] = [...free, ...here, ...named];

/** Whether an address is on this computer. */
export const isHere = (url: string): boolean => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(new URL(url).hostname);

/** Whether an address is on this computer or in the person's own network. */
export function isNear(url: string): boolean {
  const { hostname } = new URL(url);
  // A name on the internet can begin like such a number.
  return hostname === "localhost" || hostname.endsWith(".local") || /^\[(::1|f[cd][0-9a-f]{2}:.*|fe[89ab][0-9a-f]:.*)\]$/.test(hostname) || isIPv4(hostname) && /^(127|10)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^169\.254\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(hostname);
}

/** An address without what most of them have at its end. With and without it, it is the same server. */
export const serverOf = (url: string | undefined): string | undefined => url?.replace(/\/v1$/, "");

/**
 * What an address in the person's own network can stand for, the best first. It can be an Ollama, also on another computer
 * in the same home. That one also speaks as the others do, but then it cuts long questions without a word. And people
 * often leave out the end of an address.
 */
export function waysTo(setup: Setup): Setup[] {
  const { url = "" } = setup;
  if (!isNear(url)) return [setup];
  return [{ ...setup, url: serverOf(url), isOllama: true }, setup, ...(url === serverOf(url) ? [{ ...setup, url: `${url}/v1` }] : [])];
}

/** A service that the person added by its address. */
export function ownSource(id: string, { name = id, url = "", isOllama = isNear(url) && url === serverOf(url) }: Setup): Source {
  const near = isNear(url);
  return { id, name, isOwn: true, kind: near ? "here" : "named", url, learns: near ? "no" : "maybe", ...(!near && { about: "You added this one yourself, so Teletraan I doesn't know its terms, or what it costs." }), ...(isOllama && { isOllama }), wanted: localWanted, models: isOllama ? ollamaModels : usualModels };
}
