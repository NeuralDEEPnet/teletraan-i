// Drives the real app with the real program for speech, and a file in place of the microphone.
import { readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { _electron } from "playwright-core";
import { terminalMark } from "../src/app/terminal.ts";
import { fakeAnthropic, fakeOpenAI } from "../test/fake-models.ts";
import { cleanEnv, putFiles, setup } from "../test/setup.ts";

const began = Date.now();
const log = (...words: unknown[]) => console.log("::", ((Date.now() - began) / 1000).toFixed(1), ...words);
const ends: (() => unknown)[] = [];
const { home, repo } = setup({ after: (end: () => unknown) => void ends.unshift(end) } as any, { "page.txt": "old\n" });
const [anthropic, openai] = [await fakeAnthropic({ run: "echo new> page.txt", leave: "To renew the page" }), await fakeOpenAI("hang")];
putFiles(home, {
  ".codex/config.toml": `model = "gpt-6.1-sol"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${openai.url}/v1"\nwire_api = "responses"\n`,
  ".codex/auth.json": JSON.stringify({ OPENAI_API_KEY: "test-only" }), ".gitconfig": "[user]\nname = Test\nemail = test@example.com\n",
});
const wav = join(home, "microphone.wav");
const isLinux = process.platform === "linux";
const env = {
  ...cleanEnv(home), ...(isLinux ? { DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY } : {}), PATH: [resolve("node_modules/.bin"), process.env.PATH].join(delimiter), CODEX_HOME: join(home, ".codex"),
  ANTHROPIC_BASE_URL: anthropic.url, ANTHROPIC_API_KEY: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", [terminalMark]: "1",
};
function putWave(sound: Buffer): void {
  const rate = 16_000;
  const data = Buffer.concat([Buffer.alloc(rate * 2), sound, Buffer.alloc(rate * 2 * 6)]);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(data.length + 36, 4); head.write("WAVEfmt ", 8);
  [16, 1 | (1 << 16), rate, rate * 2, 2 | (16 << 16)].forEach((number, index) => head.writeUInt32LE(number, 16 + index * 4));
  head.write("data", 36); head.writeUInt32LE(data.length, 40);
  writeFileSync(wav, Buffer.concat([head, data]));
}
putWave(Buffer.alloc(32_000));
const app = await _electron.launch({ args: [...(process.platform === "darwin" ? ["--no-sandbox"] : []), "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}%noloop`, `--user-data-dir=${join(home, "app")}`, ".", repo], env: JSON.parse(JSON.stringify(env)) });
const late = setTimeout(() => (log("rror: too late"), process.exit(3)), 420_000);
try {
  await app.evaluate(({ dialog }) => void (dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })));
  const page = await app.firstWindow();
  page.on("console", (message) => log("page:", message.text().slice(0, 300)));
  page.on("pageerror", (error) => log("page error:", error.message.slice(0, 300)));
  await page.getByText("What do you want done?").first().waitFor();
  log(process.platform, process.arch, process.version);
  await page.keyboard.press(" ");
  await page.locator("dialog").getByRole("button", { name: "Get it" }).click();
  await page.locator("dialog .orders").waitFor({ timeout: 300_000 });
  log("everything is here");
  await page.locator("dialog").getByRole("button", { name: "Close" }).click();

  /** Makes speech in the page: as it is, or dressed as the app does. Returns it for a microphone. */
  const make = (text: string, speaker: number, how: string) => page.evaluate(async ([text, speaker, how]) => {
    const { dress } = await import("/sound.ts" as string);
    const { value: { sound, rate } } = await (window as any).teletraan.call("speak", text, speaker);
    const context = new OfflineAudioContext(1, Math.ceil((sound.length / rate / 0.9) * 16_000) + 1600, 16_000);
    const buffer = new AudioBuffer({ length: sound.length, sampleRate: rate });
    buffer.getChannelData(0).forEach((_, at, to) => (to[at] = sound[at] / 32768));
    const voice = new AudioBufferSourceNode(context, { buffer });
    (how === "plain" ? voice : dress(context, voice, how === "lead")).connect(context.destination);
    voice.start();
    const made = (await context.startRendering()).getChannelData(0);
    const loudest = made.reduce((most, one) => Math.max(most, Math.abs(one)), 0);
    const whole = Int16Array.from(made, (one) => (one / Math.max(1, loudest)) * 32767);
    return { sound: btoa(Array.from(new Uint8Array(whole.buffer), (byte) => String.fromCharCode(byte)).join("")), loudest, seconds: whole.length / 16_000 };
  }, [text, speaker, how] as const);
  // How long it really takes to play something, on a computer that can have no speakers.
  log("played", await page.evaluate(async () => {
    const { play } = await import("/sound.ts" as string);
    const start = performance.now();
    await play({ sound: new Int16Array(44_100), rate: 44_100 }, false, new AbortController().signal);
    return Math.round(performance.now() - start);
  }), "ms for 1100");

  /** What it hears through the real microphone path, with the tone at the start as in a real talk. */
  const hearWith = (constraints: object, seconds: number) => page.evaluate(async ([constraints, seconds]) => {
    const own = window as any;
    const { call } = own.teletraan;
    const { tone } = await import("/sound.ts" as string);
    if (!own.input) {
      own.input = new AudioContext({ sampleRate: 16_000 });
      await own.input.audioWorklet.addModule("/recorder.ts");
    }
    const [stream] = await Promise.all([navigator.mediaDevices.getUserMedia({ audio: constraints as any }), call("listen")]);
    const microphone = new MediaStreamAudioSourceNode(own.input, { mediaStream: stream });
    const recorder = new AudioWorkletNode(own.input, "recorder", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
    let [loudest, count] = [0, 0];
    recorder.port.onmessage = ({ data }) => (void call("hear", data), count++, (loudest = Math.max(loudest, ...data)));
    microphone.connect(recorder);
    await own.input.resume();
    tone(true);
    await new Promise((resolve) => setTimeout(resolve, (seconds as number) * 1000));
    recorder.port.onmessage = null;
    microphone.disconnect();
    stream.getTracks().forEach((track) => track.stop());
    void own.input.suspend();
    return `${JSON.stringify((await call("understand")).value)} (loudest ${loudest}, ${count} pieces)`;
  }, [constraints, seconds] as const);
  const all = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const none = { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  const ways = { all, none, gain: { ...none, autoGainControl: true } };
  const lines = ["What is going on?", "What does it want?", "Renew the page, and tell me when you are done.", "Stop Heron.", "Merge it.", "Tell Heron to use the new colours, and then run all tests."];
  if (process.env.EARS) for (const [index, text] of lines.entries()) {
    const { sound, seconds } = await make(text, [3, 0, 7, 1, 8, 4][index]!, "plain");
    for (const kind of ["clear", "quiet in noise"]) {
      const bytes = Buffer.from(sound, "base64");
      const samples = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length >> 1);
      if (kind !== "clear") for (let at = 0; at < samples.length; at++) samples[at] = samples[at]! * 0.12 + (Math.random() - 0.5) * 500;
      putWave(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
      for (const [name, constraints] of Object.entries(ways)) log(`${kind}, ${name}: ${text} -> ${await hearWith(constraints, seconds + 1.5)}`);
    }
  }

  await page.evaluate(() => {
    let last = "";
    new MutationObserver(() => {
      const now = document.querySelector(".captions")?.textContent ?? "";
      const key = document.querySelector(".key.talk")?.textContent ?? "";
      if (`${key} ${now}` !== last) console.log((last = `${key} ${now}`));
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  /** Says it into the microphone. */
  const say = async (text: string, isTap = false) => {
    const { sound, seconds } = await make(text, 3, "plain");
    putWave(Buffer.from(sound, "base64"));
    log(`--- ${text} (${seconds.toFixed(1)} s)`);
    await page.keyboard.down(" ");
    if (!isTap) await page.waitForTimeout(1400 + seconds * 1000);
    await page.keyboard.up(" ");
    if (isTap) await page.locator(".key.talk.down").waitFor({ timeout: 20_000 });
    await page.locator(".key.talk:not(.down)").waitFor({ timeout: 20_000 });
    log("heard");
  };
  await say("What is going on?");
  await page.waitForTimeout(2500);
  await say("Renew the page, and tell me when you are done.", true);
  await page.locator(".ask .go:enabled").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(5000);
  await say("What does it want?");
  await page.waitForTimeout(6000);
  await say("Approve.");
  await page.locator(".lead", { hasText: "Teletraan is finished" }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2500);
  await say("What changed?");
  await page.waitForTimeout(2500);
  await say("Merge it.");
  await page.waitForTimeout(4000);
  log("the file is", JSON.stringify(readFileSync(join(repo, "page.txt"), "utf8")));
  await say("Undo the merge.");
  await page.waitForTimeout(2500);
  log("the file is", JSON.stringify(readFileSync(join(repo, "page.txt"), "utf8")));
} catch (error) {
  log("rror:", String(error).slice(0, 600));
}
log("closing");
await app.close();
log("closed");
clearTimeout(late);
process.exit(0);
