import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

// Understands what the person says, and speaks. A program of its own, because it takes a gigabyte of memory, and so that a
// fault in there can't hurt the app. One message a line goes in and out, as between the app and the tools. Nothing of what
// it hears is written down or sent anywhere.

/** What was understood of a talk so far. */
export interface Heard {
  words: string;
  /** Whether there was a voice, and how many seconds ago. */
  hasSpoken: boolean;
  silence: number;
}

/** The part of sherpa-onnx that we use. */
interface Sherpa {
  OfflineRecognizer: { createAsync(config: object): Promise<Recognizer> };
  OfflineTts: { createAsync(config: object): Promise<{ generateAsync(what: object): Promise<{ samples: Float32Array; sampleRate: number }> }> };
  Vad: new (config: object, seconds: number) => { acceptWaveform(sound: Float32Array): void; isDetected(): boolean; isEmpty(): boolean; pop(): void };
}
interface Recognizer {
  createStream(): { acceptWaveform(piece: { samples: Float32Array; sampleRate: number }): void };
  decodeAsync(stream: object): Promise<{ text: string }>;
}

const rate = 16_000;
const seconds = (count: number) => Math.round(count * rate);

const [folder = ""] = process.argv.slice(2);
const sherpa: Sherpa = createRequire(join(folder, "program", "here.cjs"))("sherpa-onnx-node");
const inEars = (file: string) => join(folder, "ears", file);
const inVoice = (file: string) => join(folder, "voice", file);
// Agents work at the same time, so this leaves them half of the computer.
const numThreads = Math.min(4, Math.max(2, Math.floor(availableParallelism() / 2)));

const ears = sherpa.OfflineRecognizer.createAsync({
  featConfig: { sampleRate: rate, featureDim: 80 },
  modelConfig: {
    transducer: { encoder: inEars("encoder.int8.onnx"), decoder: inEars("decoder.int8.onnx"), joiner: inEars("joiner.int8.onnx") },
    tokens: inEars("tokens.txt"), modelType: "nemo_transducer", numThreads,
  },
});
// Only once there is something to say.
let voice: ReturnType<Sherpa["OfflineTts"]["createAsync"]> | undefined;
const loadVoice = () => (voice ??= sherpa.OfflineTts.createAsync({
  model: {
    supertonic: {
      durationPredictor: inVoice("duration_predictor.int8.onnx"), textEncoder: inVoice("text_encoder.int8.onnx"), vectorEstimator: inVoice("vector_estimator.int8.onnx"),
      vocoder: inVoice("vocoder.int8.onnx"), ttsJson: inVoice("tts.json"), unicodeIndexer: inVoice("unicode_indexer.bin"), voiceStyle: inVoice("voice.bin"),
    },
    numThreads,
  },
}));

/** Everything the person says from the moment they start until they are done. */
class Talk {
  #sound = new Float32Array(seconds(60));
  #length = 0;
  #detector = new sherpa.Vad({ sileroVad: { model: inEars("silero_vad.onnx"), threshold: 0.5, minSpeechDuration: 0.1, minSilenceDuration: 0.2, windowSize: 512 }, sampleRate: rate, numThreads: 1 }, 60);
  #isVoice = false;
  /** Up to where the last voice reached. */
  #spokenTo = 0;
  /** What was understood of the parts that are over, and where the open one begins. */
  #before: string[] = [];
  #from = 0;
  #open = "";
  #isOver = false;
  /** Reads the open part again and again while it grows. */
  #reading = this.#follow();

  constructor() {
    // Whoever asks for the words hears what went wrong.
    this.#reading.catch(() => {});
  }

  add(piece: Float32Array): Heard {
    if (this.#length + piece.length > this.#sound.length) {
      const wider = new Float32Array(this.#sound.length * 2);
      wider.set(this.#sound);
      this.#sound = wider;
    }
    this.#sound.set(piece, this.#length);
    this.#length += piece.length;
    this.#detector.acceptWaveform(piece);
    // It also collects each piece of speech, and we have our own.
    while (!this.#detector.isEmpty()) this.#detector.pop();
    this.#isVoice = this.#detector.isDetected();
    if (this.#isVoice) this.#spokenTo = this.#length;
    return { words: this.#words(), hasSpoken: this.#spokenTo > 0, silence: (this.#length - this.#spokenTo) / rate };
  }

  /** Reads what is left, and returns every word. */
  async end(): Promise<string> {
    this.#isOver = true;
    await this.#reading;
    // Without a voice, there is only noise, and models like to hear words in noise.
    if (this.#spokenTo === 0) return "";
    await this.#read(Math.min(this.#length, this.#spokenTo + seconds(0.4)));
    return this.#words();
  }

  drop(): void {
    this.#isOver = true;
  }

  #words = () => [...this.#before, this.#open].filter(Boolean).join(" ");

  async #follow(): Promise<void> {
    for (let read = 0; !this.#isOver; await new Promise((resolve) => setTimeout(resolve, 60))) {
      if (this.#spokenTo === 0 || this.#length - read < seconds(0.3)) continue;
      read = this.#length;
      await this.#read(read);
      // A long talk is read in parts, best of all where the person takes a breath. Otherwise each look would take longer.
      const long = read - this.#from;
      if (long < seconds(20) || (this.#isVoice && long < seconds(40))) continue;
      this.#before.push(this.#open);
      [this.#open, this.#from] = ["", read];
    }
  }

  async #read(to: number): Promise<void> {
    const stream = (await ears).createStream();
    stream.acceptWaveform({ samples: this.#sound.slice(this.#from, to), sampleRate: rate });
    const { text } = await (await ears).decodeAsync(stream);
    this.#open = text.trim();
  }
}

let talk: Talk | undefined;

/** What the app can ask for. Sound crosses over as 16-bit numbers in base64. */
const answers: Record<string, (params: any) => unknown> = {
  ready: async () => void (await ears),
  begin() {
    talk?.drop();
    talk = new Talk();
  },
  hear({ sound }: { sound: string }): Heard {
    const bytes = Buffer.from(sound, "base64");
    return (talk ??= new Talk()).add(Float32Array.from({ length: bytes.length >> 1 }, (_, at) => bytes.readInt16LE(at * 2) / 32768));
  },
  async end() {
    const over = talk;
    talk = undefined;
    return (await over?.end()) ?? "";
  },
  drop() {
    talk?.drop();
    talk = undefined;
  },
  async speak({ text, speaker, speed }: { text: string; speaker: number; speed: number }) {
    const { samples, sampleRate } = await (await loadVoice()).generateAsync({ text, generationConfig: { sid: speaker, speed, numSteps: 8, extra: { lang: "en" } } });
    const numbers = Int16Array.from(samples, (sample) => Math.max(-1, Math.min(1, sample)) * 32767);
    return { sound: Buffer.from(numbers.buffer).toString("base64"), rate: sampleRate };
  },
};

const input = createInterface({ input: process.stdin });
input.on("line", async (line) => {
  const { id, method, params } = JSON.parse(line);
  const send = (answer: object) => id !== undefined && process.stdout.write(`${JSON.stringify({ id, ...answer })}\n`);
  try {
    send({ result: (await answers[method]!(params)) ?? null });
  } catch (error) {
    send({ error: { message: error instanceof Error ? error.message : String(error) } });
  }
});
// The app is gone, or needs this no more.
input.on("close", () => process.exit());
