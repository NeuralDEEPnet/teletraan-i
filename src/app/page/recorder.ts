// Runs next to the page, where the sound of the microphone arrives. It hands that on in pieces of 64 milliseconds.

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class Recorder extends AudioWorkletProcessor {
  #piece = new Int16Array(1024);
  #length = 0;

  process([microphone]: Float32Array[][]): boolean {
    for (const sample of microphone?.[0] ?? []) {
      this.#piece[this.#length++] = Math.max(-1, Math.min(1, sample)) * 32767;
      if (this.#length < this.#piece.length) continue;
      this.port.postMessage(this.#piece, [this.#piece.buffer]);
      [this.#piece, this.#length] = [new Int16Array(1024), 0];
    }
    return true;
  }
}
registerProcessor("recorder", Recorder);
