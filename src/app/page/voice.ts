import type { Entry } from "../../core.ts";
import type { View } from "../view.ts";
import { agents, call, change, listed, plural, view } from "./state.ts";

// Says out loud when an agent needs the person, with the computer's own voice. Only sentences from this file, never what an agent wrote.

/** An English voice on this computer. Others would send the words to a service. */
function pickVoice(): SpeechSynthesisVoice | undefined {
  const voices = speechSynthesis.getVoices().filter(({ localService, lang }) => localService && lang.startsWith("en"));
  return voices.find((voice) => voice.default) ?? voices[0];
}

function speak(text: string): boolean {
  const voice = pickVoice();
  if (!voice) return false;
  const words = new SpeechSynthesisUtterance(text);
  Object.assign(words, { voice, lang: voice.lang, pitch: 0.7 });
  speechSynthesis.speak(words);
  return true;
}

export async function toggleVoice(): Promise<void> {
  const speaks = !view.speaks;
  if (!speaks) speechSynthesis.cancel();
  else if (!speak("I will tell you when an agent needs you.")) return change({ note: "This computer has no English voice. You can add one in the settings of your system, and then start Teletraan I again." });
  await call("setVoice", speaks);
}

/** Says what just happened, if that is something for the person. */
export function tell(entry: Entry): void {
  if (!view.speaks) return;
  if (entry.type === "asked") speak(`${entry.name} needs you.`);
  const agent = agents().find(({ id }) => id === entry.agent);
  // The coordinator ends its turn each time it waits for its agents. That means nothing to the person.
  if (entry.type !== "finished" || !agent || agent.onTeam) return;
  if (agent.standing === "stuck") speak(`${entry.name} is stuck.`);
  if (agent.standing === "finished") speak(`${entry.name} is finished.${entry.files ? ` It changed ${plural(entry.files, "file")}.` : ""}`);
}

/** Says how a build went that was still running before. */
export function tellBuilds({ desk }: View): void {
  const { builds } = view.desk ?? {};
  if (!view.speaks || !builds || desk?.builds?.commit !== builds.commit || desk.builds.state !== "running") return;
  const failedOn = [...new Set(builds.list.flatMap(({ state, system }) => (state === "failed" && system ? [system] : [])))];
  if (builds.state === "failed") speak(`The build failed${failedOn.length > 0 ? ` on ${listed(failedOn)}` : ""}.`);
  if (builds.state === "passed") speak("The build passed.");
}

// Some systems look for their voices only when somebody asks.
speechSynthesis.getVoices();
