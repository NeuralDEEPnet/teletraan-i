// How well and how fast speech is understood on this computer, and how the computer's new voice sounds to itself.
import { execFileSync } from "node:child_process"; import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs"; import { createRequire } from "node:module"; import { availableParallelism, cpus, totalmem } from "node:os"; import { join, resolve } from "node:path";
const s = createRequire(resolve("speech/x.cjs"))("sherpa-onnx-node"); const at = (f: string) => join("speech", f); const say = (...x: unknown[]) => console.log(...x);
say("computer:", cpus()[0]?.model, availableParallelism(), "cores", Math.round(totalmem() / 2 ** 30), "GB");
const threads = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
let t = performance.now(); const took = () => { const d = performance.now() - t; t = performance.now(); return `${(d / 1000).toFixed(2)} s`; };
const ears = new s.OfflineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: { transducer: { encoder: at("encoder.int8.onnx"), decoder: at("decoder.int8.onnx"), joiner: at("joiner.int8.onnx") }, tokens: at("tokens.txt"), numThreads: threads, provider: "cpu", modelType: "nemo_transducer" } });
say("ears loaded in", took(), "with", threads, "threads, memory", Math.round(process.memoryUsage().rss / 2 ** 20), "MB");
const hear = (samples: Float32Array, sampleRate: number) => { const stream = ears.createStream(); stream.acceptWaveform({ samples, sampleRate }); ears.decode(stream); return ears.getResult(stream).text; };
const lines = ["Fix the invoice total when a discount is over one hundred.", "What's next?", "Approve.", "Teletraan, what is going on?", "Hey Teletraan, stop everyone.", "Open Heron.", "Number two.", "Bring the readme up to date with the commands in the command line file, and add a test for each of them.", "Make the Electron app really useful, and act a bit more autonomously."];
mkdirSync("said", { recursive: true });
lines.forEach((text, index) => {
  const file = `said/${index}.wav`;
  if (process.platform === "darwin") execFileSync("say", ["-o", file, "--data-format=LEI16@16000", text]);
  else if (process.platform === "win32") execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Speech; $v = New-Object System.Speech.Synthesis.SpeechSynthesizer; $v.SetOutputToWaveFile('${file}'); $v.Speak('${text.replaceAll("'", "''")}'); $v.Dispose()`]);
  else execFileSync("espeak-ng", ["-w", file, "-s", "150", text]);
  const wave = s.readWave(file); t = performance.now(); const heard = hear(wave.samples, wave.sampleRate); say(`${(wave.samples.length / wave.sampleRate).toFixed(1)} s of speech, understood in ${took()}: ${heard}`);
});
for (const file of ["en.wav"].map(at)) { const wave = s.readWave(file); t = performance.now(); say("the sample:", hear(wave.samples, wave.sampleRate), took()); }
if (existsSync(at("moonshine"))) { t = performance.now(); const m = new s.OfflineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: { moonshine: { encoder: at("moonshine/encoder_model.ort"), mergedDecoder: at("moonshine/decoder_model_merged.ort") }, tokens: at("moonshine/tokens.txt"), numThreads: threads } }); say("moonshine loaded in", took()); lines.forEach((_, index) => { const wave = s.readWave(`said/${index}.wav`); t = performance.now(); const stream = m.createStream(); stream.acceptWaveform({ samples: wave.samples, sampleRate: wave.sampleRate }); m.decode(stream); say("moonshine:", m.getResult(stream).text, took()); }); }
if (existsSync(at("nemotron"))) { t = performance.now(); const n = new s.OnlineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: { transducer: { encoder: at("nemotron/encoder.int8.onnx"), decoder: at("nemotron/decoder.int8.onnx"), joiner: at("nemotron/joiner.int8.onnx") }, tokens: at("nemotron/tokens.txt"), numThreads: threads } }); say("nemotron loaded in", took()); lines.forEach((_, index) => { const wave = s.readWave(`said/${index}.wav`); t = performance.now(); const stream = n.createStream(); stream.acceptWaveform({ samples: wave.samples, sampleRate: wave.sampleRate }); stream.acceptWaveform({ samples: new Float32Array(wave.sampleRate), sampleRate: wave.sampleRate }); stream.inputFinished(); while (n.isReady(stream)) n.decode(stream); say("nemotron:", n.getResult(stream).text, took()); }); }
say("memory now", Math.round(process.memoryUsage().rss / 2 ** 20), "MB");
const kokoro = at("kokoro"); if (!existsSync(kokoro)) process.exit();
t = performance.now(); const model = ["model.int8.onnx", "model.onnx"].find((f) => existsSync(join(kokoro, f)))!;
const lexicon = ["lexicon-us-en.txt", "lexicon-zh.txt"].map((f) => join(kokoro, f)).filter(existsSync).join(",");
const voice = new s.OfflineTts({ model: { kokoro: { model: join(kokoro, model), voices: join(kokoro, "voices.bin"), tokens: join(kokoro, "tokens.txt"), dataDir: join(kokoro, "espeak-ng-data"), lexicon }, numThreads: threads, provider: "cpu" }, maxNumSentences: 1 });
say("voice loaded in", took(), model, statSync(join(kokoro, model)).size, "speakers", voice.numSpeakers, "rate", voice.sampleRate, "memory", Math.round(process.memoryUsage().rss / 2 ** 20), "MB");
for (const sid of (process.env.SPEAKERS ?? "0,5,9").split(",").map(Number)) for (const text of ["Heron is finished. It changed three files.", "Both are in. A discount over one hundred made the total negative, and it now stops at zero."]) {
  t = performance.now(); const { samples, sampleRate } = voice.generate({ text, sid, speed: 1 }); const time = took(); s.writeWave(`said/voice-${sid}-${text.length}.wav`, { samples, sampleRate }); say(`voice ${sid}: ${(samples.length / sampleRate).toFixed(1)} s of speech, made in ${time}. It sounds like: ${hear(samples, sampleRate)}`);
}
