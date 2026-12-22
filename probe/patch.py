p = "src/app/main.ts"; s = open(p).read()
def put(old, new):
    global s
    assert s.count(old) == 1, (s.count(old), old); s = s.replace(old, new)
s = 'import { appendFileSync } from "node:fs";\nconst step = (...x: unknown[]) => appendFileSync(process.env.HOME + "/steps.log", `${(performance.now() / 1000).toFixed(2)} ${x.join(" ")}\\n`);\nstep("begins");\nsetInterval(() => step("alive", process.getActiveResourcesInfo().join(" ")), 2000);\nprocess.on("exit", () => step("exit"));\nprocess.on("uncaughtExceptionMonitor", (error, from) => step("UNCAUGHT", from, error?.stack ?? String(error), JSON.stringify(error)));\n' + s
put("  toolbox.close();\n  await Promise.all([...windows.values()].map(closed));\n  app.exit();", '  step("leaveNow", windows.size);\n  toolbox.close();\n  await Promise.all([...windows.values()].map(closed));\n  step("all closed");\n  app.exit();\n  step("after app.exit");')
put("  await Promise.race([desk?.close(), sleep(10_000)]);", '  step("desk closes", !!desk);\n  await Promise.race([desk?.close(), sleep(10_000)]);\n  step("desk closed");')
put("  await Promise.race([allDone(), sleep(300_000)]);", '  await Promise.race([allDone(), sleep(300_000)]);\n  step("all done");')
put('app.on("before-quit", () => (isQuitting = true));', 'app.on("before-quit", () => { step("before-quit", windows.size); isQuitting = true; });\napp.on("quit", () => step("quit"));')
put("    recall();\n    toolbox", '    step("ready");\n    recall();\n    toolbox')
put("  async function leave(): Promise<void> {", '  async function leave(): Promise<void> {\n    step("leave", isQuitting, open.desk?.busy());')
put('  window.on("closed", () => {', '  window.on("closed", () => {\n    step("closed", isQuitting);')
put("    await settled;\n    await toolbox.look();", '    await settled;\n    step("settled");\n    await toolbox.look();\n    step("looked");')
put("    isNewTrail = true;\n    send();\n    return \"\";", '    isNewTrail = true;\n    step("desk is open");\n    send();\n    return "";')
put("    const mended = await mendFolder(top)", '    step("mends");\n    const mended = await mendFolder(top)')
open(p, "w").write(s)
