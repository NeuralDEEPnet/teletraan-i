// What the person wants, from what they said out loud. Only a whole sentence that can hardly mean anything else is an
// order. Everything else goes to an agent, word for word.

export type Order =
  | { does: "approve" | "next" | "request" | "stop all" | "builds" | "fix" | "memory" | "help" | "close" }
  | { does: "refuse"; why: string }
  | { does: "step"; number: number }
  /** Without a name, this is about the agent that is open. */
  | { does: "stop" | "open" | "changes" | "merge" | "undo" | "status" | "pictures"; name?: string }
  | { does: "push"; isSure: boolean }
  | { does: "autopilot" | "voice"; isOn: boolean }
  | { does: "log"; words: string }
  | { does: "remember"; text: string }
  /** Without a task, this is about the race that is on. */
  | { does: "race"; task: string }
  | { does: "tell"; name?: string; text: string };

/** What is on the screen, because the same words can mean something else then. */
export interface Situation {
  /** The agents, without Teletraan itself. */
  names: string[];
  /** Whether a request waits for an answer there. */
  isAsked: boolean;
  /** Whether it asks if it should push. */
  isPushing: boolean;
  /** How many next steps there are to pick from. */
  steps: number;
}

export const lead = "Teletraan";

// ---------- Words ----------

