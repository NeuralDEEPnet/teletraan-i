// Does what the person will do on Windows: opens the installed app after the update, and gets and signs in to both tools.
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { _electron } from "playwright-core";

const program = process.env.PROGRAM ?? join(homedir(), ".teletraan", "program");
const folder = join(homedir(), "try-it");
const data = join(homedir(), "app-data");
mkdirSync(folder, { recursive: true });
mkdirSync(data, { recursive: true });
mkdirSync("shots", { recursive: true });
writeFileSync(join(folder, "notes.txt"), "hello\n");
writeFileSync(join(data, "settings.json"), JSON.stringify({ recent: [folder], seen: ["talk", "race", "pictures", "memory"] }));
const executablePath = join(program, "node_modules", "electron", "dist", readFileSync(join(program, "node_modules", "electron", "path.txt"), "utf8"));
const app = await _electron.launch({ executablePath, args: [...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), `--user-data-dir=${data}`, program, folder], env: { ...process.env, ANTHROPIC_API_KEY: "test-only" } });
await app.evaluate(({ dialog, shell }) => {
  dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  globalThis.opened = [];
  shell.openExternal = async (url) => void globalThis.opened.push(url);
});
const page = await app.firstWindow();
page.setDefaultTimeout(60_000);
let n = 0;
const shot = async (name) => { await page.waitForTimeout(700); await page.screenshot({ path: `shots/${++n}-${name}.png` }); };
const row = (name) => page.getByRole("dialog").locator(".tools-list li.tool", { hasText: name });
const said = async (name) => `${name}: ${(await row(name).locator("p").allInnerTexts()).join(" | ")}`;
let failed = false;
try {
  await page.getByText("Put your other plans to work").waitFor();
  await shot("new");
  await page.getByRole("button", { name: "Show them" }).click();
  await row("Gemini").waitFor();
  await page.waitForTimeout(5000);
  await shot("tools");
  for (const name of ["Gemini", "Perplexity"]) {
    try {
      console.log(await said(name));
      await row(name).getByText("Install it").click();
      await shot(`${name}-installer`);
      await row(name).getByRole("button", { name: "Run it" }).click();
      const start = Date.now();
      await row(name).getByText(/not signed in|That did not work/).waitFor({ timeout: 240_000 });
      console.log(`after ${Math.round((Date.now() - start) / 1000)} s, ${await said(name)}`);
      await shot(`${name}-installed`);
      await row(name).getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForTimeout(12_000);
      console.log(`signing in, ${await said(name)}`);
      await shot(`${name}-signing-in`);
      await row(name).getByRole("button", { name: "Open the page again" }).click();
      await page.waitForTimeout(1000);
      console.log("page:", (await app.evaluate(() => globalThis.opened)).map((url) => url.replace(/=[^&]{12,}/g, "=...")));
      await row(name).getByRole("button", { name: "Cancel" }).click();
      await page.waitForTimeout(3000);
      console.log(`canceled, ${await said(name)}`);
    } catch (error) {
      failed = true;
      console.log(`${name} FAILED`, error.message);
      await shot(`${name}-failed`);
    }
  }
} catch (error) {
  failed = true;
  console.log("FAILED", error.message);
  await shot("failed");
}
await app.close();
process.exit(failed ? 1 : 0);
