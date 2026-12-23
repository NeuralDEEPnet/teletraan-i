// Opens a window many times, and tells how often it never gets a picture, and what brings one then.
const { app, BrowserWindow, protocol, ipcMain, screen } = require("electron");
const [mode, count, atOnce] = [process.env.MODE || "app", Number(process.env.COUNT || 100), Number(process.env.AT_ONCE || 4)];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
protocol.registerSchemesAsPrivileged([{ scheme: "lab", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const html = `<!doctype html><html><head><meta charset="utf8"><title>x</title><style>body{background:#cc6c1c;color:#111}</style><script type="module" src="page.js"></script></head><body></body></html>`;
const js = `addEventListener("error", () => {}); let n = 0; const draw = () => { document.body.innerHTML = "<h1>There</h1><p>" + ++n + "</p>"; lab.drawn(); };
requestAnimationFrame(draw); lab.hello().then(() => requestAnimationFrame(draw));`;
const hasFrame = (window) => Promise.race([window.webContents.executeJavaScript("new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done(true))); setTimeout(() => done(false), 1000); })"), sleep(3000).then(() => "no answer")]);
const counts = { ok: 0, missing: 0, cured: {} };
const cures = [
  ["nothing", async () => {}],
  ["wait", () => sleep(4000)],
  ["show", async (w) => w.show()],
  ["invalidate", async (w) => w.webContents.invalidate()],
  ["zoom", async (w) => { w.webContents.setZoomFactor(1.1); w.webContents.setZoomFactor(1); }],
  ["size", async (w) => { const [x, y] = w.getSize(); w.setSize(x + 1, y); await sleep(50); w.setSize(x, y); }],
  ["hide and show", async (w) => { w.hide(); await sleep(50); w.show(); }],
  ["minimize", async (w) => { w.minimize(); await sleep(200); w.restore(); }],
  ["reload", async (w) => { w.webContents.reload(); await sleep(1000); }],
];
const first = process.env.FIRST;
if (first) cures.sort(([one], [other]) => (other === first) - (one === first)).unshift(cures.splice(cures.findIndex(([name]) => name === "nothing"), 1)[0]);
async function one(index) {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const window = new BrowserWindow({ width: Math.min(Number(process.env.WIDE || 1024), width), height: Math.min(720, height), show: false, backgroundColor: "#cc6c1c", titleBarStyle: "hidden",
    ...(mode.includes("bare") ? {} : { titleBarOverlay: { color: "#00000000", symbolColor: "#2b1003", height: 62 } }), webPreferences: { preload: __dirname + "/preload.cjs", sandbox: true } });
  const at = Date.now(); const steps = [];
  let isReady = false, isLoaded = false;
  const fit = () => {
    if (window.isDestroyed()) return;
    const size = Math.min(1, window.getContentSize()[0] / 1120);
    if (!mode.includes("nozoom")) window.webContents.setZoomFactor(size);
    if (!mode.includes("nobar")) window.setTitleBarOverlay({ height: Math.round(62 * size) });
    steps.push("fit " + (Date.now() - at));
  };
  if (mode.startsWith("app")) window.webContents.on("dom-ready", fit);
  if (mode.startsWith("later")) window.webContents.on("did-finish-load", () => setTimeout(fit, index % 60));
  if (mode.startsWith("often")) window.webContents.on("dom-ready", async () => { for (let i = 0; i < 40; i++) { fit(); await sleep(3); } });
  if (process.env.FOCUS) {
    window.webContents.debugger.attach();
    window.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }).then(() => steps.push("focus " + (Date.now() - at)), (error) => steps.push(String(error)));
  }
  window.once("ready-to-show", () => { isReady = true; steps.push("ready " + (Date.now() - at)); });
  window.webContents.once("did-finish-load", () => { isLoaded = true; steps.push("loaded " + (Date.now() - at)); });
  window.loadURL(`lab://window-${window.webContents.id}/`);
  for (let i = 0; i < 1200 && !isLoaded; i++) await sleep(25);
  for (let i = 0; i < 120 && !isReady; i++) await sleep(25);
  if (isReady) counts.ok++;
  else {
    counts.missing++;
    const said = [];
    for (const [name, cure] of cures) {
      await cure(window);
      const has = await hasFrame(window);
      said.push(`${name}: ${has}`);
      if (has === true) { counts.cured[name] = (counts.cured[name] || 0) + 1; break; }
    }
    console.log("MISSING", mode, index, steps.join(", "), "|", said.join(", "), "| ready by now:", isReady, "| visible", window.isVisible());
  }
  window.destroy();
}
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  ipcMain.handle("hello", () => sleep(Math.random() * 20)); ipcMain.on("drawn", () => {});
  protocol.handle("lab", (request) => (request.url.endsWith(".js") ? new Response(js, { headers: { "content-type": "text/javascript" } }) : new Response(html, { headers: { "content-type": "text/html" } })));
  let next = 0;
  const from = Date.now();
  await Promise.all(Array.from({ length: atOnce }, async () => { while (next < count) await one(next++); }));
  console.log("RESULT", process.versions.electron, process.platform, mode, JSON.stringify(counts), Math.round((Date.now() - from) / 1000) + " s");
  app.exit(0);
});
