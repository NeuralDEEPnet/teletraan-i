import { existsSync } from "node:fs";
import { mkdir, readdir, rm, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { outputOf } from "../process.ts";
import { connect, type Peer } from "../rpc.ts";
import { nodeProgram } from "../which.ts";
import { getParcel, unpack, type Parcel, type Way } from "./parcels.ts";
import type { SpeechCalls, SpeechView } from "./view.ts";

export interface Speech {
  view(): SpeechView;
  calls: SpeechCalls;
  /** Stops getting what is missing, and ends the program that listens. Settles once that is gone. */
  close(): Promise<void>;
}

export interface SpeechOptions {
  /** What Teletraan I keeps on this computer. */
  folder: string;
  get: Way["get"];
  onChange(): void;
  /** Only tests bring their own. */
  parcels?: (system: string) => Parcel[];
}

/** Changes whenever something in the list below does. */
const version = "1";
const from = (project: string, commit: string) => `https://huggingface.co/${project}/resolve/${commit}`;
const parakeet = from("csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", "47ae16ffe8296c615b38407145d645adf5f9e8c0");
const supertonic = from("csukuangfj2/sherpa-onnx-supertonic-tts-int8-2026-03-06", "5dec5897b86e2b293790eedb5e1f561a3295651f");

const programs: Record<string, [bytes: number, sha256: string]> = {
  "win-x64": [9321134, "c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee"],
  "win-arm64": [8901508, "726746f2ffb97df9586a8be2ef2f188d387ab33476486e5585fb612e6077bd19"],
  "darwin-x64": [12045255, "59357df99ecbb1ce6a665fd6e848ef8c73336e7c934e8b0078b64dbe2f5df05f"],
  "darwin-arm64": [10822267, "a282cf279c5e437dc66646508952131da7f98c791bdd7c73f7031dcc406c1be0"],
  "linux-x64": [11957555, "12ea991d3532b9f0780071e52d706ff744b3badacd54600652ea667e9a98c7ab"],
  "linux-arm64": [14753238, "ac29f524c3746ad7f3ec97c5a6ee90fdae5b4bcf74c08aae558f8f89f3d26a19"],
};

/** What it takes on this kind of computer: a program, what it needs to understand 25 languages, and ten voices that speak English. */
export function parcelsFor(system: string): Parcel[] {
  const found = programs[system];
  if (!found) throw new Error(`There is no program for speech on this computer (${system}).`);
  const [bytes, sha256] = found;
  const package_ = (name: string) => ({ file: `packages/${name}.tgz`, from: `https://registry.npmjs.org/${name}/-/${name}-2.0.4.tgz` });
  return [
    { ...package_("sherpa-onnx-node"), bytes: 15399, sha256: "0e843137db4beaf61519041dbb3e319055e1c5e6f89f89f47fe69f8f3a806c8a" },
    { ...package_(`sherpa-onnx-${system}`), bytes, sha256 },
    { file: "ears/encoder.int8.onnx", from: `${parakeet}/encoder.int8.onnx`, bytes: 653312901, sha256: "269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8" },
    { file: "ears/decoder.int8.onnx", from: `${parakeet}/decoder.int8.onnx`, bytes: 11845274, sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5" },
    { file: "ears/joiner.int8.onnx", from: `${parakeet}/joiner.int8.onnx`, bytes: 6355277, sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98" },
    { file: "ears/tokens.txt", from: `${parakeet}/tokens.txt`, bytes: 93939, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
    { file: "ears/silero_vad.onnx", from: `${from("csukuangfj/vad", "fba88cd2e921609e7675c3aaf51e0b9b295da4bc")}/silero_vad_v5.onnx`, bytes: 2313101, sha256: "6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396" },
    { file: "voice/duration_predictor.int8.onnx", from: `${supertonic}/duration_predictor.int8.onnx`, bytes: 1521526, sha256: "6d556b3691165c364be91dc0bd894656b5949f5acd2750d8ec2f954010845011" },
    { file: "voice/text_encoder.int8.onnx", from: `${supertonic}/text_encoder.int8.onnx`, bytes: 27431318, sha256: "dd5f535ed629f7df86071043e15f541ce1b2ab7f1bdbce4c7892b307bca79fa3" },
    { file: "voice/vector_estimator.int8.onnx", from: `${supertonic}/vector_estimator.int8.onnx`, bytes: 40686657, sha256: "9cce89801068dc998719fbc91777f99f3f4d16ee36592281f8703f32e305daa2" },
    { file: "voice/vocoder.int8.onnx", from: `${supertonic}/vocoder.int8.onnx`, bytes: 25977132, sha256: "db99c36fb871fbfb128b903662995f2e22213e875f2434f319f8d10ee0f10e90" },
    { file: "voice/tts.json", from: `${supertonic}/tts.json`, bytes: 8699, sha256: "ee531d9af9b80438a2ed703e22155ee6c83b12595ab22fd3bb6de94c7502fe96" },
    { file: "voice/unicode_indexer.bin", from: `${supertonic}/unicode_indexer.bin`, bytes: 262144, sha256: "06557ec23778a2c67130a99e28f5f550b9598fc1f04049cbb35d864549913154" },
    { file: "voice/voice.bin", from: `${supertonic}/voice.bin`, bytes: 517168, sha256: "12e0919ffc641ff20858026a4c655fbd9e5c414800bb1b756c9d4011e2536325" },
  ];
}

const sum = (parcels: Parcel[]) => parcels.reduce((all, { bytes }) => all + bytes, 0);
const systemOf = (arch: string) => `${process.platform === "win32" ? "win" : process.platform}-${arch}`;
/** The one line of an error that says something to a person. */
const shortly = (error: unknown) => {
  const text = error instanceof Error ? error.message : String(error);
  return (text.match(/^\w*Error: (.+)$/m)?.[1] ?? text.split("\n")[0]!).slice(0, 300);
};

/** Understands and speaks, on this computer alone. All windows share one. */
export function openSpeech({ folder, get, onChange, parcels = parcelsFor }: SpeechOptions): Speech {
  const all = join(folder, "speech");
  const place = join(all, version);
  /** Written when everything is here and has run once. */
  const mark = join(place, "ready");
  let isReady = existsSync(mark);
  let problem: string | undefined;
  let bytes = programs[systemOf(process.arch)] ? sum(parcels(systemOf(process.arch))) : 0;
  let getting: { stop: AbortController; here: number } | undefined;
  let listener: Peer | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;

  async function rest(): Promise<void> {
    clearTimeout(idle);
    const mine = listener;
    listener = undefined;
    await mine?.close();
  }

  /** Asks the program that listens, and starts it if it doesn't run. */
  async function ask(method: string, params: object = {}): Promise<any> {
    clearTimeout(idle);
    // It takes up a gigabyte of memory, so it goes when nobody talks any more.
    idle = setTimeout(() => void rest(), 10 * 60_000);
    idle.unref?.();
    if (!listener) {
      const { PATH, SystemRoot, TEMP, TMPDIR } = process.env;
      const mine = (listener = connect([nodeProgram(), fileURLToPath(new URL("listener.ts", import.meta.url)), place], place, { PATH, SystemRoot, TEMP, TMPDIR }));
      // Before anyone hears about it who waits for an answer.
      void mine.ended.then(() => listener === mine && (listener = undefined));
    }
    return listener.call(method, params);
  }

  async function getAll(): Promise<void> {
    if (getting || isReady) return;
    const mine = (getting = { stop: new AbortController(), here: 0 });
    problem = undefined;
    onChange();
    try {
      // This can be another kind than that of the app.
      const { ok, text } = await outputOf([nodeProgram(), "-p", "process.arch"], process.env);
      const wanted = parcels(systemOf(ok ? text : process.arch));
      bytes = sum(wanted);
      await mkdir(place, { recursive: true, mode: 0o700 });
      const { bavail, bsize } = await statfs(place);
      if (bavail * bsize < bytes * 1.2) throw new Error(`There is no room for this. It needs ${(bytes / 1e9).toFixed(1)} GB on the disk.`);
      let shown = 0;
      const onBytes = (more: number) => {
        mine.here += more;
        const percent = Math.floor((mine.here / bytes) * 100);
        if (percent !== shown) onChange();
        shown = percent;
      };
      await Promise.all(wanted.map((parcel) => getParcel(parcel, place, { get, onBytes, signal: mine.stop.signal })));
      for (const { file } of wanted) {
        const [, name] = file.match(/^packages\/(.+)\.tgz$/) ?? [];
        if (name) await unpack(join(place, file), join(place, "program", "node_modules", name));
      }
      // Whether it runs here shows only when it does.
      await ask("ready");
      await writeFile(mark, "");
      isReady = true;
      for (const name of await readdir(all)) if (name !== version) await rm(join(all, name), { recursive: true, force: true });
    } catch (error) {
      if (getting === mine) problem = shortly(error);
      // The other files that were on their way.
      mine.stop.abort();
    }
    if (getting === mine) getting = undefined;
    onChange();
  }

  /** Does something with the program that listens, once all of it is here. */
  async function use(method: string, params?: object): Promise<any> {
    if (!isReady) throw new Error("Teletraan I has to get what it needs for this first.");
    try {
      return await ask(method, params);
    } catch (error) {
      if (listener) throw error;
      // It ended by itself. Something can have damaged its files, so the next time looks through all of them again.
      isReady = false;
      problem = shortly(error);
      await rm(mark, { force: true });
      onChange();
      throw new Error(`Teletraan I can't hear or speak right now. ${problem}`);
    }
  }

  return {
    view: () => ({ state: isReady ? "ready" : getting ? "getting" : "missing", bytes, here: getting?.here ?? 0, problem }),
    calls: {
      getSpeech: () => void getAll(),
      stopSpeech() {
        getting?.stop.abort();
        getting = undefined;
        onChange();
      },
      listen: () => use("begin").then(() => true),
      hear: (sound) => use("hear", { sound: Buffer.from(sound.buffer, sound.byteOffset, sound.byteLength).toString("base64") }),
      understand: () => use("end"),
      forget: () => use("drop"),
      async speak(text, speaker) {
        const { sound, rate } = await use("speak", { text: text.slice(0, 1000), speaker, speed: 1 });
        const bytes = Buffer.from(sound, "base64");
        return { sound: Int16Array.from({ length: bytes.length >> 1 }, (_, at) => bytes.readInt16LE(at * 2)), rate };
      },
    },
    close() {
      getting?.stop.abort();
      return rest();
    },
  };
}
