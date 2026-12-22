// Whether a notification of the installed app reaches the system.
import { _electron } from "playwright-core"; import { homedir } from "node:os"; import { join } from "node:path"; import { createRequire } from "node:module"; import { existsSync } from "node:fs";
const program = join(homedir(), ".teletraan", "program");
const mac = join(homedir(), "Applications", "Teletraan I.app", "Contents", "MacOS", "Electron");
const own: string = process.platform === "darwin" ? mac : createRequire(join(program, "package.json"))("electron");
for (const [what, executablePath, args] of [["installed", own, process.platform === "darwin" ? [] : [program]], ["bare Electron", createRequire(join(program, "package.json"))("electron"), [program]]] as [string, string, string[]][]) {
  if (what === "bare Electron" && process.platform !== "darwin") continue;
  const app = await _electron.launch({ executablePath, args, env: { ...process.env, TELETRAAN_FROM_TERMINAL: "1", ANTHROPIC_API_KEY: "t" } as Record<string, string> });
  await app.firstWindow();
  console.log(what, await app.evaluate(({ app }) => ({ name: app.getName(), exe: app.getPath("exe"), data: app.getPath("userData"), packaged: app.isPackaged })));
  console.log(what, await app.evaluate(({ Notification }) => new Promise((resolve) => {
    if (!Notification.isSupported()) return resolve("not supported");
    const call = new Notification({ title: "Heron needs you", body: "git push origin HEAD:theme-preview" });
    call.on("show", () => resolve("shown")); call.on("failed", (_e, error) => resolve(`failed: ${error}`)); setTimeout(() => resolve("no answer in 6 s"), 6000); call.show();
  })));
  if (process.platform === "darwin") { const { execFileSync } = await import("node:child_process"); execFileSync("screencapture", ["-x", `shots/5-notified-${what.replaceAll(" ", "-")}.png`]); }
  else { const { execFileSync } = await import("node:child_process"); execFileSync("powershell", ["-Command", "Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $a = [System.Windows.Forms.SystemInformation]::VirtualScreen; $p = New-Object System.Drawing.Bitmap $a.Width, $a.Height; [System.Drawing.Graphics]::FromImage($p).CopyFromScreen($a.Location, [System.Drawing.Point]::Empty, $a.Size); $p.Save(\"$PWD\\shots\\5-notified.png\")"]); }
  await app.close();
}
console.log(existsSync("shots"));
