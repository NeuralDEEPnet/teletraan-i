// How often a short sentence comes out wrong, for each way to make it.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { openSpeech, parcelsFor } from "../src/app/speech.ts";
const began = Date.now();
const log = (...words: unknown[]) => console.log("::", ((Date.now() - began) / 1000).toFixed(1), ...words);
const [steps = "8", speed = "1", project = "csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11"] = JSON.parse(process.env.WAY ?? "[]") as string[];
const [before, after] = ["", ""];
const json = async (url: string) => { const answer = await fetch(url); if (!answer.ok) throw new Error(`${url} ${answer.status}`); return answer.json(); };
const about = await json(`https://huggingface.co/api/models/${project}`);
const tree = await json(`https://huggingface.co/api/models/${project}/tree/${about.sha}?recursive=true`);
log(project, about.sha, about.cardData?.license, about.lastModified);
for (const { path, size, lfs, type } of tree) if (type === "file") log(path, size, lfs?.oid);
const file = new URL("../src/app/listener.ts", import.meta.url);
writeFileSync(file, readFileSync(file, "utf8").replace("numSteps: 8", `numSteps: ${steps}`).replace("{ sid: speaker, speed,", `{ sid: speaker, speed: ${speed},`));
const other: any[] = [];
for (const { path, size, lfs } of tree.filter(({ path }: any) => /\.(onnx|bin|json)$/.test(path))) {
  const from = `https://huggingface.co/${project}/resolve/${about.sha}/${path}`;
  const sha256 = lfs?.oid ?? createHash("sha256").update(Buffer.from(await (await fetch(from)).arrayBuffer())).digest("hex");
  other.push({ file: `voice/${path}`, from, bytes: size, sha256 });
  log("parcel", JSON.stringify(other.at(-1)));
}
const speech = openSpeech({ folder: mkdtempSync(join(tmpdir(), "voice-")), get: fetch, onChange() {}, parcels: (system) => [...parcelsFor(system).filter(({ file }) => !file.startsWith("voice/")), ...other] });
speech.calls.getSpeech();
while (speech.view().state !== "ready") { if (speech.view().problem) throw new Error(speech.view().problem); await new Promise((resolve) => setTimeout(resolve, 200)); }
log("everything is here", process.env.WAY);
const lines = ["Approved.", "One moment.", "Refused.", "Stopped.", "What is going on?", "What does it want?", "Stop Heron.", "Merge it.", "I am on it.", "A race it is."];
const plain = (text: string) => text.toLowerCase().replace(/[^a-z ]/g, "").trim();
let [silent, wrong, all, made] = [0, 0, 0, 0];
/** How high a voice is, in hertz: the middle of all pieces of 40 ms that have a clear tone. */
function pitchOf(sound: Int16Array, rate: number): number {
  const found: number[] = [];
  const size = Math.round(rate * 0.04);
  for (let from = 0; from + size * 2 < sound.length; from += size) {
    let [best, lagOfBest, energy] = [0, 0, 0];
    for (let at = 0; at < size; at++) energy += sound[from + at]! ** 2;
    if (energy / size < 400 ** 2) continue;
    for (let lag = Math.round(rate / 350); lag < rate / 60; lag++) {
      let [sum, other] = [0, 0];
      for (let at = 0; at < size; at += 2) { sum += sound[from + at]! * sound[from + at + lag]!; other += sound[from + at + lag]! ** 2; }
      const fit = sum / Math.sqrt((energy / 2) * other || 1);
      if (fit > best) [best, lagOfBest] = [fit, lag];
    }
    if (best > 0.6) found.push(rate / lagOfBest);
  }
  return Math.round(found.toSorted((one, other) => one - other)[found.length >> 1] ?? 0);
}
for (let speaker = 0; speaker < 10; speaker++) {
  const { sound, rate } = (await speech.calls.speak("I changed three files, and all of the tests pass. The search box also finds an order by its number now.", speaker))!;
  log(`speaker ${speaker}: ${pitchOf(sound, rate)} Hz, ${(sound.length / rate).toFixed(1)} s, ${rate}`);
}
const oddities: string[] = [];
for (let speaker = 0; speaker < 10; speaker++) for (const line of [...lines, ...lines]) {
  const start = performance.now();
  const { sound, rate } = (await speech.calls.speak(before + line + after, speaker))!;
  made += performance.now() - start;
  // For ears that want 16,000 numbers a second.
  const step = rate / 16_000;
  const ears = Int16Array.from({ length: Math.floor(sound.length / step) }, (_, at) => sound[Math.floor(at * step)]!);
  const loudest = sound.reduce((most, one) => Math.max(most, Math.abs(one)), 0);
  await speech.calls.listen();
  const pad = new Int16Array(8000);
  for (const piece of [pad, ears, pad]) await speech.calls.hear(piece);
  const heard = await speech.calls.understand();
  all++;
  if (loudest < 1500) silent++;
  if (plain(heard ?? "") !== plain(line)) { wrong++; oddities.push(`${speaker} "${line}" -> "${heard}" (loudest ${loudest}, ${(sound.length / rate).toFixed(2)} s)`); }
}
log(`${project} steps ${steps}, speed ${speed}: ${silent} silent, ${wrong} heard differently, of ${all}. ${(made / all).toFixed(0)} ms each`);
oddities.forEach((one) => log(one));
await speech.close();
process.exit(0);
