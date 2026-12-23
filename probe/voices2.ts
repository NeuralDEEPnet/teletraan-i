// How fast the other voices are, what they do with words that no list holds, and how well they are understood.
import { existsSync, mkdirSync, readdirSync } from "node:fs"; import { createRequire } from "node:module"; import { availableParallelism, cpus, totalmem } from "node:os"; import { join, resolve } from "node:path";
const s = createRequire(resolve("speech/x.cjs"))("sherpa-onnx-node"); const say = (...x: unknown[]) => console.log("::", ...x);
say("computer:", cpus()[0]?.model, availableParallelism(), "cores", Math.round(totalmem() / 2 ** 30), "GB");
const at = (...f: string[]) => join("speech", ...f); let t = performance.now(); const took = () => { const d = performance.now() - t; t = performance.now(); return `${(d / 1000).toFixed(2)} s`; };
const ears = new s.OfflineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: { transducer: { encoder: at("encoder.int8.onnx"), decoder: at("decoder.int8.onnx"), joiner: at("joiner.int8.onnx") }, tokens: at("tokens.txt"), numThreads: 2, provider: "cpu", modelType: "nemo_transducer" } });
const hear = (samples: Float32Array, sampleRate: number) => { const stream = ears.createStream(); stream.acceptWaveform({ samples, sampleRate }); ears.decode(stream); return ears.getResult(stream).text; };
const lines = ["Heron is finished.", "Both are in. A discount over one hundred made the total negative, and it now stops at zero.", "Teletraan I is ready. Kestrel, Avocet, Dunlin and Whimbrel need you.", "It wants to run npm install, and changed package.json, README.md and src/app/main.ts. 3 of 1,240 tests failed.", "The OAuth token for the GraphQL API of GitHub expired at 10:45, so Zod refused the JSON."];
mkdirSync("said", { recursive: true });
const find = (dir: string, like: RegExp) => { const f = readdirSync(at(dir)).find((f) => like.test(f)); return f ? at(dir, f) : ""; };
for (const dir of ["supertonic", "supertonic3", "kittenmini", "kittenmicro", "kittennano"]) {
  if (!existsSync(at(dir))) continue; say(dir, readdirSync(at(dir)).join(" "));
  const isSuper = dir.startsWith("super");
  const model = isSuper ? { supertonic: { durationPredictor: find(dir, /duration.*onnx/), textEncoder: find(dir, /text.*enc.*onnx/), vectorEstimator: find(dir, /vector.*onnx/), vocoder: find(dir, /vocoder.*onnx/), ttsJson: find(dir, /tts.*json/), unicodeIndexer: find(dir, /unicode/), voiceStyle: find(dir, /voice|style/) } }
    : { kitten: { model: find(dir, /onnx$/), voices: find(dir, /voices/), tokens: find(dir, /tokens/), lexicon: find(dir, /lexicon.*txt/) || at("lexicon-us-en.txt") } };
  for (const threads of [2, 4]) try {
    t = performance.now(); const voice = new s.OfflineTts({ model: { ...model, numThreads: threads, provider: "cpu" }, maxNumSentences: 1 });
    say(dir, threads, "threads, loaded in", took(), "speakers", voice.numSpeakers, "rate", voice.sampleRate, "memory", Math.round(process.memoryUsage().rss / 2 ** 20), "MB");
    for (const steps of isSuper ? [5, 8] : [0]) lines.forEach((text, index) => {
      t = performance.now(); const { samples, sampleRate } = voice.generate(isSuper ? { text, generationConfig: { sid: index % voice.numSpeakers, speed: 1, numSteps: steps, extra: { lang: "en" } } } : { text, sid: index % voice.numSpeakers, speed: 1 }); const time = took();
      s.writeWave(`said/${dir}-${steps}-${index}.wav`, { samples, sampleRate });
      say(dir, threads, steps, `${(samples.length / sampleRate).toFixed(1)} s of speech, made in ${time}${threads === 2 ? `. It sounds like: ${hear(samples, sampleRate)}` : ""}`);
    });
  } catch (error) { say(dir, "failed:", String(error)); }
}
