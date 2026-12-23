// Measures how fast sound comes from a microphone that is a file, with different ways to run the clock.
import { join } from "node:path";
import { _electron } from "playwright-core";
import { putSpeech } from "../test/fake-speech.ts";
import { cleanEnv, setup } from "../test/setup.ts";
import { terminalMark } from "../src/app/terminal.ts";

const log = (...words: unknown[]) => console.log("::", ...words);
const ends: (() => unknown)[] = [];
for (const way of ["open", "beep"]) {
  const { home, repo } = setup({ after: (end: () => unknown) => void ends.unshift(end) } as any, { "page.txt": "old\n" });
  const speech = putSpeech(home);
  const [device, services, file] = speech.flags as [string, string, string];
  const flags = { open: [device, file, "--no-sandbox"], beep: [device] }[way]!;
  const isLinux = process.platform === "linux";
  const env = { ...cleanEnv(home), ...(isLinux ? { DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY } : {}), [terminalMark]: "1" };
  const app = await _electron.launch({ args: [...flags, `--user-data-dir=${join(home, "app")}`, ".", repo], env: JSON.parse(JSON.stringify(env)) });
  const late = setTimeout(() => (log("rror: too late", way), process.exit(1)), 80_000);
  try {
    const page = await app.firstWindow();
    page.on("console", (message) => log("page:", message.text().slice(0, 300)));
    await page.waitForLoadState();
    for (let round = 0; round < 4; round++) log(process.platform, way, "play", JSON.stringify(await page.evaluate(async () => {
      const { play } = await import("/sound.ts" as string);
      const start = performance.now();
      const sound = Int16Array.from({ length: 44_100 }, (_, at) => Math.sin(at / 20) * 8000);
      await play({ sound, rate: 44_100 }, false, new AbortController().signal);
      const took = Math.round(performance.now() - start);
      const context = new AudioContext();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const [clock, time] = [context.currentTime, performance.now()];
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const speed = ((context.currentTime - clock) / ((performance.now() - time) / 1000)).toFixed(3);
      const about = `${context.state} ${context.sampleRate} ${context.baseLatency.toFixed(3)} ${context.outputLatency.toFixed(3)}`;
      await context.close();
      return { took, speed, about, devices: (await navigator.mediaDevices.enumerateDevices()).map(({ kind, label }) => `${kind} ${label}`) };
    }).catch((error) => String(error).slice(0, 300))));
    for (const [name, options, processing] of [["silent sink", { sampleRate: 16_000, sinkId: { type: "none" } }, true], ["default sink", { sampleRate: 16_000 }, true], ["silent sink, raw", { sampleRate: 16_000, sinkId: { type: "none" } }, false], ["default rate, silent", { sinkId: { type: "none" } }, true]] as const) {
      const result = await page.evaluate(async ([options, processing]) => {
        const start = performance.now();
        const context = new AudioContext(options as AudioContextOptions);
        await context.audioWorklet.addModule("/recorder.ts");
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: processing, noiseSuppression: processing, autoGainControl: processing } });
        const microphone = new MediaStreamAudioSourceNode(context, { mediaStream: stream });
        const recorder = new AudioWorkletNode(context, "recorder", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
        const pieces: [at: number, loudest: number][] = [];
        recorder.port.onmessage = ({ data }) => pieces.push([performance.now() - begun, data.reduce((most: number, one: number) => Math.max(most, Math.abs(one)), 0)]);
        const begun = performance.now();
        microphone.connect(recorder);
        await Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, 2000))]);
        const [clock, time] = [context.currentTime, performance.now()];
        await new Promise((resolve) => setTimeout(resolve, 5000));
        const speed = (context.currentTime - clock) / ((performance.now() - time) / 1000);
        const sound = (pieces.length * 1024) / context.sampleRate;
        const settings = stream.getAudioTracks()[0]!.getSettings();
        stream.getTracks().forEach((track) => track.stop());
        const state = context.state;
        await context.close();
        const loud = pieces.filter(([, loudest]) => loudest > 1000);
        return { opened: Math.round(begun - start), state, rate: context.sampleRate, speed: speed.toFixed(3), sound: sound.toFixed(2), first: Math.round(pieces[0]?.[0] ?? -1), loud: loud.length, loudFrom: Math.round(loud[0]?.[0] ?? -1), loudTo: Math.round(loud.at(-1)?.[0] ?? -1), loudest: Math.max(0, ...pieces.map(([, loudest]) => loudest)), microphone: `${settings.sampleRate} ${settings.channelCount} ${settings.echoCancellation}` };
      }, [options, processing] as const).catch((error) => String(error).slice(0, 200));
      log(process.platform, way, name, JSON.stringify(result));
    }
  } catch (error) {
    log("rror:", String(error).slice(0, 400));
  }
  clearTimeout(late);
  await app.close();
}
process.exit(0);
