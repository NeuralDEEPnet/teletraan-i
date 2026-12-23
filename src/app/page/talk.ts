import { lookAround, obey, type Seen } from "./obey.ts";
import { hide, show, tone } from "./sound.ts";
import { call, change, ui, view } from "./state.ts";
import { hush, say, speakAll } from "./voice.ts";

// Listens to the person. They hold a key and let go when they are done, or they tap it, and then a pause ends it. The
// microphone is only open in between. What it hears goes to a program on this computer, and nowhere else.

interface Talk {
  /** Whether the person holds the key down. */
  isHeld: boolean;
  began: number;
  /** What was on the screen when they started, because that is what they talk about. */
  seen: Seen;
  /** Set once the microphone is open. */
  close?: () => void;
  isOver?: boolean;
  /** Whether the microphone gave any sound at all, and not only zeros. */
  hasSound?: boolean;
}
let talk: Talk | undefined;

/** A press that is shorter than this is a tap, in milliseconds. */
const tap = 350;
/** How long a pause ends a talk that began with a tap, and how long it waits for the first word, in seconds. */
const [pause, patience] = [1.3, 8];

/** The way from the microphone to us. It is made once, and sleeps in between. */
let input: Promise<AudioContext> | undefined;
async function openInput(): Promise<AudioContext> {
  // This rate is what the program that listens wants, and the browser changes it best. Nothing of this goes to the
  // speakers, so it also works on a computer without any.
  const context = new AudioContext({ sampleRate: 16_000, sinkId: { type: "none" } } as AudioContextOptions);
  await context.audioWorklet.addModule("/recorder.ts");
  return context;
}

/** Opens the microphone. Returns how to let go of it. */
async function openMicrophone(onPiece: (piece: Int16Array) => void, onLost: () => void): Promise<() => void> {
  const [context, stream] = await Promise.all([
    (input ??= openInput()),
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }),
  ]);
  const microphone = new MediaStreamAudioSourceNode(context, { mediaStream: stream });
  const recorder = new AudioWorkletNode(context, "recorder", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
  const loudness = new AnalyserNode(context, { fftSize: 512, smoothingTimeConstant: 0.5 });
  recorder.port.onmessage = ({ data }) => onPiece(data);
  stream.getAudioTracks()[0]!.onended = onLost;
  microphone.connect(recorder);
  microphone.connect(loudness);
  await context.resume();
  show(loudness, true);
  return () => {
    recorder.port.onmessage = null;
    hide(loudness);
    microphone.disconnect();
    stream.getTracks().forEach((track) => track.stop());
    void context.suspend();
  };
}

/** What a person can do when there is no way to hear them. */
const reasons: Record<string, string> = {
  NotAllowedError: "Your system doesn’t let Teletraan I use the microphone.",
  NotFoundError: "Teletraan I can’t find a microphone.",
  NotReadableError: "Another program has the microphone for itself.",
};

async function begin(isHeld: boolean): Promise<void> {
  const mine: Talk = (talk = { isHeld, began: performance.now(), seen: lookAround() });
  hush();
  change({ talk: "starting", heard: "", said: undefined, note: "", trouble: undefined });
  const onPiece = async (piece: Int16Array) => {
    mine.hasSound ||= piece.some((sample) => Math.abs(sample) > 8);
    const heard = await call("hear", piece);
    if (talk !== mine || mine.isOver || !heard) return;
    if (heard.words !== ui.heard) change({ heard: heard.words });
    if (mine.isHeld) return;
    if (heard.hasSpoken && heard.silence > pause) void end();
    if (!heard.hasSpoken && heard.silence > patience) cancel();
  };
  try {
    const [close, isListening] = await Promise.all([openMicrophone((piece) => void onPiece(piece), () => void end()), call("listen")]);
    mine.close = close;
    // The person can have thought better of it.
    if (talk !== mine) return close();
    if (!isListening) return cancel();
  } catch (error) {
    if (talk !== mine) return;
    cancel();
    const { name, message } = error as Error;
    return change({ dialog: "talk", trouble: reasons[name] ?? message });
  }
  tone(true);
  change({ talk: "listening" });
}

/** The person is done. Finds out what they said, and does it. */
async function end(): Promise<void> {
  const mine = talk;
  if (!mine?.close || mine.isOver) return;
  mine.isOver = true;
  // The end of the last word is still on its way when somebody lets go of the key.
  if (mine.isHeld) await new Promise((resolve) => setTimeout(resolve, 250));
  mine.close();
  tone(false);
  change({ talk: "understanding" });
  const words = await call("understand");
  talk = undefined;
  change({ talk: undefined, heard: words ?? "" });
  if (words && view.desk) await obey(words, mine.seen);
  else if (words === "") say(mine.hasSound ? "I heard no words. Hold the key down until you are done." : "Your microphone gives no sound. Is it on, and is it the right one?");
  void speakAll();
}

/** Forgets what the person said since they started. */
export function cancel(): void {
  const mine = talk;
  if (!mine || mine.isOver) return;
  talk = undefined;
  mine.close?.();
  void call("forget");
  change({ talk: undefined, heard: "" });
  void speakAll();
}

/** The key goes down: it starts to listen, or it is done with what a tap started. */
export function press(): void {
  if (talk) return void end();
  if (view.speech.state !== "ready") return change({ dialog: "talk" });
  void begin(true);
}

/** The key goes up. */
export function release(): void {
  if (!talk?.isHeld) return;
  // Somebody who let go before the microphone was open still has to say everything.
  if (performance.now() - talk.began < tap || !talk.close) talk.isHeld = false;
  else void end();
}

// The page doesn't hear about a key that goes up in another window.
addEventListener("blur", release);
