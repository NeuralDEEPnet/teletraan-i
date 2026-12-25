import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { extname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, net, Notification, powerSaveBlocker, protocol, screen, session, shell, systemPreferences, type IpcMainInvokeEvent, type Rectangle } from "electron";
import { github } from "../builds.ts";
import type { Entry } from "../core.ts";
import { nameOf, projectAt } from "../folder.ts";
import { openPhoneLink } from "./phone-link.ts";
import { folder as ownFolder, providers } from "../room.ts";
import { allDone } from "../store.ts";
import { newParts } from "../whats-new.ts";
import { forgetNewerPowerShell, lookInNewPlaces } from "../which.ts";
import { mendFolder } from "../workspace.ts";
import { openCamera } from "./camera.ts";
import { openDesk, type Desk } from "./desk.ts";
import { appId, iconFile, toastId } from "./identity.ts";
import { openSpeech, type Speech } from "./speech.ts";
import { terminalMark, terminalSettings } from "./terminal.ts";
import { openToolbox, type Toolbox } from "./toolbox.ts";
import type { Layout, News, WindowCalls } from "./view.ts";

/** Where the page of a window is. Each has a place of its own, because Chromium keeps one size of letters for all pages of a place. */
const addressOf = (window: number) => `teletraan://window-${window}/`;
/** With less room than this, the page would no longer show everything, so it gets smaller. */
const enough = { width: 900, height: 580 };
/** The room that the page is laid out for. In a bigger window everything grows along, up to this many times. */
const roomy = { width: 1320, height: 800, most: 1.3 };
const inPage = (name: string) => fileURLToPath(new URL(`page/${name}`, import.meta.url));

interface Open {
  window: BrowserWindow;
  desk?: Desk;
  /** The project that it is about to show. */
  opening?: string;
  calls: WindowCalls;
  /** Makes everything as big as the person wants it, or as the window can hold. */
  fit(): void;
  /** Tells the page what is different. */
  send(): void;
}
const windows = new Map<number, Open>();
let toolbox: Toolbox;
let speech: Speech;
let phone: ReturnType<typeof openPhoneLink>;
let camera: ReturnType<typeof openCamera>;
/** Nothing looks for a program before this is done. */
let settled: Promise<void>;

/** All that the app itself keeps. Everything about the work is in the core's own files. */
const settings = {
  /** The projects that the person opened, newest first. */
  recent: [] as string[],
  /** Whether it says out loud when an agent needs the person. */
  speaks: false,
  /** Whether a paired phone can reach this computer. */
  phone: false,
  /** Where the last window was. */
  place: undefined as (Rectangle & { isMaximized: boolean }) | undefined,
  /** How big the person wants letters and everything else. 0 follows the size of each window. */
  size: 0,
  /** What the person dragged or switched in the windows. */
  layout: {} as Layout,
  /** The new parts that the person knows of. For somebody who starts today, nothing is new. */
  seen: newParts.map(({ id }) => id as string),
};
const settingsFile = () => join(app.getPath("userData"), "settings.json");
function recall(): void {
  try {
    const { recent, speaks, phone, place, size, layout, seen = [] } = JSON.parse(readFileSync(settingsFile(), "utf8"));
    Object.assign(settings, { recent: recent.filter(existsSync), speaks: speaks === true, phone: phone === true, place, size: size || 0, layout: cleanLayout(layout), seen });
  } catch {
    // This is the first start.
  }
}
/** Takes only what a layout can hold, whoever wrote it. */
function cleanLayout(given: Layout | undefined): Layout {
  const width = (value: unknown) => (typeof value === "number" && value >= 0 && value < 10_000 ? Math.round(value) : undefined);
  const { left, right, middle } = given ?? {};
  return { left: width(left), right: width(right), middle: middle === "map" || middle === "team" ? middle : undefined };
}
function keep(change: Partial<typeof settings>): void {
  Object.assign(settings, change);
  writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}
function remember(project: string): void {
  keep({ recent: [...new Set([project, ...settings.recent])].slice(0, 8) });
  offerRecent();
}

