import { constants, type Stats } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { app, BrowserWindow, protocol, session, type Session } from "electron";
import type { Look, Seen, Step } from "../pictures.ts";

// Shows a page that an agent made, and takes pictures of it. A program of its own, because nothing in it may reach the
// internet: a page is the work of a model, and one that could send something out would be a way around the sandbox of the
// agent. A page that hangs or takes up all memory can't hurt the app either.

const place = "copy://page";
// Like a website, so that a page finds its parts and can keep something for as long as it is open.
protocol.registerSchemesAsPrivileged([{ scheme: "copy", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

// Not even the name of a server can be looked up, because a name can carry something out as well.
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");
app.commandLine.appendSwitch("proxy-server", "http://127.0.0.1:1");
app.commandLine.appendSwitch("proxy-bypass-list", "<-loopback>");
for (const service of ["disable-background-networking", "disable-component-update"]) app.commandLine.appendSwitch(service);
if (process.platform === "darwin") {
  app.setActivationPolicy("prohibited");
  app.dock?.hide();
}

const types: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", json: "application/json", map: "application/json",
  webmanifest: "application/manifest+json", txt: "text/plain; charset=utf-8", md: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8", xml: "text/xml; charset=utf-8", wasm: "application/wasm",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon", bmp: "image/bmp",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", mp4: "video/mp4", webm: "video/webm", glb: "model/gltf-binary", gltf: "model/gltf+json",
};
const unknown = "application/octet-stream";
const typeOf = (file: string) => types[extname(file).slice(1).toLowerCase()] ?? unknown;

const isInside = (folder: string, path: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
const isSame = (one: Stats, other: Stats) => one.dev === other.dev && one.ino === other.ino;

/**
 * Reads a file of the copy. The agent can put a link there that leads to something of the person's, and can change it at
 * any time. So this looks where the file that is open really is.
 */
async function readInside(copy: string, path: string): Promise<Buffer | undefined> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(() => undefined);
  if (!file) return undefined;
  try {
    const about = await file.stat();
    if (!about.isFile() || about.size > 200e6) return undefined;
    const real = await realpath(path);
    return isInside(copy, real) && isSame(await lstat(real), about) ? await file.readFile() : undefined;
  } catch {
    return undefined;
  } finally {
    await file.close();
  }
}

/** Finds what a web server would send for this address. An app with a single page gets that one for every address. */
async function answerFor(copy: string, site: string, { url, headers }: Request): Promise<Response | undefined> {
  const path = decodeURIComponent(new URL(url).pathname);
  // Not a wrong name such as /order.html, because then the agent has to hear that.
  const isPage = extname(path) === "" || (headers.get("accept")?.includes("text/html") && typeOf(path) === unknown);
  const names = path.endsWith("/") ? [`${path}index.html`] : [path, ...(isPage ? [`${path}.html`, `${path}/index.html`] : [])];
  for (const name of [...names, ...(isPage ? ["/index.html"] : [])]) {
    const content = await readInside(copy, join(site, name));
    if (content) return new Response(new Uint8Array(content), { headers: { "content-type": typeOf(name), "x-dns-prefetch-control": "off" } });
  }
  return undefined;
}

/** Everything that the page asks for goes through here. */
function serveOnly(own: Session, copy: string, folder: string, notes: Notes): void {
  own.protocol.handle("copy", async (request) => {
    notes.waiting++;
    const answer = await answerFor(copy, folder, request).catch(() => undefined);
    notes.waiting--;
    notes.moved = Date.now();
    if (!answer) notes.missing.add(new URL(request.url).pathname);
    return answer ?? new Response("Not found", { status: 404 });
  });
  own.webRequest.onBeforeRequest(({ url }, answer) => {
    const isOurs = /^(copy|data|blob|devtools):/.test(url);
    if (!isOurs) notes.refused.add(URL.parse(url)?.host ?? url.slice(0, 80));
    answer({ cancel: !isOurs });
  });
  own.setPermissionCheckHandler(() => false);
  own.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  own.on("will-download", (event) => event.preventDefault());
}

/** Finds the folder of the website, which has to be in the copy. */
async function folderFor({ copy, site }: Look): Promise<string> {
  const folder = await realpath(resolve(copy, site)).catch(() => undefined);
  if (!folder || !isInside(copy, folder)) throw new Error(`There is no folder ${site} in the copy. If the project has a build, run that first.`);
  return folder;
}

/** Tells an agent that asked for a page that isn't there what it can ask for. */
async function nothingAt(path: string, folder: string, site: string): Promise<string> {
  const pages = (await readdir(folder)).filter((name) => /\.(html?|svg)$/i.test(name));
  return `There is no ${path} in ${site === "." ? "the copy" : site}. ${pages.length > 0 ? `These pages are there: ${pages.slice(0, 12).join(", ")}` : `Name the folder that holds the built website with "site".`}`;
}

class Notes {
  waiting = 0;
  /** When something last came. */
  moved = Date.now();
  /** How often the page went on to another one. */
  moves = 0;
  readonly missing = new Set<string>();
  readonly refused = new Set<string>();
  readonly said: string[] = [];

  /** All of it, in words for an agent. */
  read(): string[] {
    const list = (all: Iterable<string>) => [...all].slice(0, 12).join(", ");
    return [
      ...this.said.slice(0, 12),
      ...(this.missing.size > 0 ? [`Not there: ${list(this.missing)}`] : []),
      ...(this.refused.size > 0 ? [`It wanted something from ${list(this.refused)}, but a page has no way to the network here.`] : []),
    ];
  }
}

const quiet = 300;
/** Waits until nothing more comes, all letters have their shape, and the page had time to draw. But not for ever. Tells whether it drew. */
async function settle(window: BrowserWindow, notes: Notes): Promise<boolean> {
  const deadline = Date.now() + 8000;
  notes.moved = Date.now();
  for (;;) {
    const { moves } = notes;
    while (Date.now() < deadline && (notes.waiting > 0 || Date.now() - notes.moved < quiet)) await sleep(50);
    const isDrawn = (await inPage(window, "document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))")) === true;
    // At the last moment, another page can have begun, and it isn't there yet.
    if (Date.now() >= deadline || (notes.waiting === 0 && notes.moves === moves)) return isDrawn;
  }
}

/** Runs this next to the page's own code, which can't change what it does. */
function inPage(window: BrowserWindow, code: string): Promise<any> {
  const run = (tries: number): Promise<any> => window.webContents.executeJavaScriptInIsolatedWorld(999, [{ code }]).catch(async (error: Error) => {
    // At this very moment, the page went on to another one. So nothing has run yet, and the next one gets the question.
    if (tries === 0 || !/removed before script could run/.test(error.message)) throw error;
    await sleep(50);
    return run(tries - 1);
  });
  return Promise.race([run(5), sleep(5000, undefined, { ref: false })]);
}

/** The window shows nothing, whatever the page does. */
class NeverDraws extends Error {}
/**
 * Once in a while, above all on a busy computer, Chromium never begins to draw a window. The page itself works, but nobody
 * ever gets a picture of it. A page that keeps itself busy doesn't answer at all, and is another matter.
 */
async function mustDraw(window: BrowserWindow): Promise<void> {
  // It looks twice, because a page can also have been busy, and then it draws after that.
  for (let looks = 0; looks < 2; looks++) if ((await inPage(window, "new Promise((done) => requestAnimationFrame(() => done(true)))")) || !(await inPage(window, "true"))) return;
  throw new NeverDraws("This page can't be drawn on this computer right now.");
}

/** Finds something on the page by what a person would call it, and brings it into view. */
const find = (on: string, isField: boolean) => `(() => {
  const tidy = (text) => (text ?? "").replace(/\\s+/g, " ").trim(), plain = (text) => tidy(text).toLowerCase(), wanted = ${JSON.stringify(on)};
  const isSeen = (one) => { const box = one.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(one).visibility !== "hidden"; };
  const everything = [...document.querySelectorAll("*")].flatMap(function inside(one) { return one.shadowRoot ? [one, ...[...one.shadowRoot.querySelectorAll("*")].flatMap(inside)] : [one]; }).filter(isSeen);
  const fields = everything.filter((one) => one.matches("input, textarea, select, [contenteditable=''], [contenteditable=true], [role=textbox], [role=combobox], [role=searchbox]"));
  const controls = everything.filter((one) => one.matches("a, button, input, select, textarea, summary, label, option, [role], [onclick], [tabindex], [contenteditable]"));
  const namesOf = (one) => [one.getAttribute("aria-label"), ...[...(one.labels ?? [])].map((label) => label.textContent), one.placeholder, one.type === "submit" || one.type === "button" ? one.value : "", one.title, one.alt, one.matches("input, textarea, select") ? "" : one.textContent, one.name, one.id].map(tidy).filter(Boolean);
  let found;
  try { found = [...document.querySelectorAll(wanted)].find(isSeen); } catch {}
  for (const group of ${isField ? "[fields]" : "[controls, everything]"}) for (const fits of [(name) => name === plain(wanted), (name) => name.startsWith(plain(wanted)), (name) => name.includes(plain(wanted))])
    // The innermost one comes last.
    found ??= group.findLast((one) => namesOf(one).map(plain).some(fits));
  if (!found) return { names: [...new Set((${isField} ? fields : controls).map((one) => namesOf(one)[0]?.slice(0, 40)).filter(Boolean))].slice(0, 30) };
  found.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const box = found.getBoundingClientRect();
  return { x: Math.round(Math.min(innerWidth - 1, box.left + box.width / 2)), y: Math.round(Math.min(innerHeight - 1, box.top + box.height / 2)) };
})()`;

async function doStep(window: BrowserWindow, step: Step): Promise<void> {
  const { webContents: page } = window;
  const command = (name: string, params: object = {}) => page.debugger.sendCommand(name, params);
  const go = async (on: string, isField = false) => {
    const { x, y, names } = (await inPage(window, find(on, isField))) ?? {};
    if (x === undefined) throw new Error(`There is no ${isField ? "field" : "part"} called "${on}" on the page. ${names?.length > 0 ? `These are there: ${names.join(", ")}` : "There is nothing to use at all."}`);
    return { x, y };
  };
  const click = async (on: string, isField?: boolean) => {
    const place = { ...(await go(on, isField)), button: "left", clickCount: 1 };
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await command("Input.dispatchMouseEvent", { ...place, type });
  };
  const { on, text = "" } = step;
  switch (step.do) {
    case "click":
      if (!on) throw new Error('A click needs "on".');
      return click(on);
    case "type":
      if (on) await click(on, true);
      // What was there goes first.
      await inPage(window, "document.activeElement?.select?.()");
      return void (await command("Input.insertText", { text }));
    case "press": {
      const keyCode = { ArrowDown: "Down", ArrowUp: "Up", ArrowLeft: "Left", ArrowRight: "Right" }[text] ?? text;
      if (on) await click(on, true);
      page.sendInputEvent({ type: "keyDown", keyCode });
      if (/^(.|Enter)$/.test(keyCode)) page.sendInputEvent({ type: "char", keyCode });
      return page.sendInputEvent({ type: "keyUp", keyCode });
    }
    case "scroll":
      if (on) return void (await go(on));
      return void (await inPage(window, "scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })"));
    case "wait":
      return sleep(Math.min(5000, Number(text) || 1000));
  }
}

let count = 0;
const patienceHere = 40_000;
const levels: Record<string, string> = { error: "Error on the page: ", warning: "Warning on the page: " };

/** Looks at a page, with a new window if the first one never draws. All of that together has one time limit. */
async function look(what: Look): Promise<Seen> {
  const end = Date.now() + (what.patience ?? patienceHere);
  for (let tries = 1; ; tries++) {
    try {
      return await lookOnce(what, end);
    } catch (error) {
      if (!(error instanceof NeverDraws) || tries === 3) throw error;
    }
  }
}

async function lookOnce(what: Look, end: number): Promise<Seen> {
  const { page, site, width, height, isWhole, steps = [], patience = patienceHere } = what;
  // The place where all of its links have been followed, because that is what a file is compared with.
  const copy = await realpath(what.copy);
  const folder = await folderFor({ ...what, copy });
  const address = new URL(page, `${place}/`);
  if (address.origin !== new URL(place).origin || address.host !== new URL(place).host) throw new Error(`A page is named by its address in that folder, such as "/about.html", and not ${page}.`);
  const notes = new Notes();
  // Each one has a memory of its own, which goes with it.
  const own = session.fromPartition(`look-${++count}`);
  serveOnly(own, copy, folder, notes);
  const window = new BrowserWindow({
    show: false, frame: false, width, height, useContentSize: true,
    webPreferences: { session: own, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true, backgroundThrottling: false, spellcheck: false },
  });
  const { webContents } = window;
  /** What it does now, for whoever wonders why it takes so long. */
  let doing = "opening a window";
  /** Who waits for the page to go on to another one. */
  let onMove = () => {};
  try {
    webContents.setAudioMuted(true);
    webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    webContents.setWindowOpenHandler(({ url }) => (notes.said.push(`It wanted to open a window with ${url.slice(0, 200)}`), { action: "deny" }));
    // A link to another website leaves the page as it is.
    webContents.on("will-navigate", (event) => {
      if (event.url.startsWith(`${place}/`)) return;
      event.preventDefault();
      notes.said.push(`It wanted to go to ${event.url.slice(0, 200)}`);
    });
    webContents.on("did-navigate", () => (notes.moves++, onMove()));
    webContents.on("console-message", ({ level, message }) => {
      const kind = levels[level];
      if (kind && !message.includes("Electron Security Warning")) notes.said.push(kind + message.slice(0, 400));
    });
    const gone = new Promise<never>((_, reject) => {
      webContents.on("render-process-gone", (_event, { reason }) => reject(new Error(`The page ended by itself (${reason}).`)));
      setTimeout(() => reject(new Error(`The page took more than ${patience / 1000} seconds. That was while ${doing}.`)), Math.max(0, end - Date.now())).unref();
    });
    gone.catch(() => {});
    return await Promise.race([gone, photograph()]);
  } finally {
    // One that hangs doesn't end by itself.
    webContents.forcefullyCrashRenderer();
    window.destroy();
    own.protocol.unhandle("copy");
  }

  async function photograph(): Promise<Seen> {
    // Nothing answers before the window has shown something, and the page has to know its size from the start.
    await webContents.loadURL("about:blank");
    webContents.debugger.attach("1.3");
    const command = (name: string, params: object = {}) => webContents.debugger.sendCommand(name, params);
    const measure = (height: number) => command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width < 600 });
    await measure(height);
    // So that nothing is caught halfway in.
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    doing = "loading the page";
    await webContents.loadURL(address.href).catch((error: Error) => {
      // One that goes on to another page at once is no fault.
      if (!/ERR_ABORTED/.test(error.message)) throw error;
    });
    if (notes.missing.has(address.pathname)) throw new Error(await nothingAt(address.pathname, folder, site));
    doing = "waiting until the page was quiet";
    if (!(await settle(window, notes))) await mustDraw(window);
    for (const [index, step] of steps.entries()) {
      doing = `doing step ${index + 1}`;
      await doStep(window, step).catch((error: Error) => {
        throw new Error(`Step ${index + 1} did not work. ${error.message}`);
      });
      await settle(window, notes);
    }
    doing = "taking the picture";
    let shown = height;
    for (let round = 1; ; round++) {
      const url = webContents.getURL();
      const nextMove = () => new Promise<undefined>((resolve) => (onMove = () => resolve(undefined)));
      let [before, moved] = [notes.moves, nextMove()];
      /** If the page goes on to another one meanwhile, most of these never come to an end. Then it is undefined. */
      const unlessMoved = async (name: string, params?: object): Promise<any> =>
        notes.moves === before ? Promise.race([command(name, params), moved]).catch((error: Error) => {
          // The other one is just about to come.
          if (!/Not attached to an active page/.test(error.message)) throw error;
        }) : undefined;
      const length = isWhole && (await unlessMoved("Page.getLayoutMetrics"))?.cssContentSize.height;
      const wanted = isWhole ? Math.min(6000, Math.max(shown, Math.ceil(length || 0))) : height;
      if (wanted !== shown) {
        await measure((shown = wanted));
        await settle(window, notes);
        // Some load themselves again when their size changes. That is over now, and would happen each time. Any other page can
        // be the one that the first one led to, and then it has a size of its own. But if it is so again, it also comes from this.
        if (round > 1 || webContents.getURL() === url) [before, moved] = [notes.moves, nextMove()];
      }
      const capture = async (params: object): Promise<Buffer | undefined> => {
        const taken = await unlessMoved("Page.captureScreenshot", params);
        return taken && Buffer.from(taken.data, "base64");
      };
      const area = { x: 0, y: 0, width, height: shown };
      // More than this, no model looks at.
      const scale = Math.min(1, 1568 / Math.max(width, shown)) / 2;
      const [sharp, small] = [await capture({ format: "webp", quality: 88 }), await capture({ format: "jpeg", quality: 85, clip: { ...area, scale } })];
      if (sharp && small && notes.moves === before) return { title: webContents.getTitle(), notes: notes.read(), width, height: shown, sharp, small };
      // That other one is what somebody would see now, and it can be shorter. From then on, the size stays, because some pages
      // answer each change of it. It is said again because a picture that never came to an end can have left its own behind.
      if (round === 1) shown = height;
      await measure(shown);
      await settle(window, notes);
    }
  }
}

process.on("message", async ({ id, what }: { id: number; what: Look }) => {
  const answer = await look(what).then(
    ({ small, sharp, ...seen }) => ({ seen: { ...seen, small: small.toString("base64"), sharp: sharp.toString("base64") } }),
    (error: Error) => ({ problem: error.message }),
  );
  process.send?.({ id, ...answer });
});
process.on("disconnect", () => app.exit());
app.on("window-all-closed", () => {});
void app.whenReady().then(() => process.send?.({ isReady: true }));