const plain = (word: string) => word.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");
/** Every word as it would be in a list, and where it is in the sentence. */
const wordsOf = (text: string) => [...text.matchAll(/[\p{L}\p{N}]['’\p{L}\p{N}\p{M}]*/gu)].flatMap(({ 0: word, index }) => {
  const [, start, end] = plain(word).match(/^(what|that|it|who|how|where)(s)$/) ?? [];
  const at = { from: index, to: index + word.length };
  return end ? [{ word: start!, ...at }, { word: "is", ...at }] : [{ word: plain(word), ...at }];
});

/** Roughly how a word sounds. A name that a computer doesn't know, it writes as something that sounds the same. */
const soundOf = (word: string) => plain(word).replace(/^wh/, "w").replace(/ph/g, "f").replace(/c(?=[eiy])/g, "s").replace(/[ckq]+/g, "k").replace(/[aeiouy]+/g, "a").replace(/(.)\1+/g, "$1");

/** How many letters have to change to get from one word to the other. */
function apart(one: string, other: string): number {
  let row = Array.from({ length: other.length + 1 }, (_, index) => index);
  for (const [index, letter] of [...one].entries()) {
    const next = [index + 1];
    for (const [place, wanted] of [...other].entries()) next.push(Math.min(next[place]! + 1, row[place + 1]! + 1, row[place]! + (letter === wanted ? 0 : 1)));
    row = next;
  }
  return row.at(-1)!;
}

/** The one name that this can only be, if there is one. */
function nameLike(word: string, names: string[]): string | undefined {
  if (word.length < 4) return undefined;
  const ranked = names.map((name) => ({ name, off: apart(soundOf(word), soundOf(name)) })).toSorted((a, b) => a.off - b.off);
  const [best, second] = ranked;
  return best && best.off <= 1 && best.off < (second?.off ?? 9) ? best.name : undefined;
}

const isLead = (word: string) => word.length > 5 && apart(soundOf(word), soundOf(lead)) <= 1;

/** Writes Teletraan's name right, in any of the ways that a computer hears it. */
export const mend = (text: string): string =>
  text.replace(/\b(tele|tell? ?a|tella|telly)[ -]?tr[aeo]+[nm]\b|\b\w{7,10}\b/gi, (word) => (/^te/i.test(word) && isLead(plain(word)) ? lead : word));

// ---------- Sentences ----------

const it = "( it| that| this| them| these| everything| the changes| the work| all of it)?";
const the = "(the |my |your |its )?";
const show = "(open|show|show me|see|let me see|look at|bring up|go to|switch to|take me to|select)";
const yes = "(yes|yep|yeah|sure|okay|go ahead|do it|go for it|that is fine|sounds good|agreed)";
const page = "(it|that|this|(the |my |our )?(page|website|site|app|result))";
const numbers = ["one|won|first", "two|to|too|second", "three|third", "four|for|fourth", "five|fifth", "six|sixth", "seven|seventh", "eight|ate|eighth", "nine|ninth"];
const number = `([1-9]|${numbers.join("|")})`;
/** Words that sound like a number, but are far more often something else. */
const doubtful = /^(won|to|too|for|ate|second)$/;
const numberOf = (word: string) => Number(word) || numbers.findIndex((words) => words.split("|").includes(word)) + 1;

/** What each sentence means. NAME stands for any agent, and is the last part of a match. */
const sentences: [means: (part: string | undefined, situation: Situation) => Order | undefined, ...ways: string[]][] = [
  [(_, { isPushing }) => (isPushing ? { does: "push", isSure: true } : undefined), `(${yes} )*(${yes}|push${it}|confirm|yes push${it})`],
  [(_, { isAsked }) => (isAsked ? { does: "approve" } : undefined), `(${yes} )*${yes}( (please|approve|once))*${it}`],
  [() => ({ does: "approve" }), `(yes |okay )?(approve|approved|allow|confirm|confirmed)${it}( once)?`],
  [(_, { isAsked }) => (isAsked ? { does: "refuse", why: "" } : undefined), "(no|nope|no way|never|dont|dont do (it|that)|dont allow (it|that))( thanks)?"],
  [() => ({ does: "refuse", why: "" }), `(no )?(refuse|refused|deny|denied|reject|decline)${it}`],

  [() => ({ does: "stop all" }), "(stop|halt|freeze) (all|everyone|everybody|everything|them|them all|all of (them|you)|all( the)? agents|the agents|all work)", "emergency stop", "all stop", "everybody stop", "everyone stop"],
  [(name) => ({ does: "stop", name }), "(stop|halt)( it| that| this| working| here)*", "(stop|halt) NAME"],

  [() => ({ does: "next" }), "what (is|comes) next", "what next", `${the}next steps?`, `(what are|${show}) ${the}(next steps|options|ideas)`, "what (can|should|could) (i|we) do( next)?", "any ideas"],
  [(word, { steps }) => (steps > 0 && !doubtful.test(word!) ? { does: "step", number: numberOf(word!) } : undefined), `(do |take |pick |choose |lets do |go with )?(the )?${number}( one)?`],
  [(word) => ({ does: "step", number: numberOf(word!) }), `(do |take |pick |choose |lets do |go with )?(number|option|step|idea) ${number}`],

  [(name) => ({ does: "status", name }), "(what|how) is NAME( doing| going| up to| working on)*", "is NAME (done|finished|stuck|ready|busy|working)( yet)?", "what did NAME (do|say|find|find out)"],
  [() => ({ does: "status" }), "(a |the )?(status|report|update|news)( report| update)?( please)?", "(give me|whats|what is) (a|the|an|your) (status|report|update|news)( report| update)?", "any (news|updates?)", "what (is )?(going on|happening|up|new)", "how is it going", "how are (things|we|you|they)( doing| going)?", "where are we", "who (is (working|busy|stuck|done|asking)|needs me|needs what)", "what (are|is) (you|they|everyone|everybody|the agents) (doing|working on|up to)", "are (you|they|we) (all )?(done|finished|ready)( yet)?", "is (anyone|anybody|everyone|everybody) (done|finished|stuck|ready)( yet)?"],
  [() => ({ does: "request" }), "what (does|do) (it|he|she|they|you|NAME) want", "what (is|are) (it|he|she|they|you|NAME) asking( for)?", "read (it|that|this|the request)( to me| out| out loud| aloud| again)*", "what is (the request|the question|it about)"],

  [(name) => ({ does: "pictures", name }), `(${show} )?${the}(a |last |latest |newest )?(pictures?|screenshots?)( of (it|that|this))?`, `(what does|how does|${show} (what|how)) ${page} looks?( like)?( now)?`, `(what did|${show} what) NAME (build|built|make|made)`, `(${show} )?NAMEs (pictures?|screenshots?)`],
  [(name) => ({ does: "changes", name }), `((${show}|what are|read) )?${the}changes`, "what (has |is )?changed", "what did (you|it|he|she|they) change", "what (did|has) NAME changed?", `(${show}|what are|read) (the )?changes (of|by|from) NAME`, `(${show} )?NAMEs changes`],
  [(name) => ({ does: "merge", name }), `merge${it}( (in|into|to|with)( my| the| our)?( folder| branch| project| files| repo| code| main)?)?`, "(put|bring) (it|them|that|this|the changes) (in|into)( my| the)? (folder|branch|project|files)", "merge (what )?NAME( did| changes)?( in)?", "merge NAMEs (changes|work)"],
  [() => ({ does: "undo" }), `(undo|revert)${it}( last)?( merge)?`, "(undo|revert|under|undue) the( last)? merge", "(take|put) (it|that|them|everything) back"],
  [() => ({ does: "push", isSure: false }), `push(${it}| (my|the) (branch|work|commits)| main)( up| out)?( (to|on) (git ?hub|the server|main|origin))?`],
  [() => ({ does: "builds" }), `((${show}|how (is|are|did)) )?${the}(builds?|ci)( status| doing| going| go)?`, `(did|is|are|has) ${the}(builds?|ci) (pass|passed|fail|failed|green|red|done|finished|okay|ready)( yet)?`],
  [() => ({ does: "fix" }), `fix ${the}(builds?|ci|what failed|failed builds?|broken builds?)`],

  [() => ({ does: "autopilot", isOn: false }), `(turn|switch) off ${the}(auto ?pilot)`, `(turn |switch )?${the}(auto ?pilot) off`, `(stop|end|disable) ${the}(auto ?pilot)`],
  [() => ({ does: "autopilot", isOn: true }), `((turn|switch) on |start |enable )?${the}(auto ?pilot)( on)?`, `(turn|switch) ${the}(auto ?pilot) on`, "take over", "(go|carry|work) on (by yourself|on your own|alone|without me)"],
  [() => ({ does: "voice", isOn: false }), "be quiet", "quiet", "silence", "mute", "hush", "shut up", "stop (talking|speaking)", `(turn|switch) off ${the}voice`, `(turn |switch )?${the}voice off`],
  [() => ({ does: "voice", isOn: true }), "unmute", "speak( up| to me| again)?", "talk to me", `(turn|switch) on ${the}voice`, `(turn |switch )?${the}voice on`],

  [() => ({ does: "log", words: "" }), `${show} the log`],
  [() => ({ does: "memory" }), "what (do|did|can) you (remember|know|learn|keep in mind)( about (me|us|it|this|this project|the project|this folder))?", "what have you learned( here| so far| about me)?", `(${show} |what is (in|on) )${the}(memory|notes)`],
  [() => ({ does: "race", task: "" }), `((${show}|how (is|goes)|what about) )?the race( going| doing| go| looking)?`, "who (won|wins|is winning|is ahead)( the race)?", "is the race (over|done|finished)( yet)?"],
  [() => ({ does: "help" }), "help( me)?", "what can (i say|you do|i tell you)", "how does this work", `${show} ${the}(keys|help|orders)`],
  [() => ({ does: "close" }), "close( it| that| this| the log| the window)?", "never ?mind", "forget (it|that)", "cancel( it| that)?", "nothing", "dismiss"],
  [(name) => ({ does: "open", name }), `(${show} )?(the )?(agent )?NAME( please)?`],
  [() => ({ does: "open", name: lead }), "(go )?(back|home)"],
];

/** What somebody says before a thing that Teletraan should not forget. What to do now sounds different, such as "remember to add a test". */
const beforeNote = /^(please )?(remember|keep in mind|make a note|note|dont forget)( for (next time|later|this project))? (that|this)$/;

/** What somebody can say before "race" who wants one, and what can join it to what is to be done. */
const beforeRace = /^((can|could|would|will) you |please |now |then |lets |i want |i would like )*((start|begin|run|make|do|have|hold) )?((a|an|another|one)( more)? )?$/;
const afterRace = /^(to|on|for|about|with|where|this)$/;

const fillers = /^(um+|uh+|so|well|ok|okay|hey|hi|hello|please|now|and|then|just|lets|(can|could|would|will) you( please)?) (?=.)/;
const endings = / (please|now|thanks|thank you|then|for me|right now)$/;

/** Reads what was said. */
export function understand(text: string, situation: Situation): Order {
  const mended = mend(text).trim();
  const words = wordsOf(mended);
  const { names } = situation;
  /** The rest of the sentence as it was said, from this word on. */
  const from = (index: number) => mended.slice(words[index]?.from ?? mended.length);
  /** Whether the person made a pause after this word, as after a name that they call. */
  const isCalled = (index: number) => /^\s*[,:.!?]/.test(mended.slice(words[index]?.to ?? 0));
  const nameAt = (index: number) => (words[index]?.word === plain(lead) ? lead : nameLike(words[index]?.word ?? "", names));

  let first = 0;
  while (/^(um+|uh+|so|well|ok|okay|hey|hi|hello|and)$/.test(words[first]?.word ?? "") && words.length > first + 1) first++;
  // Somebody is called by name.
  const called = nameAt(first);
  const isNumbered = called === lead && /^(i|1|one|won)$/.test(words[first + 1]?.word ?? "") && (isCalled(first + 1) || words.length === first + 2);
  const next = first + (isNumbered ? 2 : 1);
  const isCall = called !== undefined && (called === lead || isCalled(first));
  if (isCall && words.length <= next) return { does: "open", name: called };

  const order = read(words.slice(isCall ? next : first).map(({ word }) => word), situation);
  // An order that follows a name is for that one, if it doesn't name another.
  if (order) return isCall && called !== lead && "name" in order && !order.name ? { ...order, name: called } : order;

  const begin = isCall ? next : first;
  const race = words.findIndex(({ word }, index) => index >= begin && word === "race");
  const isJoined = afterRace.test(words[race + 1]?.word ?? "");
  const task = race + (isJoined ? 2 : 1);
  // A race condition is something else.
  const isRace = race >= 0 && (isJoined || isCalled(race)) && words.length > task && beforeRace.test(words.slice(begin, race).map(({ word }) => `${word} `).join(""));
  if (isRace && (!isCall || called === lead)) return { does: "race", task: from(task) };

  // More than one sentence can hold work as well, so that goes to somebody who thinks about it.
  const noteAt = words.findIndex((_, index) => index > begin && index < words.length - 1 && beforeNote.test(words.slice(begin, index + 1).map(({ word }) => word).join(" ")));
  if (noteAt > 0 && (!isCall || called === lead) && !/[.!?]\s+\S/.test(from(noteAt + 1))) return { does: "remember", text: from(noteAt + 1) };

  const body = isCall && called !== lead ? next : first;
  const why = situation.isAsked && /^(no|refuse|deny|reject)$/.test(words[body]?.word ?? "") && words.length > body + 1;
  if (why) return { does: "refuse", why: from(body + 1) };
  if (isCall) return { does: "tell", name: called, text: called === lead ? mended : from(next) };
  const told = /^(tell|ask|have|message)$/.test(words[first]?.word ?? "") ? nameAt(first + 1) : undefined;
  const message = first + (/^(to|that)$/.test(words[first + 2]?.word ?? "") ? 3 : 2);
  if (told && words.length > message) return { does: "tell", name: told, text: from(message) };
  return { does: "tell", text: mended };
}

/** What only shows or tells something. */
const isHarmless = ({ does }: Order) => ["next", "request", "status", "changes", "pictures", "builds", "log", "race", "memory"].includes(does);

/** The order in these words, if all of them together are one. */
function read(words: string[], situation: Situation): Order | undefined {
  let line = words.join(" ");
  while (fillers.test(line)) line = line.replace(fillers, "");
  while (endings.test(line)) line = line.replace(endings, "");
  const found = match(line, situation);
  if (found) return found;
  // Whoever starts to talk before the microphone is on loses the first word.
  for (const lost of ["what", "what is", "how", "show", "show me"]) {
    const order = match(`${lost} ${line}`, situation);
    if (order && isHarmless(order) && line.includes(" ")) return order;
  }
  return undefined;
}

function match(line: string, situation: Situation): Order | undefined {
  const all = [lead, ...situation.names];
  const words = line.split(" ");
  // As it was said, and with each word that sounds like the name of an agent as that name. A name can also be heard as two
  // words, such as "here on".
  const lines = [line, words.map((word) => plain(nameLike(word, all) ?? nameLike(word.replace(/s$/, ""), all)?.concat("s") ?? word)).join(" ")];
  for (const [index, word] of words.entries()) {
    const name = words.length > 2 && index > 0 && index < words.length - 1 ? nameLike(word + words[index + 1]!, all) : undefined;
    if (name) lines.push([...words.slice(0, index), plain(name), ...words.slice(index + 2)].join(" "));
  }
  for (const [means, ...ways] of sentences) {
    for (const way of ways) {
      const pattern = new RegExp(`^(?:${way.replaceAll("NAME", `(?<name>${all.map(plain).join("|")})`)})$`);
      const match = lines.map((line) => line.match(pattern)).find(Boolean);
      if (!match) continue;
      const name = all.find((one) => plain(one) === match.groups?.name);
      const order = means(name ?? match.findLast((part) => part !== undefined && new RegExp(`^${number}$`).test(part)), situation);
      if (order) return order;
    }
  }
  return undefined;
}
