import type { Entry } from "../../core.ts";
import type { View } from "../view.ts";
import { beginningOf, buildsAloud, sayable, wantAloud } from "./aloud.ts";
import { lead } from "./orders.ts";
import { play, type Speech } from "./sound.ts";
import { agents, call, change, plural, ui, view } from "./state.ts";

// Speaks. Teletraan has the deepest voice, and each agent has another one. All of them are made on this computer. Until the
// parts for that are here, the system's own voice speaks for everyone.

interface Line {
  /** Who says it. */
  who: string;
  text: string;
  /** Whether it is still true when its turn comes. */
  isStill?: () => boolean;
}

/** Ten voices came with the program. The deepest two of them sound least like anybody else. */
const leadVoice = 6;
const agentVoices = [9, 0, 7, 2, 5, 1, 8, 3, 4];
const voiceOf = (who: string) => {
  const index = agents().filter(({ coordinates }) => !coordinates).findIndex(({ name }) => name === who);
  return who === lead ? leadVoice : agentVoices[Math.max(0, index) % agentVoices.length]!;
};

/** An English voice of this computer. Others would send the words to a service. */
function systemVoice(): SpeechSynthesisVoice | undefined {
  const voices = speechSynthesis.getVoices().filter(({ localService, lang }) => localService && lang.startsWith("en"));
  return voices.find((voice) => voice.default) ?? voices[0];
}
/** Whether there is any voice to speak with. */
const canSpeak = () => view.speech.state === "ready" || systemVoice() !== undefined;

// ---------- One after the other ----------

let queue: Line[] = [];
let silence = new AbortController();
let isSpeaking = false;
let clearing: ReturnType<typeof setTimeout> | undefined;

/** Shows what somebody says, for as long as it takes to read it. */
function showLine({ who, text }: Line): void {
  clearTimeout(clearing);
  if (text) change({ said: { who, text } });
  clearing = setTimeout(() => change({ said: undefined, ...(ui.talk ? {} : { heard: "" }) }), 4000 + text.length * 70);
}

/** Says something out loud after everything that waits already, and shows it. With the voice off, it only shows it. */
export function say(text: string, who = lead, isStill?: Line["isStill"]): void {
  if (!text || !view.speaks || !canSpeak()) return showLine({ who, text });
  queue.push({ who, text, isStill });
  void speakAll();
}

/** Stops speaking at once, and forgets what else there was to say. */
export function hush(): void {
  queue = [];
  silence.abort();
  silence = new AbortController();
  speechSynthesis.cancel();
}

/** Says what waits. Nobody talks into what the person says, so this is also for when they are done. */
export async function speakAll(): Promise<void> {
  if (isSpeaking || ui.talk) return;
  isSpeaking = true;
  // The next line is made while the one before it is heard, so that there is no gap.
  for (let next = prepare(); next; ) {
    const { line, sound, signal } = next;
    const made = await sound;
    const after = prepare();
    if (!signal.aborted && line.isStill?.() !== false) {
      showLine(line);
      if (made) await play(made, line.who === lead, signal);
      else await speakAsSystem(line.text, signal);
    }
    next = after ?? prepare();
  }
  isSpeaking = false;
}

function prepare(): { line: Line; sound: Promise<Speech | undefined>; signal: AbortSignal } | undefined {
  const line = ui.talk ? undefined : queue.shift();
  return line && { line, signal: silence.signal, sound: view.speech.state === "ready" ? call("speak", line.text, voiceOf(line.who)) : Promise.resolve(undefined) };
}

function speakAsSystem(text: string, signal: AbortSignal): Promise<void> {
  const voice = systemVoice();
  if (!voice) return Promise.resolve();
  const words = new SpeechSynthesisUtterance(text);
  Object.assign(words, { voice, lang: voice.lang, pitch: 0.7 });
  return new Promise((resolve) => {
    // Some systems never say when they are done.
    const late = setTimeout(resolve, 3000 + text.length * 120);
    const finish = () => (clearTimeout(late), resolve());
    words.onend = words.onerror = signal.onabort = finish;
    speechSynthesis.speak(words);
  });
}

export async function toggleVoice(): Promise<void> {
  const speaks = !view.speaks;
  if (!speaks) hush();
  // There is something better than telling the person that this computer has no voice.
  else if (!canSpeak()) return change({ dialog: "talk" });
  await call("setVoice", speaks);
  if (speaks) say("I will tell you when an agent needs you.");
}

// ---------- What happens ----------

/** Whose answer the person waits for, since they talked to them. */
let awaited: { who: string; hasRead: boolean; first?: string; last?: string } | undefined;
export function awaitAnswer(who: string): void {
  awaited = { who, hasRead: false };
}

/** An agent says who it is, because the person may not look. */
const by = (who: string, text: string) => (who === lead ? text : `${who} here. ${text}`);

/** Says what just happened, if that is something for the person. */
export function tell(entry: Entry): void {
  const agent = agents().find(({ id }) => id === entry.agent);
  if (!agent || !view.speaks) return;
  const { name: who, coordinates, onTeam, standing } = agent;
  const request = entry.type === "asked" && view.desk!.requests.find(({ number }) => number === entry.number);
  if (request) say(by(who, `I need you. ${wantAloud(request)}`), who, () => view.desk!.requests.some(({ number }) => number === request.number));
  if (entry.type === "race") say(sayable(entry.text));
  const answer = awaited?.who === who ? awaited : undefined;
  if (answer && entry.type === "working") answer.hasRead = true;
  if (answer?.hasRead && entry.type === "text") {
    answer.last = beginningOf(entry.text);
    // The first thing it says comes at once, and the last one when everything is done.
    if (!answer.first) say((answer.first = answer.last), who);
  }
  // The coordinator ends its turn each time it waits for its agents. That means nothing to the person.
  if (entry.type !== "finished" || onTeam || !["finished", "stuck"].includes(standing)) return;
  if (answer?.hasRead) awaited = undefined;
  if (standing === "stuck") return say(by(who, `I am stuck. ${sayable(entry.message ?? "")}`), who);
  if (answer?.last) return void (answer.last !== answer.first && say(answer.last, who));
  say(by(who, `I am finished.${entry.files ? ` ${coordinates ? "My copy holds" : "I have"} changes to ${plural(entry.files, "file")}.` : ""}`), who);
}

/** Says how a build went that was still running before. */
export function tellBuilds({ desk }: View): void {
  const { builds } = view.desk ?? {};
  if (!view.speaks || !builds || desk?.builds?.commit !== builds.commit || desk.builds.state !== "running") return;
  if (builds.state === "failed" || builds.state === "passed") say(buildsAloud(view.desk!));
}

// Some systems look for their voices only when somebody asks.
speechSynthesis.getVoices();