/** Offers the person's projects where a right click on the app's icon shows them. */
function offerRecent(): void {
  const projects = settings.recent.map((path) => ({ path, name: nameOf(path) }));
  app.dock?.setMenu(Menu.buildFromTemplate(projects.map(({ path, name }) => ({ label: name, toolTip: path, click: () => void openAgain(path) }))));
  if (process.platform !== "win32") return;
  const quoted = (path: string) => `"${path.replace(/\\$/, "\\\\")}"`;
  const items = projects.map(({ path, name }) => ({ type: "task" as const, title: name, description: path, program: process.execPath, args: `${quoted(app.getAppPath())} ${quoted(path)}`, iconPath: iconFile("ico"), iconIndex: 0 }));
  app.setJumpList([{ type: "custom", name: "Projects", items }]);
}

const sizes = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
/** Makes everything in all windows one step bigger or smaller than it is now. */
function changeSize(step: "bigger" | "smaller", window = BrowserWindow.getFocusedWindow()): void {
  const now = window?.webContents.getZoomFactor() ?? (settings.size || 1);
  setSize((step === "bigger" ? sizes.find((size) => size > now + 0.01) : sizes.findLast((size) => size < now - 0.01)) ?? now);
}
function setSize(size: number): void {
  keep({ size });
  windows.forEach(({ fit }) => fit());
  sendAll();
}

/** Shows what is new, in all windows. */
function sendAll(): void {
  windows.forEach(({ send }) => send());
}

let awake: number | undefined;
/** Keeps the computer from falling asleep while agents work, and shows on the app's icon how many requests wait. */
function onWork(): void {
  const desks = [...windows.values()].flatMap(({ desk }) => desk ?? []);
  const isWorking = desks.some((desk) => desk.busy() > 0);
  if (isWorking && awake === undefined) awake = powerSaveBlocker.start("prevent-app-suspension");
  if (!isWorking && awake !== undefined) awake = void powerSaveBlocker.stop(awake);
  app.setBadgeCount(desks.reduce((count, desk) => count + desk.view().requests.length, 0));
}

/** Waits until its agents stopped, but not forever. One that doesn't stop ends together with the app. */
async function closed({ desk }: Open): Promise<void> {
  await Promise.race([desk?.close(), sleep(10_000)]);
  // A merge writes the files itself, and must not stop halfway. If it does all the same, the next start puts them back.
  await Promise.race([allDone(), sleep(300_000)]);
  // If a program that the app started still runs when the last window goes, such as Git, Electron can hang there for
  // good. Nobody would see that, but the app would not open again.
  for (let [tries, quiet] = [0, 0]; tries < 100 && quiet < 3; tries++) {
    await sleep(50);
    quiet = process.getActiveResourcesInfo().includes("ProcessWrap") ? 0 : quiet + 1;
  }
}

const withProject = (project: string) => [...windows.values()].find(({ desk }) => desk?.view().project.path === project);

