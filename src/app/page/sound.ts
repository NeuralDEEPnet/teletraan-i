// Everything that can be heard: the voices, and the quiet tones when it starts and stops to listen.

/** Sound as it comes from the program that speaks: one channel of 16-bit numbers. */
export interface Speech {
  sound: Int16Array;
  rate: number;
}

let output: AudioContext | undefined;
let toSpeakers: AnalyserNode;
let idle: ReturnType<typeof setTimeout> | undefined;

/** Wakes up the way to the speakers, and lets it fall asleep again when nothing is to be heard any more. */
function wake(seconds: number): AudioContext {
  if (!output) {
    output = new AudioContext();
    toSpeakers = new AnalyserNode(output, { fftSize: 1024, smoothingTimeConstant: 0.5 });
    toSpeakers.connect(output.destination);
  }
  void output.resume();
  clearTimeout(idle);
  idle = setTimeout(() => void output?.suspend(), (seconds + 2) * 1000);
  return output;
}

/** Two short notes: up when it starts to listen, and down when it stops. */
export function tone(isUp: boolean): void {
  const context = wake(1);
  [isUp ? 587 : 880, isUp ? 880 : 587].forEach((frequency, index) => {
    const start = context.currentTime + 0.01 + index * 0.075;
    const note = new OscillatorNode(context, { frequency });
    const loudness = new GainNode(context, { gain: 0 });
    loudness.gain.setTargetAtTime(0.05, start, 0.006);
    loudness.gain.setTargetAtTime(0, start + 0.05, 0.025);
    note.connect(loudness).connect(context.destination);
    note.start(start);
    note.stop(start + 0.25);
  });
}

/** Bends loud parts, as a small radio does. */
const bend = Float32Array.from({ length: 257 }, (_, index) => Math.tanh((index / 128 - 1) * 2.4) / Math.tanh(2.4));

/** Leads a voice through what makes it sound like Teletraan, which is big and made of metal, or like an agent on the radio. */
export function dress(context: BaseAudioContext, voice: AudioBufferSourceNode, isLead: boolean): AudioNode {
  const end = new DynamicsCompressorNode(context, { threshold: -20, ratio: 3 });
  if (!isLead) {
    const low = new BiquadFilterNode(context, { type: "highpass", frequency: 330 });
    const high = new BiquadFilterNode(context, { type: "lowpass", frequency: 3400 });
    voice.connect(low).connect(new WaveShaperNode(context, { curve: bend })).connect(high).connect(end);
    return end;
  }
  // A little slower is also a little deeper.
  voice.playbackRate.value = 0.94;
  const body = new BiquadFilterNode(context, { type: "lowshelf", frequency: 180, gain: 4 });
  voice.connect(body).connect(end);
  // What comes back from the walls of a narrow metal pipe.
  const pipe = new DelayNode(context, { delayTime: 0.0083, maxDelayTime: 0.1 });
  const back = new GainNode(context, { gain: 0.42 });
  const thin = new BiquadFilterNode(context, { type: "highpass", frequency: 420 });
  voice.connect(thin).connect(pipe).connect(back).connect(pipe);
  pipe.connect(new GainNode(context, { gain: 0.34 })).connect(end);
  return end;
}

/** The quiet hiss of a radio before somebody speaks. */
function hiss(context: AudioContext, start: number): void {
  const noise = new AudioBuffer({ length: Math.round(context.sampleRate * 0.09), sampleRate: context.sampleRate });
  noise.getChannelData(0).forEach((_, index, samples) => (samples[index] = Math.random() * 2 - 1));
  const source = new AudioBufferSourceNode(context, { buffer: noise });
  source.connect(new BiquadFilterNode(context, { type: "bandpass", frequency: 1900, Q: 0.8 })).connect(new GainNode(context, { gain: 0.05 })).connect(toSpeakers);
  source.start(start);
}

/** Plays what somebody says, until its end or until the signal says stop. */
export function play({ sound, rate }: Speech, isLead: boolean, signal: AbortSignal): Promise<void> {
  const seconds = sound.length / rate / (isLead ? 0.94 : 1);
  const context = wake(seconds);
  const buffer = new AudioBuffer({ length: sound.length, sampleRate: rate });
  buffer.getChannelData(0).forEach((_, index, samples) => (samples[index] = sound[index]! / 32768));
  const voice = new AudioBufferSourceNode(context, { buffer });
  dress(context, voice, isLead).connect(toSpeakers);
  const start = context.currentTime + (isLead ? 0.02 : 0.1);
  if (!isLead) hiss(context, context.currentTime);
  voice.start(start);
  show(toSpeakers, false);
  return new Promise((resolve) => {
    // A computer without speakers can keep us waiting for good.
    const late = setTimeout(finish, (seconds + 1) * 1000);
    function finish(): void {
      clearTimeout(late);
      signal.removeEventListener("abort", finish);
      voice.onended = null;
      voice.stop();
      hide(toSpeakers);
      resolve();
    }
    voice.onended = finish;
    signal.addEventListener("abort", finish);
  });
}

// ---------- For the display ----------

/** What can be heard right now, and whether it is the person. */
let shown: { from: AnalyserNode; isPerson: boolean } | undefined;
export function show(from: AnalyserNode, isPerson: boolean): void {
  shown = { from, isPerson };
}
export function hide(from: AnalyserNode): void {
  if (shown?.from === from) shown = undefined;
}

/** How loud it is right now, in as many steps from low to high, each from 0 to 1. */
export function levels(count: number): { levels: number[]; isPerson: boolean } | undefined {
  if (!shown) return undefined;
  const { from, isPerson } = shown;
  const loudness = new Uint8Array(from.frequencyBinCount);
  from.getByteFrequencyData(loudness);
  const width = from.context.sampleRate / from.fftSize;
  // Every step is as wide for the ear as the one before.
  const at = (step: number) => (130 * (4600 / 130) ** (step / count)) / width;
  return {
    isPerson,
    levels: Array.from({ length: count }, (_, step) => {
      const part = loudness.subarray(Math.floor(at(step)), Math.max(Math.floor(at(step)) + 1, Math.ceil(at(step + 1))));
      return Math.max(0, Math.max(...part) / 255 - 0.25) / 0.75;
    }),
  };
}
