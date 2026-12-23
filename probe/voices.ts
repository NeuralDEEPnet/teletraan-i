// How fast each voice is, and what it does with words that no list holds.
import { existsSync, mkdirSync, statSync } from "node:fs"; import { createRequire } from "node:module"; import { availableParallelism, cpus, totalmem } from "node:os"; import { join, resolve } from "node:path";
const s = createRequire(resolve("speech/x.cjs"))("sherpa-onnx-node"); const say = (...x: unknown[]) => console.log("::", ...x);
say("computer:", cpus()[0]?.model, availableParallelism(), "cores", Math.round(totalmem() / 2 ** 30), "GB");
const at = (f: string) => join("speech", f); let t = performance.now(); const took = () => { const d = performance.now() - t; t = performance.now(); return `${(d / 1000).toFixed(2)} s`; };
const ears = new s.OfflineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: { transducer: { encoder: at("encoder.int8.onnx"), decoder: at("decoder.int8.onnx"), joiner: at("joiner.int8.onnx") }, tokens: at("tokens.txt"), numThreads: 2, provider: "cpu", modelType: "nemo_transducer" } });
const hear = (samples: Float32Array, sampleRate: number) => { const stream = ears.createStream(); stream.acceptWaveform({ samples, sampleRate }); ears.decode(stream); return ears.getResult(stream).text; };
const lines = ["Heron is finished.", "Both are in. A discount over one hundred made the total negative, and it now stops at zero.", "Teletraan I is ready. Kestrel, Avocet, Dunlin and Whimbrel need you.", "It wants to run npm install, and changed package.json, README.md and src/app/main.ts. 3 of 1,240 tests failed.", "The OAuth token for the GraphQL API of GitHub expired at 10:45, so Zod refused the JSON."];
mkdirSync("said", { recursive: true });
for (const [name, file] of [["int8", "kokoro/model.int8.onnx"], ["full", "kokorofull/model.onnx"]]) for (const threads of [...new Set([2, 4, Math.max(1, availableParallelism() - 1)])]) {
  const dir = at(file!.split("/")[0]!); if (!existsSync(at(file!))) continue;
  t = performance.now();
  const voice = new s.OfflineTts({ model: { kokoro: { model: at(file!), voices: join(dir, "voices.bin"), tokens: join(dir, "tokens.txt"), lexicon: join(dir, "lexicon-us-en.txt") }, numThreads: threads, provider: "cpu" }, maxNumSentences: 1 });
  say(name, threads, "threads, loaded in", took(), statSync(at(file!)).size, "memory", Math.round(process.memoryUsage().rss / 2 ** 20), "MB");
  lines.forEach((text, index) => {
    t = performance.now(); const { samples, sampleRate } = voice.generate({ text, sid: 17, speed: 1 }); const time = took(); s.writeWave(`said/${name}-${index}.wav`, { samples, sampleRate });
    say(name, threads, `${(samples.length / sampleRate).toFixed(1)} s of speech, made in ${time}${threads === 2 ? `. It sounds like: ${hear(samples, sampleRate)}` : ""}`);
  });
}