function bringUp({ window }: Open): void {
  if (window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** For when the app is started once more. */
async function openAgain(folder: string | undefined): Promise<void> {
  await settled;
  const project = folder && (await projectAt(folder).then(({ top }) => top, () => folder));
  const open = project ? withProject(project) : windows.values().next().value;
  if (open) bringUp(open);
  else openWindow(project);
}

/** Where a new window goes: where the last one was, if there still is a screen, and otherwise into the middle. */
function placeForWindow(): Partial<Rectangle> {
  const { place } = settings;
  if (place && windows.size === 0) {
    const { x, y, width, height } = screen.getDisplayMatching(place).workArea;
    // Enough of the hood is on the screen to take hold of it.
    if (place.x < x + width - 200 && place.x + place.width > x + 200 && place.y > y - 20 && place.y < y + height - 60) return { x: place.x, y: place.y, width: place.width, height: place.height };
  }
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  return { width: Math.min(1480, width), height: Math.min(920, height) };
}

function openWindow(repo?: string): void {
  const place = placeForWindow();
  const window = new BrowserWindow({
    ...place, minWidth: 800, minHeight: 500, show: false, title: "Teletraan I", backgroundColor: "#cc6c1c", autoHideMenuBar: true,
    titleBarStyle: "hidden", titleBarOverlay: { color: "#00000000", symbolColor: "#2b1003", height: 62 }, trafficLightPosition: { x: 18, y: 24 },
    ...(process.platform === "darwin" ? {} : { icon: iconFile(process.platform === "win32" ? "ico" : "png") }),
    webPreferences: { preload: inPage("../preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  let isShown = false;
  const show = (): boolean => {
    if (isShown || isLeaving || isEnding || window.isDestroyed()) return false;
    if (place.x !== undefined && settings.place?.isMaximized) window.maximize();
    window.show();
    return (isShown = true);
  };
  // Not before there is something to see. On a Mac, it would be black until then.
  window.once("ready-to-show", show);
  // On Windows without a graphics card, about one start in a thousand never gets that far, and the window would stay
  // empty for good. Nothing but loading the page once more helps then.
  window.webContents.once("did-finish-load", () => setTimeout(() => show() && window.webContents.reload(), 3000));
  const id = window.webContents.id;
  const fit = () => {
    // On a Mac, the page can still get ready after its window is gone.
    if (window.isDestroyed()) return;
    const [width, height] = window.getContentSize();
    const automatic = Math.max(1, Math.min(roomy.most, width! / roomy.width, height! / roomy.height));
    const size = Math.round(Math.min(settings.size || automatic, width! / enough.width, height! / enough.height) * 100) / 100;
    window.webContents.setZoomFactor(size);
    // The system's own buttons are as high as the hood.
    if (process.platform === "darwin") window.setWindowButtonPosition({ x: 18, y: Math.round(31 * size) - 7 });
    else window.setTitleBarOverlay({ height: Math.round(62 * size) });
  };
  // The page shows how big it is.
  window.on("resize", () => {
    const before = window.webContents.getZoomFactor();
    fit();
    if (!window.isDestroyed() && window.webContents.getZoomFactor() !== before) open.send();
  });
  window.webContents.on("dom-ready", fit);
  let fresh: Entry[] = [];
  let [isSending, isNewTrail, isLeaving] = [false, false, false];

  /** Sends what is new, together with anything else that happens in the same moment. */
  const send = () => {
    if (isSending) return;
    isSending = true;
    setImmediate(() => {
      isSending = false;
      if (window.isDestroyed()) return;
      const news: News = {
        view: { ...toolbox.view(), desk: open.desk?.view(), opening: open.opening, recent: settings.recent, speaks: settings.speaks, look: { ...settings.layout, zoom: window.webContents.getZoomFactor(), isAutomatic: !settings.size }, speech: speech.view(), isNew: newParts.filter(({ id }) => !settings.seen.includes(id)) },
        entries: isNewTrail ? open.desk?.trail ?? [] : fresh,
        isAll: isNewTrail,
      };
      window.webContents.send("news", news);
      fresh = [];
      isNewTrail = false;
      onWork();
    });
  };

  const useProject = async (path: string): Promise<string> => {
    await settled;
    // The person can have started or stopped using Git there since the last look.
    const project = await projectAt(path, true);
    const { top, store } = project;
    remember(top);
    const already = withProject(top);
    if (already) {
      bringUp(already);
      const { project, agents } = already.desk!.view();
      if (project.isPlain === (store !== undefined) || agents.length > 0) return "";
      if (already !== open) return already.calls.openProject(top);
    }
    // Agents in this window stay with their own project.
    if (open.desk && open.desk.view().agents.length > 0) {
      openWindow(top);
      return "";
    }
    await open.desk?.close();
    const isStaying = () => !isLeaving && !isEnding;
    const mended = await mendFolder(top, isStaying).catch(({ message }: Error) => message);
    // Nobody would close what opens in a window that is about to go.
    if (!isStaying()) return "";
    if (mended) void dialog.showMessageBox(window, { type: "info", message: mended });
    window.setTitle(`${nameOf(top)} - Teletraan I`);
    const tools = () => toolbox.view().tools.flatMap(({ id, name, state, helperOnly, setUp, installLine }) => (state === "looking" ? [] : { id, name, state, helperOnly, setUp, canInstall: installLine !== undefined }));
    open.desk = openDesk(project, tools, {
      onEntry(entry) {
        fresh.push(entry);
        send();
        if (entry.type === "finished") void toolbox.measure();
      },
      onCall(title, text) {
        if (window.isFocused()) return;
        const call = new Notification({ title, body: text.slice(0, 200) });
        call.on("click", () => bringUp(open));
        call.show();
        window.flashFrame(true);
      },
      onChange(isNew = false) {
        isNewTrail ||= isNew;
        send();
      },
    }, camera);
    isNewTrail = true;
    send();
    return "";
  };

  const open: Open = {
    window,
    fit,
    send,
    calls: {
      start() {
        isNewTrail = true;
        send();
      },
      async openProject(path) {
        // The page can only name a project that the person opened before.
        if (path !== undefined) return settings.recent.includes(path) ? useProject(path) : "";
        const { filePaths } = await dialog.showOpenDialog(window, { title: "Choose any folder", buttonLabel: "Open", properties: ["openDirectory", "createDirectory", "promptToCreate"] });
        return filePaths[0] ? useProject(filePaths[0]) : "";
      },
      phone: (what) => phone(what),
      setVoice(speaks) {
        keep({ speaks: speaks === true });
        sendAll();
      },
      setLayout(layout) {
        keep({ layout: cleanLayout({ ...settings.layout, ...layout }) });
        sendAll();
      },
      setSize(step) {
        if (step === "automatic") setSize(0);
        else if (step === "bigger" || step === "smaller") changeSize(step, window);
      },
      sawNew() {
        keep({ seen: newParts.map(({ id }) => id) });
        sendAll();
      },
      openPage(about, tool) {
        const page = { get: [...providers, github].find(({ id }) => id === tool)?.website, "sign in": toolbox.signInPage(tool ?? ""), builds: open.desk?.buildsPage(), wsl: "https://learn.microsoft.com/windows/wsl/install", key: toolbox.poolPage("key", tool ?? ""), terms: toolbox.poolPage("terms", tool ?? "") }[about];
        if (page?.startsWith("https://")) void shell.openExternal(page);
      },
      openMicrophoneSettings() {
        const page = { win32: "ms-settings:privacy-microphone", darwin: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone" }[process.platform as string];
        if (page) void shell.openExternal(page);
      },
    },
  };
  windows.set(id, open);

  async function leave(): Promise<void> {
    const busy = open.desk?.busy() ?? 0;
    if (busy > 0) {
      const { response } = await dialog.showMessageBox(window, {
        type: "question",
        message: busy === 1 ? "An agent is still busy." : `${busy} agents are still busy.`,
        detail: "If you close this window, they stop. Their files stay as they are, and you can carry on next time.",
        buttons: ["Stop and close", "Keep working"],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) return void (isQuitting = false);
    }
    isLeaving = true;
    keep({ place: { ...window.getNormalBounds(), isMaximized: window.isMaximized() } });
    window.hide();
    // On Linux, the app would stay in memory for good if a program of ours still runs when its last window goes.
    const isLast = windows.size === 1 && process.platform !== "darwin";
    await Promise.all([closed(open), ...(isLast ? [speech.close(), camera.close()] : [])]);
    window.destroy();
  }

  window.on("close", (event) => {
    if (isLeaving) return;
    event.preventDefault();
    void leave();
  });
  window.on("closed", () => {
    windows.delete(id);
    onWork();
    if (windows.size === 0 && (isQuitting || process.platform !== "darwin")) app.quit();
  });
  window.on("focus", () => {
    window.flashFrame(false);
    if (toolbox.view().tools.some(({ state }) => state !== "ready")) void toolbox.look();
    open.desk?.lookAgain();
  });
  // The title is the project, and not what the page calls itself.
  window.on("page-title-updated", (event) => event.preventDefault());
  // Nothing that an agent wrote can lead this window somewhere else.
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("render-process-gone", () => isLeaving || isEnding || window.webContents.reload());

  open.opening = repo;
  void window.loadURL(addressOf(id));
  if (repo) void useProject(repo).catch(({ message }: Error) => message).then((problem) => {
    open.opening = undefined;
    send();
    if (problem) void dialog.showMessageBox(window, { type: "info", message: problem, detail: repo });
  });
}

const types: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".ts": "text/javascript", ".woff2": "font/woff2", ".webp": "image/webp" };
// The page can load its own files and nothing else, and can't turn text into markup or code.
const rules = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src 'self' data:",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", "require-trusted-types-for 'script'", "trusted-types 'none'",
].join("; ");

/** The browser can't read TypeScript, so the page gets its code without the types. Node calls this an experiment, which nobody needs to read. */
function withoutTypes(code: string): string {
  const { emitWarning } = process;
  process.emitWarning = () => {};
  try {
    return stripTypeScriptTypes(code);
  } finally {
    process.emitWarning = emitWarning;
  }
}

/** Finds what a window may have: the page's own files, and the pictures that its agents took for the person. */
function fileFor(url: string): string | undefined {
  const { host, pathname } = new URL(url);
  const name = pathname.slice(1) || "index.html";
  const [, agent, picture] = /^pictures\/([\w-]+)\/(\d+\.webp)$/.exec(name) ?? [];
  if (agent) return windows.get(Number(host.replace("window-", "")))?.desk?.pictureFile(agent, picture!);
  if (name === "preact.mjs") return fileURLToPath(import.meta.resolve("preact"));
  return /^(fonts\/)?[\w-]+\.(html|css|ts|woff2)$/.test(name) ? inPage(name) : undefined;
}

/** Hands the page those files, and nothing else. */
async function serve({ url }: Request): Promise<Response> {
  const file = fileFor(url);
  const content = file && (await readFile(file).catch(() => undefined));
  if (!content) return new Response(null, { status: 404 });
  const body = file.endsWith(".ts") ? withoutTypes(String(content)).replaceAll('from "preact"', 'from "/preact.mjs"') : new Uint8Array(content);
  return new Response(body, { headers: { "content-type": types[extname(file)] ?? "text/javascript", "content-security-policy": rules } });
}

/** Does what the page asks for. An error comes back as text for the person. */
async function onCall(event: IpcMainInvokeEvent, name: string, args: unknown[]): Promise<{ value?: unknown; problem?: string }> {
  const open = windows.get(event.sender.id);
  if (!open || event.senderFrame?.parent !== null || !event.senderFrame.url.startsWith(addressOf(event.sender.id))) throw new Error("Only the app's own page can ask for something");
  const calls: Record<string, (...args: any[]) => unknown> = { ...open.calls, ...toolbox.calls, ...speech.calls, ...open.desk?.calls };
  if (!Object.hasOwn(calls, name)) throw new Error(`There is no call ${name}`);
  try {
    return { value: await calls[name]!(...args) };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}

/** Chromium asks us before a page gets at something of the computer. Ours can use the microphone and copy a text, and that is all. */
function limitPages(): void {
  const isOurs = (page: number | undefined, url: string | undefined) => page !== undefined && windows.has(page) && url?.startsWith(addressOf(page)) === true;
  session.defaultSession.setPermissionCheckHandler((page, permission, _origin, { requestingUrl, mediaType }) =>
    isOurs(page?.id, requestingUrl) && (permission === "clipboard-sanitized-write" || (permission === "media" && mediaType === "audio")));
  session.defaultSession.setPermissionRequestHandler(async (page, permission, answer, details) => {
    const kinds = "mediaTypes" in details ? details.mediaTypes ?? [] : [];
    const isMicrophone = permission === "media" && kinds.length > 0 && kinds.every((kind) => kind === "audio");
    if (!isOurs(page.id, details.requestingUrl) || !(isMicrophone || permission === "clipboard-sanitized-write")) return answer(false);
    // A Mac asks the person itself, the first time.
    answer(process.platform !== "darwin" || !isMicrophone || (await systemPreferences.askForMediaAccess("microphone")));
  });
}

/** The folder that the person named when they started the app, if any. */
function givenFolder(): string | undefined {
  const [first, second] = process.argv.slice(1).filter((word) => !word.startsWith("-")).map((word) => resolve(word));
  // Electron itself is told first where the app is. The installed app on a Mac knows that.
  return first === app.getAppPath() ? second : first;
}

/** Gets what the app needs to find the person's programs. */
async function settle(): Promise<void> {
  if (!process.env[terminalMark]) Object.assign(process.env, await terminalSettings());
  delete process.env[terminalMark];
  lookInNewPlaces();
  forgetNewerPowerShell();
}

// Chromium would fetch updates and word lists from Google, and this app talks to nobody by itself.
for (const service of ["disable-background-networking", "disable-component-update"]) app.commandLine.appendSwitch(service);
// Without this, it doesn't look for voices on Linux.
if (process.platform === "linux") app.commandLine.appendSwitch("enable-speech-dispatcher");

let isQuitting = false;
app.on("before-quit", () => (isQuitting = true));
// Handled where each window closes, because a window first stops its agents.
app.on("window-all-closed", () => {});
app.on("activate", () => windows.size === 0 && !isEnding && openWindow(settings.recent[0]));
app.on("second-instance", (_event, _argv, _folder, data) => void openAgain((data as { folder?: string }).folder));
/** A folder that the person dropped on the app's icon on a Mac, to start with it. */
let dropped: string | undefined;
app.on("open-file", (event, folder) => {
  event.preventDefault();
  if (app.isReady()) void openAgain(folder);
  else dropped = folder;
});

let isEnding = false;
/** For when the computer or a terminal ends the app. Then nobody is there to answer a question. */
async function leaveNow(): Promise<void> {
  if (isEnding) return;
  isEnding = true;
  // Electron shows an error in a box, and waits until somebody closes it.
  process.on("uncaughtException", (error) => console.error(error));
  toolbox.close();
  await Promise.all([speech.close(), camera.close(), ...[...windows.values()].map(closed)]);
  app.exit();
}

if (process.platform === "win32") {
  app.setAppUserModelId(appId);
  app.setToastActivatorCLSID(toastId);
}
protocol.registerSchemesAsPrivileged([{ scheme: "teletraan", privileges: { standard: true, secure: true } }]);

if (!app.requestSingleInstanceLock({ folder: givenFolder() })) app.exit();
else {
  // Not awaited: the app gets ready only after this file has run.
  void app.whenReady().then(async () => {
    // Not sooner, because Electron sets its own answer to these first, and that one asks the person.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void leaveNow());
    protocol.handle("teletraan", serve);
    session.defaultSession.setSpellCheckerEnabled(false);
    limitPages();
    ipcMain.handle("call", onCall);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
      { label: "File", submenu: [{ label: "New window", accelerator: "CmdOrCtrl+N", click: () => openWindow() }, { role: "close" }] },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { label: "Bigger", accelerator: "CmdOrCtrl+Plus", click: () => changeSize("bigger") },
          // The same key without Shift.
          { label: "Bigger", accelerator: "CmdOrCtrl+=", visible: false, click: () => changeSize("bigger") },
          { label: "Smaller", accelerator: "CmdOrCtrl+-", click: () => changeSize("smaller") },
          { label: "Size that fits the window", accelerator: "CmdOrCtrl+0", click: () => setSize(0) },
          { type: "separator" }, { role: "togglefullscreen" }, { role: "toggleDevTools" },
        ],
      },
      { role: "windowMenu" },
    ]));
    recall();
    toolbox = openToolbox(() => {
      sendAll();
      windows.forEach(({ desk }) => void desk?.refresh());
    });
    speech = openSpeech({ folder: ownFolder, get: (url, options) => net.fetch(url, options), onChange: sendAll });
    camera = openCamera(ownFolder, app.commandLine.hasSwitch("no-sandbox") ? ["--no-sandbox"] : []);
    phone = openPhoneLink({
      folder: ownFolder,
      desks: () => [...windows.values()].flatMap(({ desk }) => desk ?? []),
      wasOn: settings.phone,
      keep: (isOn) => keep({ phone: isOn }),
    });
    settled = settle();
    openWindow(givenFolder() ?? dropped ?? settings.recent[0]);
    offerRecent();
    await settled;
    await toolbox.look();
  });
  app.on("will-quit", () => [toolbox, speech, camera].forEach((part) => void part?.close()));
}
