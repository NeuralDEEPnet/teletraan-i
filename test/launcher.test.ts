import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { terminalSettings } from "../src/app/terminal.ts";
import { cleanEnv, putFiles, setup } from "./setup.ts";

const isWindows = process.platform === "win32";

test("the app goes among the other apps, again and again", { timeout: 120_000 }, (t) => {
  const { home } = setup(t);
  const env = cleanEnv(home);
  const add = () => execFileSync(process.execPath, ["src/app/add-to-apps.ts"], { env, encoding: "utf8" });
  add();
  assert.match(add(), /Open it (from|with) /);
  const program = resolve(".");
  if (process.platform === "linux") {
    const entry = readFileSync(join(home, ".local/share/applications/teletraan-i.desktop"), "utf8");
    assert.match(entry, /^\[Desktop Entry\]\nType=Application\nName=Teletraan I\n/);
    assert.ok(entry.includes(`\nExec="${program}/node_modules/electron/dist/electron" "${program}"\n`), entry);
    assert.ok(existsSync(entry.match(/^Icon=(.*)$/m)![1]!));
  }
  if (process.platform === "darwin") {
    const app = join(home, "Applications", "Teletraan I.app");
    const value = (name: string) => execFileSync("plutil", ["-extract", name, "raw", join(app, "Contents", "Info.plist")], { encoding: "utf8" }).trim();
    assert.deepEqual([value("CFBundleName"), value("CFBundleDisplayName")], ["Teletraan I", "Teletraan I"]);
    assert.ok(existsSync(join(app, "Contents", "Resources", value("CFBundleIconFile"))));
    assert.ok(readFileSync(join(app, "Contents", "Resources", "app", "start.js"), "utf8").includes(JSON.stringify(join(program, "src", "app", "main.ts"))));
    // Without a whole seal, macOS shows no notifications of it.
    execFileSync("codesign", ["--verify", "--strict", app], { stdio: "pipe" });
  }
  if (isWindows) {
    const file = join(env.APPDATA!, "Microsoft", "Windows", "Start Menu", "Programs", "Teletraan I.lnk");
    const read = `$link = (New-Object -ComObject WScript.Shell).CreateShortcut('${file}'); $link.TargetPath; $link.Arguments; $link.IconLocation`;
    const [target, words, icon] = execFileSync("powershell", ["-NoProfile", "-Command", read], { encoding: "utf8" }).split(/\r?\n/);
    assert.deepEqual([target, words, icon], [join(program, "node_modules", "electron", "dist", "electron.exe"), `"${program}"`, `${join(program, "src", "app", "icon", "icon.ico")},0`]);
  }
});

test("an app without a terminal asks the person's shell what they set up there", { skip: isWindows && "Windows gives this to every program", timeout: 60_000 }, async (t) => {
  const { home } = setup(t);
  const ask = (profile: string, patience?: number) => {
    putFiles(home, { ".bash_profile": profile });
    return terminalSettings({ HOME: home, SHELL: "/bin/bash", PATH: "/usr/bin:/bin" }, patience);
  };
  const found = await ask('echo "Welcome back"\nread -p "Update now? " answer\nexport PATH="/my/tools:$PATH" HTTPS_PROXY="http://proxy.example:8080"\nsleep 20 &\n');
  assert.match(found.PATH!, /^\/my\/tools:/);
  assert.equal(found.HTTPS_PROXY, "http://proxy.example:8080");
  assert.equal(found.ELECTRON_RUN_AS_NODE, undefined);
  assert.deepEqual(await ask("sleep 20\n", 500), {}, "it doesn't wait forever");
  assert.deepEqual(await terminalSettings({ HOME: home, SHELL: "/no/such/shell" }), {});
});
