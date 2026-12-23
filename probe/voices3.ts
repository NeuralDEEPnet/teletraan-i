// The ten voices of one model: how deep each is, how well it is understood, and which way of writing things is said right.
import { mkdirSync, readdirSync } from "node:fs"; import { createRequire } from "node:module"; import { join, resolve } from "node:path";
const s = createRequire(resolve("speech/x.cjs"))("sherpa-onnx-node"); const say = (...x: unknown[]) => console.log("::", ...x);
const at = (...f: string[]) => join("speech", ...f);
const ears = new s.OfflineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: { transducer: { encoder: at("encoder.int8.onnx"), decoder: at("decoder.int8.onnx"), joiner: at("joiner.int8.onnx") }, tokens: at("tokens.txt"), numThreads: 2, provider: "cpu", modelType: "nemo_transducer" } });
const hear = (samples: Float32Array, sampleRate: number) => { const stream = ears.createStream(); stream.acceptWaveform({ samples, sampleRate }); ears.decode(stream); return ears.getResult(stream).text; };
const find = (dir: string, like: RegExp) => { const f = readdirSync(at(dir)).find((f) => like.test(f)); return f ? at(dir, f) : ""; };
const dir = "supertonic";
const voice = new s.OfflineTts({ model: { supertonic: { durationPredictor: find(dir, /duration.*onnx/), textEncoder: find(dir, /text.*enc.*onnx/), vectorEstimator: find(dir, /vector.*onnx/), vocoder: find(dir, /vocoder.*onnx/), ttsJson: find(dir, /tts.*json/), unicodeIndexer: find(dir, /unicode/), voiceStyle: find(dir, /voice|style/) }, numThreads: 2, provider: "cpu" }, maxNumSentences: 1 });
/** How deep a voice is, in Hz. */
function pitch(x: Float32Array, rate: number): number {
  const step = Math.floor(rate / 11025); const y = Float32Array.from({ length: Math.floor(x.length / step) }, (_, i) => x[i * step]!); const r = rate / step; const found: number[] = [];
  for (let from = 0; from + 1024 < y.length; from += 512) {
    let power = 0; for (let i = 0; i < 512; i++) power += y[from + i]! ** 2; if (power / 512 < 0.002) continue;
    let [best, lag] = [0, 0]; for (let l = Math.floor(r / 350); l < r / 60; l++) { let [c, e] = [0, 0]; for (let i = 0; i < 512; i++) { c += y[from + i]! * y[from + i + l]!; e += y[from + i + l]! ** 2; } const n = c / Math.sqrt(power * e + 1e-9); if (n > best) [best, lag] = [n, l]; }
    if (best > 0.75) found.push(r / lag);
  }
  return Math.round(found.sort((a, b) => a - b)[Math.floor(found.length / 2)] ?? 0);
}
mkdirSync("said", { recursive: true });
const test = ["Heron is finished. It changed three files.", "Merlin needs you. It wants to run a command.", "I found the reason. A discount over one hundred made the total negative, and it now stops at zero."];
const speak = (text: string, sid: number, steps: number, speed = 1) => { const t = performance.now(); const a = voice.generate({ text, generationConfig: { sid, speed, numSteps: steps, extra: { lang: "en" } } }); return { ...a, time: ((performance.now() - t) / 1000).toFixed(2) }; };
for (let sid = 0; sid < voice.numSpeakers; sid++) for (const steps of [5, 10]) test.forEach((text, i) => { const { samples, sampleRate, time } = speak(text, sid, steps); if (steps === 10) s.writeWave(`said/voice-${sid}-${i}.wav`, { samples, sampleRate }); say(`voice ${sid}, ${steps} steps, ${pitch(samples, sampleRate)} Hz, ${(samples.length / sampleRate).toFixed(1)} s in ${time}:`, hear(samples, sampleRate)); });
const ways = ["Teletraan is ready.", "Teletran is ready.", "Teletrahn is ready.", "Tele-tran One is ready.", "It changed package.json.", "It changed package dot jason.", "It changed package dot J S O N.", "It changed README.md.", "It changed the read me.", "It changed src/app/main.ts.", "It changed main dot T S.", "It changed main dot tee ess.", "3 of 1,240 tests failed.", "3 of 1240 tests failed.", "Three of one thousand two hundred forty tests failed.", "It wants to run npm install.", "It wants to run N P M install.", "It wants to run git push.", "It wants to run: rm -rf node_modules.", "The build failed on Windows.", "CI is green on macOS.", "The API returns a 404.", "The API returns a 4 0 4.", "What next? One: merge it into main. Two: add a test for discounts over 100. Three: push main to GitHub.", "On it.", "Approved.", "Stopped.", "Nothing needs you.", "Look twice. This deletes files. Say approve again to go ahead."];
for (const text of ways) for (const sid of [0, 5]) { const { samples, sampleRate } = speak(text, sid, 8); say(`${sid} ${text} => ${hear(samples, sampleRate)}`); }
