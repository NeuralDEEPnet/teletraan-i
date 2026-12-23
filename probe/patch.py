def edit(p, pairs):
    s = open(p, encoding="utf8").read()
    for old, new in pairs:
        assert s.count(old) == 1, (p, s.count(old), old); s = s.replace(old, new)
    open(p, "w", encoding="utf8", newline="\n").write(s)
edit("test/app.test.ts", [
("return { start, startWith, env, home,", "return { apps, start, startWith, env, home,"),
('test("closing it asks while an agent works, and the next start offers to carry on", async (t) => {\n    const { start, repo } = await open(t, "hang");', 'test("closing it asks while an agent works, and the next start offers to carry on", async (t) => {\n    const { start, repo, home, apps } = await open(t, "hang");\n    const { readdirSync } = await import("node:fs");\n    const tell = (page: Page) => async (error: unknown) => {\n      const now = () => Promise.all([page.evaluate(() => [document.visibilityState, document.hasFocus(), innerWidth, innerHeight, Math.round(performance.now()), document.body.innerText.length]), apps.at(-1)!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => [window.isVisible(), window.isMinimized(), window.isFocused(), window.getBounds()]))]);\n      console.log("NOW", JSON.stringify(await now()));\n      console.log("FRAME", await page.evaluate(() => Promise.race([new Promise((done) => requestAnimationFrame(() => done("there is one"))), new Promise((done) => setTimeout(() => done("none for 3 s"), 3000))])));\n      await apps.at(-1)!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show()); await page.waitForTimeout(1500);\n      console.log("SHOWN", JSON.stringify(await now()));\n      console.log("STEPS", readFileSync(join(home, "steps.log"), "utf8"));\n      for (const name of readdirSync(join(home, ".teletraan"), { recursive: true }) as string[]) if (/json/.test(name) && !/node_modules/.test(name)) console.log("FILE", name, readFileSync(join(home, ".teletraan", name), "utf8").slice(-1500));\n      throw error;\n    };'),
('''    await page.getByText("What do you want done?").first().waitFor();
    await say(page, "Renew the page");
    await page.locator(".tile", { hasText: "Working" }).waitFor();

    const sizeOf''', '''    await page.getByText("What do you want done?").first().waitFor().catch(tell(page));
    await say(page, "Renew the page");
    await page.locator(".tile", { hasText: "Working" }).waitFor();

    const sizeOf'''),
('''await again.locator(".next button", { hasText: "Carry on with: Renew the page" }).click();''', '''await again.locator(".next button", { hasText: "Carry on with: Renew the page" }).click().catch(tell(again));'''),
])
step = '''import { appendFileSync as note } from "node:fs";
import { homedir as whose } from "node:os";
export const step = (...x: unknown[]) => note(whose() + "/steps.log", `${process.pid} ${(performance.now() / 1000).toFixed(2)} ${x.map((y) => typeof y === "string" ? y : JSON.stringify(y)).join(" ")}\\n`);
'''
s = open("src/process.ts", encoding="utf8").read()
s = s.replace("  new Promise((resolve) => {\n    const child = spawn(program!, args,", "  new Promise((resolve) => {\n    step('asks', program, args);\n    const child = spawn(program!, args,", 1)
s = s.replace("      asked.delete(child);\n", "      asked.delete(child);\n      step('answer', args.slice(0, 3), code, said.stdout.slice(0, 200), said.stderr.slice(0, 300));\n", 1)
assert s.count("step(") == 2
open("src/process.ts", "w", encoding="utf8", newline="\n").write(step + s)
edit("src/app/toolbox.ts", [
("  async function look(): Promise<void> {\n", "  async function look(): Promise<void> {\n    step('looks');\n"),
("    missingStep = (await canMakeSandbox())", "    step('sees', tools);\n    missingStep = (await canMakeSandbox())"),
('import type { ChildProcess', 'import type { ChildProcess') if False else ("export function openToolbox(", "import { step } from \"../process.ts\";\nexport function openToolbox("),
])
edit("src/app/main.ts", [
('let awake: number | undefined;', 'import { step } from "../process.ts";\nstep("begins");\nprocess.on("uncaughtExceptionMonitor", (error, from) => step("UNCAUGHT", from, String(error?.stack ?? error)));\nprocess.on("unhandledRejection", (error: any) => step("REJECTED", String(error?.stack ?? error)));\nlet awake: number | undefined;'),
('    await settled;\n    // The person can have started or stopped using Git there since the last look.\n', '    await settled;\n    step("project", path);\n'),
('    isNewTrail = true;\n    send();\n    return "";', '    isNewTrail = true;\n    step("desk is open");\n    send();\n    return "";'),
('.then((problem) => {\n', '.then((problem) => {\n    step("PROBLEM", problem);\n'),
('      start() {\n', '      start() {\n        step("the page starts");\n'),
('  window.once("ready-to-show", show);\n', '  for (const what of ["ready-to-show", "show", "hide"]) window.on(what as "show", () => step("window", what));\n  for (const what of ["did-finish-load", "dom-ready", "render-process-gone"]) window.webContents.on(what as "dom-ready", () => step("contents", what));\n  window.once("ready-to-show", show);\n'),
('setTimeout(show, 2000)', '''setTimeout(async () => {
    if (isShown || isLeaving || isEnding || window.isDestroyed()) return;
    step("LATE SHOW");
    const has = () => Promise.race([window.webContents.executeJavaScript("new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done(true))); setTimeout(() => done(false), 1000); })"), sleep(3000).then(() => "no answer")]);
    const cures: [string, () => unknown][] = [["nothing", () => {}], ["show", show], ["invalidate", () => window.webContents.invalidate()], ["zoom", () => { const size = window.webContents.getZoomFactor(); window.webContents.setZoomFactor(size * 1.1); window.webContents.setZoomFactor(size); }], ["size", async () => { const [x, y] = window.getSize(); window.setSize(x! + 1, y!); await sleep(50); window.setSize(x!, y!); }], ["hide and show", async () => { window.hide(); await sleep(50); window.show(); }], ["minimize", async () => { window.minimize(); await sleep(200); window.restore(); }], ["reload", async () => { window.webContents.reload(); await sleep(1000); }]];
    for (const [name, cure] of cures) { await cure(); const now = await has(); step("LATE", name, now); if (now === true) break; }
  }, 2000)'''),
('    recall();\n    toolbox', '    step("ready");\n    recall();\n    toolbox'),
('    await settled;\n    await toolbox.look();', '    await settled;\n    step("settled");\n    await toolbox.look();\n    step("looked");'),
])

edit("src/app/page/state.ts", [("setTimeout(now, 250)", "setTimeout(() => { console.log('LATE DRAW ' + document.visibilityState + ' at ' + Math.round(performance.now())); now(); }, 250)")])
edit("src/app/main.ts", [("  let isShown = false;\n", "  let isShown = false;\n  window.webContents.on('console-message', (event: any) => { if (/LATE/.test(event.message)) step(event.message); });\n")])
edit("test/app.test.ts", [("    // Nobody asks a window for a picture while others cover it.", "    console.log('SO FAR', readFileSync(join(home, 'steps.log'), 'utf8').split('\\n').filter((line) => /LATE|begins|window|contents/.test(line)).join(' | '));\n    // Nobody asks a window for a picture while others cover it.")])
