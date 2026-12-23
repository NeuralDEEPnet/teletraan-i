p = "src/app/main.ts"
s = open(p, encoding="utf8").read()
def edit(old, new):
    global s
    assert s.count(old) == 1, (s.count(old), old); s = s.replace(old, new)
edit("let awake: number | undefined;", '''const told: string[] = [];
const tell = (...what: unknown[]) => void told.push(`${Math.round(performance.now())} ${what.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}`);
app.on("child-process-gone", (_event, details) => tell("GONE", details));
app.on("gpu-info-update", () => tell("gpu info"));
let isTold = false;
async function examine(window: BrowserWindow, isReady: () => boolean): Promise<void> {
  if (isTold) return;
  isTold = true;
  const has = () => Promise.race([window.webContents.executeJavaScript("new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done(true))); setTimeout(() => done(false), 1000); })"), sleep(3000).then(() => "no answer")]);
  const cures: [string, () => unknown][] = [["nothing", () => {}], ["wait", () => sleep(3000)], ["show", () => window.show()], ["wait shown", () => sleep(3000)], ["invalidate", () => window.webContents.invalidate()],
    ["zoom", () => { const size = window.webContents.getZoomFactor(); window.webContents.setZoomFactor(size * 1.1); window.webContents.setZoomFactor(size); }],
    ["size", async () => { const [x, y] = window.getSize(); window.setSize(x! + 1, y!); await sleep(50); window.setSize(x!, y!); }],
    ["hide and show", async () => { window.hide(); await sleep(50); window.show(); }], ["minimize", async () => { window.minimize(); await sleep(200); window.restore(); }],
    ["capture", async () => { tell("picture", await Promise.race([window.webContents.capturePage().then((image) => image.getSize(), String), sleep(2000).then(() => "none")])); }],
    ["reload", async () => { window.webContents.reload(); await sleep(1500); }]];
  const was = isReady();
  let cure = "";
  for (const [name, cured] of cures) {
    await cured();
    const now = await has();
    tell(name, now);
    if (now === true) { cure = name; break; }
  }
  const isBad = !was || cure !== "nothing" || !window.isVisible();
  const isCured = told.filter((line) => /did-start-loading/.test(line)).length > 1;
  console.log(`START ${isBad ? "BAD" : isCured ? "CURED" : "fine"} ready ${was} then ${isReady()} cure ${cure || "none"} ${isBad || isCured ? told.join(" | ") + " " + JSON.stringify(app.getGPUFeatureStatus()) : ""}`);
  process.stdout.write("", () => app.exit(0));
}
let awake: number | undefined;''')
edit('  window.once("ready-to-show", show);\n', '''  let isReady = false;
  window.once("ready-to-show", show);
  window.once("ready-to-show", () => { isReady = true; if (!process.env.STAY) setTimeout(() => void examine(window, () => isReady), 300); });
  for (const what of ["ready-to-show", "show", "hide", "focus", "blur", "resize"]) window.on(what as "show", () => tell("window", what));
  for (const what of ["did-start-loading", "did-navigate", "did-finish-load", "dom-ready", "render-process-gone", "zoom-changed"]) window.webContents.on(what as "dom-ready", () => tell("contents", what));
  window.webContents.once("did-finish-load", () => setTimeout(() => void examine(window, () => isReady), 12000));
''')
edit("    window.webContents.setZoomFactor(size);\n", '    window.webContents.setZoomFactor(size);\n    tell("fit", size);\n')
open(p, "w", encoding="utf8", newline="\n").write(s)
