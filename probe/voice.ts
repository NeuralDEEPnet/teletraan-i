// How often a short sentence comes out wrong, for each way to make it.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSpeech } from "../src/app/speech.ts";
const began = Date.now();
const log = (...words: unknown[]) => console.log("::", ((Date.now() - began) / 1000).toFixed(1), ...words);
const [steps = "8", speed = "1", before = "", after = ""] = JSON.parse(process.env.WAY ?? "[]") as string[];
const file = new URL("../src/app/listener.ts", import.meta.url);
writeFileSync(file, readFileSync(file, "utf8").replace("numSteps: 8", `numSteps: ${steps}`).replace("{ sid: speaker, speed,", `{ sid: speaker, speed: ${speed},`));
const speech = openSpeech({ folder: mkdtempSync(join(tmpdir(), "voice-")), get: fetch, onChange() {} });
speech.calls.getSpeech();
while (speech.view().state !== "ready") { if (speech.view().problem) throw new Error(speech.view().problem); await new Promise((resolve) => setTimeout(resolve, 200)); }
log("everything is here", process.env.WAY);
const lines = ["Approved.", "One moment.", "Refused.", "Stopped.", "What is going on?", "What does it want?", "Stop Heron.", "Merge it.", "I am on it.", "A race it is."];
const plain = (text: string) => text.toLowerCase().replace(/[^a-z ]/g, "").trim();
let [silent, wrong, all, made] = [0, 0, 0, 0];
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
log(`steps ${steps}, speed ${speed}, "${before}" "${after}": ${silent} silent, ${wrong} heard differently, of ${all}. ${(made / all).toFixed(0)} ms each`);
oddities.forEach((one) => log(one));
await speech.close();
process.exit(0);
