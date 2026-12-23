// Starts the app again and again, by itself or through Playwright, and says how often its window never gets a picture.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { _electron } from "playwright-core";
import { cleanEnv, putFiles, setup } from "../test/setup.ts";

const [how, what, seconds, atOnce] = [process.env.HOW, process.env.WHAT, Number(process.env.SECONDS ?? 60), Number(process.env.AT_ONCE ?? 3)];
const electron = createRequire(import.meta.url)("electron") as unknown as string;
const isLinux = process.platform === "linux";
const counts = { fine: 0, cured: 0, bad: 0, silent: 0 };
async function one(): Promise<void> {
  const after: (() => unknown)[] = [];
  const { home, repo } = setup({ after: (then: () => unknown) => after.push(then) } as never, { "page.txt": "old\n" });
  putFiles(home, { ".gitconfig": "[user]\nname = Test\nemail = test@example.com\n" });
  const env = { ...cleanEnv(home), ...(isLinux ? { DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY } : {}), PATH: [resolve("node_modules/.bin"), process.env.PATH].join(delimiter), ANTHROPIC_API_KEY: "test-only", ANTHROPIC_BASE_URL: "http://127.0.0.1:9", TELETRAAN_TERMINAL: "1", [mark]: "1", COUNT: "1", AT_ONCE: "1", MODE: "app", FIRST: process.env.FIRST, FOCUS: process.env.FOCUS };
  const args = [...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), `--user-data-dir=${join(home, "app")}`, ...(what === "app" ? [".", repo] : ["probe/frames"])];
  let [said, errors] = ["", ""];
  const hear = (child: ReturnType<typeof spawn>) => {
    child.stdout!.on("data", (text) => (said += text));
    child.stderr!.on("data", (text) => (errors += text));
    const late = setTimeout(() => child.kill("SIGKILL"), 60_000);
    return new Promise((done) => child.once("close", () => done(clearTimeout(late))));
  };
  const clean = JSON.parse(JSON.stringify(env));
  if (how === "alone") await hear(spawn(electron, args, { env: clean, stdio: ["ignore", "pipe", "pipe"] }));
  else {
    const app = await _electron.launch({ args, env: clean });
    const ended = hear(app.process());
    await app.evaluate(({ dialog }) => void (dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }))).catch(() => {});
    if (how === "playwright") await app.firstWindow().then((page) => page.getByText("What do you want done?").first().waitFor()).catch(() => {});
    await ended;
  }
  const [line] = said.match(/^(START|MISSING|RESULT).*$/m) ?? [];
  if (!line) counts.silent++;
  else if (/^START fine|^RESULT/.test(line)) counts.fine++;
  else if (/^START CURED/.test(line)) counts.cured++;
  else counts.bad++;
  if (!line || /^START (BAD|CURED)|^MISSING/.test(line)) console.log("==", how, what, line ?? `silent: ${said.slice(-300)}`, "ERRORS", errors.split("\n").filter((text) => /gpu|viz|compos|context|surface|frame/i.test(text)).join(" / ").slice(0, 800));
  await Promise.all(after.map((then) => then()));
}
const mark = /terminalMark = "(\w+)"/.exec(readFileSync("src/app/terminal.ts", "utf8"))![1]!;
await Promise.all(Array.from({ length: atOnce }, async () => { while (performance.now() < seconds * 1000) await one().catch((error) => console.log("== broken", String(error).slice(0, 500))); }));
console.log(`TOTAL ${how} ${what} ${JSON.stringify(counts)}`);
