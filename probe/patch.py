def edit(p, pairs):
    s = open(p, encoding="utf8").read()
    for old, new in pairs:
        assert s.count(old) == 1, (p, s.count(old), old); s = s.replace(old, new)
    open(p, "w", encoding="utf8", newline="\n").write(s)
edit("test/app.test.ts", [
('test("closing it asks while an agent works, and the next start offers to carry on", async (t) => {\n    const { start, repo } = await open(t, "hang");', 'test("closing it asks while an agent works, and the next start offers to carry on", async (t) => {\n    const { start, repo, home } = await open(t, "hang");\n    const { readdirSync } = await import("node:fs");\n    const tell = (page: Page) => async (error: unknown) => {\n      console.log("PAGE", JSON.stringify(await page.locator("body").innerText()));\n      console.log("STEPS", readFileSync(join(home, "steps.log"), "utf8"));\n      for (const name of readdirSync(join(home, ".teletraan"), { recursive: true }) as string[]) if (/json/.test(name) && !/node_modules/.test(name)) console.log("FILE", name, readFileSync(join(home, ".teletraan", name), "utf8").slice(-1500));\n      throw error;\n    };'),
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
('    recall();\n    toolbox', '    step("ready");\n    recall();\n    toolbox'),
('    await settled;\n    await toolbox.look();', '    await settled;\n    step("settled");\n    await toolbox.look();\n    step("looked");'),
])
