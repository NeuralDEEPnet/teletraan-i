// The installed app, used as a person would, with a real model in Ollama. Everything it prints goes to the log.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { _electron } from "playwright-core";
const began = Date.now();
const say = (...words: unknown[]) => console.log(`[${Math.round((Date.now() - began) / 1000)}s]`, ...words);
const home = homedir();
const shop = join(home, "My Shop");
mkdirSync(shop, { recursive: true });
writeFileSync(join(shop, "total.js"), "function total(items, discount) {\r\n  let sum = 0;\r\n  for (const i of items) sum += i.price;\r\n  return sum - discount;\r\n}\r\nmodule.exports = { total };\r\n");
writeFileSync(join(shop, "README.md"), "# My shop\r\n\r\nAdds up prices.\r\n");
const program = join(home, ".teletraan", "program");
const open = async (...args: string[]) => {
  const app = await _electron.launch({ args: [program, ...args], env: JSON.parse(JSON.stringify(process.env)) });
  await app.evaluate(({ dialog }) => void (dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })));
  const page = await app.firstWindow();
  page.on("pageerror", (error) => say("PAGE ERROR", error.message));
  page.setDefaultTimeout(60_000);
  return { app, page };
};
const words = async (page: any, at = "body") => (await page.locator(at).first().innerText({ timeout: 8000 }).catch(() => "")).replace(/\s+/g, " ");
const show = async (page: any, name: string) => {
  const picture = await page.screenshot({ type: "jpeg", quality: 55 }).catch(() => undefined);
  if (picture) for (const line of picture.toString("base64").match(/.{1,900}/g)!) console.log(`PIC ${name} ${line}`);
};
const end = setTimeout(() => (say("!! out of time"), process.exit(1)), 32 * 60_000);
let { app, page } = await open();
await sleep(6000);
say("first screen:", (await words(page)).slice(0, 700)); await show(page, "1-first");
const install = page.locator("details", { hasText: "This is the installer" }).last();
if (!(await install.evaluate((element: any) => element.open))) await install.locator("summary").click();
await install.getByRole("button", { name: "Run it" }).click();
say("pressed Run it for the free pool");
await page.getByText(/Ready, with Ollama/).waitFor({ timeout: 240_000 }).catch(async (error: Error) => { say("NOT READY", error.message.slice(0, 200), await words(page)); await show(page, "2-stuck"); });
say("tools:", (await words(page)).slice(0, 600)); await show(page, "2-tools");
await app.close();
({ app, page } = await open(shop));
await page.locator("#message").waitFor();
await sleep(3000);
const log = join(home, ".teletraan", "audit.jsonl");
let pictured = false;
const job = async (goal: string, name: string) => {
  await page.locator("#message").fill(goal);
  await page.keyboard.press("Enter");
  say("asked:", goal);
  await sleep(4000);
  const ends = () => (existsSync(log) ? readFileSync(log, "utf8").split('"type":"finished"').length : 1);
  const before = ends();
  for (let last = ""; ends() === before; ) {
    await sleep(3000);
    const ask = await words(page, ".ask");
    if (ask) {
      say("IT ASKS:", ask.slice(0, 500));
      if (!pictured) await show(page, `${name}-asks`);
      pictured = true;
      await page.locator(".ask .go").click({ timeout: 20_000 }).catch((error: Error) => say("no click", error.message.slice(0, 200)));
      await sleep(1500);
    }
    const trail = await words(page, ".panel");
    if (trail && trail !== last) say("panel:", trail.slice(-260));
    last = trail;
  }
  await sleep(5000);
  await show(page, name);
};
await job("The total goes below zero when the discount is bigger than the sum. Make it stop at zero, and add a small test.", "3-done");
await page.getByRole("tab", { name: /Changes/ }).click().catch(() => page.getByRole("button", { name: /^Changes/ }).click());
await sleep(2000);
say("changes:", (await words(page, ".panel")).slice(0, 500)); await show(page, "4-changes");
const list = () => readdirSync(shop).map((file) => `--- ${file}\n${readFileSync(join(shop, file), "utf8")}`).join("\n");
await page.getByRole("button", { name: "Put into my folder" }).click();
await sleep(5000);
say("in the folder now:\n" + list()); await show(page, "5-merged");
try { say("the bug, in plain Node:", execFileSync("node", ["-e", "const {total}=require('./total.js'); console.log(total([{price:10}],50), total([{price:10}],3))"], { cwd: shop }).toString()); } catch (error) { say("BROKEN", String(error).slice(0, 400)); }
await page.getByRole("button", { name: "Take it back" }).click();
await sleep(5000);
say("taken back:\n" + list()); await show(page, "6-undone");
if (existsSync(log)) say("log:\n" + readFileSync(log, "utf8").split("\n").map((line) => line.slice(0, 400)).join("\n"));
clearTimeout(end);
await Promise.race([app.close(), sleep(12_000)]);
say("closed"); process.exit(0);
