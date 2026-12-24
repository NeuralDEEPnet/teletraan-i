import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { putFiles } from "./setup.ts";

/** Stands in for sherpa-onnx, which is too big for a test. It hears what the test says, as long as there is a sound. */
export const program = `
const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const folder = join(__dirname, "..", "..", "..");
// The real one has a gigabyte to give back when it ends, and that takes a moment.
process.on("exit", () => { for (const end = Date.now() + 1200; Date.now() < end; ); });
module.exports = {
  OfflineRecognizer: { createAsync: async () => ({
    createStream: () => ({ acceptWaveform({ samples }) { this.seconds = samples.length / 16000; } }),
    decodeAsync: async ({ seconds }) => ({ text: readFileSync(join(folder, "said.txt"), "utf8").split(" ").slice(0, Math.ceil(seconds * 12)).join(" ") }),
  }) },
  OfflineTts: { createAsync: async () => ({ async generateAsync({ text, generationConfig: { sid } }) {
    appendFileSync(join(folder, "spoken.txt"), sid + ": " + text + "\\n");
    const rate = 44100;
    return { sampleRate: rate, samples: Float32Array.from({ length: rate * Math.min(1.5, 0.2 + text.length / 60) }, (_, at) => Math.sin((at / rate) * 2 * Math.PI * (120 + sid * 20)) * Math.abs(Math.sin(at / 4000)) * 0.4) };
  } }) },
  Vad: class {
    acceptWaveform(sound) { this.isVoice = Math.max(...sound) > 0.05; }
    isDetected() { return this.isVoice; }
    isEmpty() { return true; }
  },
};
`;

/** Puts the parts for speech into this home folder. */
export function putSpeech(home: string) {
  const folder = join(home, ".teletraan", "speech", "1");
  const inFolder = (name: string) => join(".teletraan", "speech", "1", name);
  const [rate, seconds] = [16_000, 30];
  const wave = Buffer.alloc(44 + rate * seconds * 2);
  wave.write("RIFF", 0);
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write("WAVEfmt ", 8);
  [16, 1 | (1 << 16), rate, rate * 2, 2 | (16 << 16)].forEach((number, index) => wave.writeUInt32LE(number, 16 + index * 4));
  wave.write("data", 36);
  wave.writeUInt32LE(wave.length - 44, 40);
  // A second and a half of something loud, and then silence.
  for (let at = 0; at < rate * 1.5; at++) wave.writeInt16LE(Math.sin(at / 12) * 9000, 44 + at * 2);
  putFiles(home, { [inFolder("ready")]: "", [inFolder("said.txt")]: "", [inFolder("spoken.txt")]: "", [inFolder("program/node_modules/sherpa-onnx-node/index.js")]: program });
  writeFileSync(join(home, "microphone.wav"), wave);
  return {
    /** For Chromium, which then hears a file in place of a microphone. On a Mac, its program for sound can't read files from inside its sandbox. */
    flags: ["--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${join(home, "microphone.wav")}%noloop`, ...(process.platform === "darwin" ? ["--no-sandbox"] : [])],
    /** What the person says next. */
    willSay: (text: string) => writeFileSync(join(folder, "said.txt"), text),
    /** Everything that was said out loud so far: the number of the voice, and the words. */
    spoken: () => readFileSync(join(folder, "spoken.txt"), "utf8").split("\n").filter(Boolean),
  };
}
