// Opens many windows in one Electron that Playwright has started.
import { _electron } from "playwright-core";
const app = await _electron.launch({ args: [...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), "probe/frames"], env: process.env as Record<string, string> });
app.process().stdout!.on("data", (text) => process.stdout.write(String(text)));
await new Promise((done) => app.process().once("close", done));
