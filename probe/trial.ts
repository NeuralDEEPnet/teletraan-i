// The installed app on two whole drives: a small one and a big one. A stand-in model is behind the real tool.
import { setTimeout as sleep } from "node:timers/promises"; import { execFileSync } from "node:child_process"; import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { delimiter, dirname, join, resolve } from "node:path";
import { _electron } from "playwright-core"; import { cleanEnv } from "../test/setup.ts"; import { anthropic, openai, type Script } from "./flex.ts";
const tool = process.env.TOOL!; const home = realpathSync(mkdtempSync(join(homedir(), "trial-"))); const put = (root: string, all: Record<string, string>) => Object.entries(all).forEach(([f, c]) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), c); });
cpSync(join(homedir(), ".teletraan", "containers"), join(home, ".teletraan", "containers"), { recursive: true });
let first = 0; const seen: string[] = [];
const script: Script = (prompt, step, all) => {
  first ||= Date.now();
  if (prompt.includes("on the big drive")) return [{ use: "look_in", with: { place: "." } }, { use: "look_in", with: { place: ".", search: "a.txt" } }, { use: "bring_in", with: { paths: ["shop"], reason: "To renew the shop" } }, { say: "I need the shop for that." }][step] ?? { say: "ok" };
  if (prompt.includes("Renew the shop") || prompt.includes("in your copy now")) { if (step === 1) seen.push(all.slice(-900)); return [{ run: "Get-ChildItem -Name; Get-Content shop\\a.txt; Set-Content shop\\a.txt 'new, by an agent'; Set-Content shop\\b.txt 'added'; whoami" }, { say: "The shop is new now." }][step] ?? { say: "ok" }; }
  return { say: "Hello." };
};
const a = await anthropic(script), o = await openai(script);
put(home, { ".codex/config.toml": `model = "gpt-6.1-sol"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${o.url}/v1"\nwire_api = "responses"\n`, ".codex/auth.json": JSON.stringify({ OPENAI_API_KEY: "t" }) });
const env = { ...cleanEnv(home), PATH: [resolve("node_modules/.bin"), process.env.PATH ?? process.env.Path].join(delimiter), CODEX_HOME: join(home, ".codex"), ANTHROPIC_BASE_URL: a.url, ANTHROPIC_API_KEY: "t", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", TELETRAAN_FROM_TERMINAL: "1" };
setTimeout(() => (console.log("!! out of time"), process.exit(1)), 280_000).unref();
for (const [drive, goal] of [["V:\\", "Renew the shop"], ["W:\\", "Renew the shop on the big drive"]] as const) {
  const began = Date.now(); const at = () => `${((Date.now() - began) / 1000).toFixed(1)}s`; first = 0;
  const app = await _electron.launch({ args: [`--user-data-dir=${join(home, "app")}`, join(homedir(), ".teletraan", "program"), drive + "\\"], env: JSON.parse(JSON.stringify(env)) });
  app.process().stderr!.on("data", (d) => /rror/.test(String(d)) && console.log("ERR", String(d).slice(0, 300))); const page = await app.firstWindow(); page.on("pageerror", (e) => console.log("PAGEERROR", e.message)); page.setDefaultTimeout(60_000);
  const words = (sel = "body") => page.locator(sel).first().innerText({ timeout: 500 }).then((t) => t.replace(/\s+/g, " "), () => ""); const picture = (name: string) => page.screenshot({ path: `shots/${tool}-${drive[0]}-${name}.png` });
  try {
    await page.locator("#message").waitFor(); await sleep(2500); // Playwright puts quotes around it, and one stroke would take the quote along.
    console.log(`==== ${drive} title: ${await page.title()} | ${await words(".lead")}`); await picture("1-start");
    await page.evaluate((tool) => (globalThis as any).teletraan.call("run", ["use", tool]), tool); await sleep(500);
    await page.fill("#message", goal); const sent = Date.now(); await page.keyboard.press("Enter");
    for (const over = page.locator(".lead", { hasText: "Teletraan is finished" }); !(await over.isVisible()); await sleep(150)) {
      const ask = await words(".ask"); if (!ask) continue; await picture("2-asks"); console.log(at(), "ASKS:", ask.slice(0, 400));
      const go = page.locator(".ask .go"); await sleep(700); await go.click({ timeout: 1500 }).catch(() => {}); await sleep(700); if (/again/i.test(await words(".ask .go"))) await go.click({ timeout: 1500 }).catch(() => {}); await sleep(300);
    }
    console.log(at(), `finished; the model was first asked ${first - sent} ms after the goal`); await picture("3-finished"); console.log((await words()).slice(0, 700)); console.log("untouched so far:", JSON.stringify(readFileSync(drive + "shop\\a.txt", "utf8")));
    await page.getByRole("tab", { name: "Changes" }).click(); await sleep(500); await picture("4-changes"); await page.getByRole("button", { name: "Put into my folder" }).click(); await page.getByRole("button", { name: "Take it back" }).waitFor();
    console.log(at(), "merged:", JSON.stringify(readFileSync(drive + "shop\\a.txt", "utf8")), readdirSync(drive + "shop")); await picture("5-merged");
    await page.getByRole("button", { name: "Take it back" }).click(); await page.getByRole("button", { name: "Put it back in" }).waitFor(); console.log(at(), "taken back:", JSON.stringify(readFileSync(drive + "shop\\a.txt", "utf8")), readdirSync(drive + "shop"), "| at the top:", readdirSync(drive).join(", "));
    const [store] = readdirSync(join(home, ".teletraan", "folders")).filter((n) => n.startsWith(drive[0]!)); console.log("the store:", store, "| who owns a merged file:", execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Acl ${drive}shop\\a.txt).Owner`]).toString().trim());
  } catch (e) { console.log(at(), "FAILED", String(e).slice(0, 500)); console.log((await words()).slice(0, 1500)); await picture("9-failed").catch(() => {}); }
  await Promise.race([app.evaluate(({ app }) => app.exit()).catch(() => {}), sleep(3000)]);
}
console.log("what its command saw:", seen.map((s) => s.replace(/\\+r|\\+n/g, " ")).join("\n--\n")); process.exit(0);
