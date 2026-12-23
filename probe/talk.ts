// The app's own speech part, with the real files: gets them, is cut off once, listens in real time, and speaks.
import { execFileSync } from "node:child_process"; import { mkdirSync, readFileSync, rmSync } from "node:fs"; import { availableParallelism, cpus, totalmem } from "node:os"; import { resolve } from "node:path"; import { setTimeout as sleep } from "node:timers/promises";
import { openSpeech } from "../src/app/speech.ts";
const start = performance.now(); const say = (...x: unknown[]) => console.log("::", ((performance.now() - start) / 1000).toFixed(1), ...x);
say("computer:", cpus()[0]?.model, availableParallelism(), "cores", Math.round(totalmem() / 2 ** 30), "GB", process.version, process.arch);
const folder = resolve("own"); let last = -1; let change = () => {};
const speech = openSpeech({ folder, get: (url, options) => fetch(url, options), onChange: () => { const { state, here, bytes, problem } = speech.view(); const percent = Math.floor((here / bytes) * 10); if (percent !== last) say(state, percent * 10, "%", problem ?? ""); last = percent; change(); } });
const until = async (is: () => boolean) => { while (!is()) await sleep(20); };
speech.calls.getSpeech(); await until(() => speech.view().here > 100e6 || speech.view().state !== "getting"); speech.calls.stopSpeech(); say("stopped it, now", JSON.stringify(speech.view())); await sleep(300);
speech.calls.getSpeech(); await until(() => speech.view().state !== "getting"); say("now", JSON.stringify(speech.view())); if (speech.view().state !== "ready") process.exit(1);
/** Reads the samples of a WAV file, as 16,000 numbers a second. */
function samplesOf(file: string): Int16Array {
  const b = readFileSync(file); let [at, rate, data] = [12, 16000, b.subarray(44)];
  while (at + 8 <= b.length) { const [kind, size] = [b.toString("latin1", at, at + 4), b.readUInt32LE(at + 4)]; if (kind === "fmt ") rate = b.readUInt32LE(at + 12); if (kind === "data") { data = b.subarray(at + 8, Math.min(b.length, at + 8 + size)); break; } at += 8 + size + (size % 2); }
  const all = Int16Array.from({ length: data.length >> 1 }, (_, i) => data.readInt16LE(i * 2)); const step = rate / 16000;
  return Int16Array.from({ length: Math.floor(all.length / step) }, (_, i) => { const x = i * step; const j = Math.floor(x); return all[j]! + ((all[j + 1] ?? 0) - all[j]!) * (x - j); });
}
const quiet = (seconds: number, loud = 0) => Int16Array.from({ length: seconds * 16000 }, () => (Math.random() - 0.5) * loud);
const join = (...parts: Int16Array[]) => { const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { all.set(p, at); at += p.length; } return all; };
/** Talks as a person would: one tenth of a second at a time. */
async function tell(about: string, sound: Int16Array, speed = 1) {
  await speech.calls.listen(); const seen: string[] = []; let silence = 0;
  const begun = performance.now();
  for (let at = 0; at < sound.length; at += 1600) { const heard = await speech.calls.hear(sound.slice(at, at + 1600)); if (heard.words && heard.words !== seen.at(-1)?.slice(6)) seen.push(`${(at / 16000).toFixed(1).padStart(4)}s ${heard.words}`); silence = heard.silence; await sleep(Math.max(0, begun + ((at + 1600) / 16) / speed - performance.now())); }
  const end = performance.now(); const words = await speech.calls.understand();
  say(`${about} (${(sound.length / 16000).toFixed(1)} s, silence ${silence.toFixed(1)} s) => ${JSON.stringify(words)} after ${(performance.now() - end).toFixed(0)} ms`); return seen;
}
const lines = ["Fix the invoice total when a discount is over one hundred.", "What's next?", "Approve.", "Yes.", "Stop.", "Teletraan, what is going on?", "Tell Kestrel to use the new colours.", "Bring the readme up to date with the commands in the command line file, and add a test for each of them."];
mkdirSync("said", { recursive: true });
const sounds = lines.map((text, index) => { const file = `said/${index}.wav`;
  if (process.platform === "darwin") execFileSync("say", ["-o", file, "--data-format=LEI16@16000", text]);
  else if (process.platform === "win32") execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Speech; $v = New-Object System.Speech.Synthesis.SpeechSynthesizer; $v.SetOutputToWaveFile('${file}'); $v.Speak('${text.replaceAll("'", "''")}'); $v.Dispose()`]);
  else execFileSync("espeak-ng", ["-w", file, "-s", "150", text]); return samplesOf(file); });
for (const [index, sound] of sounds.entries()) { const seen = await tell(lines[index]!, join(quiet(0.3, 60), sound, quiet(0.5, 60))); if (index === 0 || index === 7) for (const line of seen) say("     ", line); }
await tell("(nothing)", quiet(2)); await tell("(quiet noise)", quiet(3, 400)); await tell("(loud noise)", quiet(3, 8000));
await tell("(a hum)", Int16Array.from({ length: 48000 }, (_, i) => Math.sin(i / 25) * 6000)); await tell("(clicks)", Int16Array.from({ length: 48000 }, (_, i) => (i % 4000 < 60 ? (Math.random() - 0.5) * 20000 : 0)));
const long = join(...Array.from({ length: 4 }, () => [...sounds.flatMap((sound) => [sound, quiet(0.6, 60)])]).flat()); await tell("(a long talk, four times as fast)", long, 4);
for (const [text, speaker] of [["On it.", 9], ["Heron is finished. It changed three files.", 9], ["I found the reason. A discount over one hundred made the total negative, and it now stops at zero.", 9], ["I need you. I want to run a command.", 6]] as const) { const t = performance.now(); const { sound, rate } = await speech.calls.speak(text, speaker); say(`spoke ${(sound.length / rate).toFixed(1)} s in ${(performance.now() - t).toFixed(0)} ms: ${text}`); }
speech.close(); await sleep(500); rmSync(folder, { recursive: true, force: true }); say("done"); process.exit();
