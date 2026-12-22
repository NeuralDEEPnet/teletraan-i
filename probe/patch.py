import sys
p = "src/app/main.ts"; s = open("probe/main-before.txt" if sys.argv[1] == "before" else p).read()
def put(old, new):
    global s
    assert s.count(old) == 1, (s.count(old), old); s = s.replace(old, new)
s = 'import { appendFileSync } from "node:fs";\nconst step = (...x: unknown[]) => appendFileSync(process.env.HOME + "/steps.log", `${(performance.now() / 1000).toFixed(2)} ${x.join(" ")}\\n`);\nstep("begins");\nsetInterval(() => step("alive", process.getActiveResourcesInfo().join(" ")), 2000);\nprocess.on("exit", () => step("exit"));\nprocess.on("uncaughtExceptionMonitor", (error, from) => step("UNCAUGHT", from, error?.stack ?? String(error), JSON.stringify(error)));\n' + s
put("  toolbox.close();\n  await Promise.all([...windows.values()].map(closed));\n  app.exit();", '  step("leaveNow", windows.size);\n  toolbox.close();\n  await Promise.all([...windows.values()].map(closed));\n  step("all closed");\n  app.exit();\n  step("after app.exit");')
put("async function closed({ desk }: Open): Promise<void> {", 'async function closed({ desk }: Open): Promise<void> {\n  step("desk closes", !!desk);')
put('app.on("before-quit", () => (isQuitting = true));', 'app.on("before-quit", () => { step("before-quit", windows.size); isQuitting = true; });\napp.on("quit", () => step("quit"));')
put("    recall();\n    toolbox", '    step("ready");\n    recall();\n    toolbox')
s = s.replace('"render-process-gone", () =>', '"render-process-gone", (_e, about) => step("render-process-gone", JSON.stringify(about), window.isDestroyed()) as undefined ||')
put("  async function leave(): Promise<void> {", '  async function leave(): Promise<void> {\n    step("leave", isQuitting, open.desk?.busy());')
put('  window.on("closed", () => {', '  window.on("closed", () => {\n    step("closed", isQuitting);')
put("    await settled;\n    await toolbox.look();", '    await settled;\n    step("settled");\n    await toolbox.look();\n    step("looked");')
put("    isNewTrail = true;\n    send();\n    return \"\";", '    isNewTrail = true;\n    step("desk is open");\n    send();\n    return "";')
open(p, "w").write(s)
