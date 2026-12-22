import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, powerSaveBlocker, protocol, session, shell, type IpcMainInvokeEvent } from "electron";
import { github } from "../builds.ts";
import type { Entry } from "../core.ts";
import { outputOf } from "../process.ts";
import { providers } from "../room.ts";
import { lookInNewPlaces } from "../which.ts";
import { beginProject, problemWith, topOf } from "../workspace.ts";
import { openDesk, type Desk } from "./desk.ts";
import { openToolbox, type Toolbox } from "./toolbox.ts";
import type { News, WindowCalls } from "./view.ts";

const address = "teletraan://app/";
const inPage = (name: string) => fileURLToPath(new URL(`page/${name}`, import.meta.url));

interface Open {
  window: BrowserWindow;
  desk?: Desk;
  calls: WindowCalls;
  /** Tells the page what is different. */
  send(): void;
}
const windows = new Map<number, Open>();
let toolbox: Toolbox;

/** All that the app itself keeps. Everything about the work is in the core's own files. */
const settings = {
  /** The projects that the person opened, newest first. */
  recent: [] as string[],
  /** Whether it says out loud when an agent needs the person. */
  speaks: false,
};
const settingsFile = () => join(app.getPath("userData"), "settings.json");
function recall(): void {
  try {
    const { recent, speaks } = JSON.parse(readFileSync(settingsFile(), "utf8"));
    Object.assign(settings, { recent: recent.filter(existsSync), speaks: speaks === true });
  } catch {
    // This is the first start.
  }
}
function keep(change: Partial<typeof settings>): void {
  Object.assign(settings, change);
  writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}
const remember = (project: string) => keep({ recent: [...new Set([project, ...settings.recent])].slice(0, 8) });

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

const withProject = (project: string) => [...windows.values()].find(({ desk }) => desk?.view().project.path === project);

function bringUp({ window }: Open): void {
  if (window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** For when the app is started once more. */
async function openAgain(folder: string | undefined): Promise<void> {
  const project = folder && (await topOf(folder).catch(() => folder));
  const open = project ? withProject(project) : windows.values().next().value;
  if (open) bringUp(open);
  else openWindow(project);
}

function openWindow(repo?: string): void {
  const window = new BrowserWindow({
    width: 1480, height: 920, minWidth: 1120, minHeight: 700, title: "Teletraan I", backgroundColor: "#cc6c1c", autoHideMenuBar: true,
    titleBarStyle: "hidden", titleBarOverlay: { color: "#00000000", symbolColor: "#2b1003", height: 62 }, trafficLightPosition: { x: 18, y: 24 },
    webPreferences: { preload: inPage("../preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  const id = window.webContents.id;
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
        view: { ...toolbox.view(), desk: open.desk?.view(), ...settings },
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
    const problem = await problemWith(path);
    if (problem) {
      const { response } = await dialog.showMessageBox(window, {
        type: "question",
        message: "Get this folder ready for agents?",
        detail: `${problem}\n\nTeletraan I can have Git keep it, with everything in it as the first version. All of that stays on this computer.`,
        buttons: ["Get it ready", "Cancel"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response !== 0) return "";
      await beginProject(path);
    }
    const top = await topOf(path);
    remember(top);
    const already = withProject(top);
    if (already) {
      bringUp(already);
      return "";
    }
    // Agents in this window stay with their own project.
    if (open.desk && open.desk.view().agents.length > 0) {
      openWindow(top);
      return "";
    }
    await open.desk?.close();
    window.setTitle(`${top.split(/[\\/]/).at(-1)} - Teletraan I`);
    const tools = () => toolbox.view().tools.flatMap(({ id, name, state, helperOnly, installLine }) => (state === "looking" ? [] : { id, name, state, helperOnly, canInstall: installLine !== undefined }));
    open.desk = openDesk(top, tools, {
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
    });
    isNewTrail = true;
    send();
    return "";
  };

  const open: Open = {
    window,
    send,
    calls: {
      start() {
        isNewTrail = true;
        send();
      },
      async openProject(path) {
        // The page can only name a project that the person opened before.
        if (path !== undefined) return settings.recent.includes(path) ? useProject(path) : "";
        const { filePaths } = await dialog.showOpenDialog(window, { title: "Open a project", buttonLabel: "Open", properties: ["openDirectory", "createDirectory", "promptToCreate"] });
        return filePaths[0] ? useProject(filePaths[0]) : "";
      },
      setVoice(speaks) {
        keep({ speaks: speaks === true });
        sendAll();
      },
      openPage(about, tool) {
        const page = { get: [...providers, github].find(({ id }) => id === tool)?.website, "sign in": toolbox.signInPage(tool ?? ""), builds: open.desk?.buildsPage() }[about];
        if (page?.startsWith("https://")) void shell.openExternal(page);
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
    window.hide();
    await open.desk?.close();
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
  window.webContents.on("render-process-gone", () => isLeaving || window.webContents.reload());

  void window.loadURL(address);
  if (repo) void useProject(repo).catch(({ message }: Error) => message).then((problem) => void (problem && dialog.showMessageBox(window, { type: "info", message: problem, detail: repo })));
}

const types: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".ts": "text/javascript", ".woff2": "font/woff2" };
// The page can load its own files and nothing else, and can't turn text into markup or code.
const rules = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src data:",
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

/** Hands the page its own files, and nothing else. */
async function serve({ url }: Request): Promise<Response> {
  const name = new URL(url).pathname.slice(1) || "index.html";
  if (name !== "preact.mjs" && !/^(fonts\/)?[\w-]+\.(html|css|ts|woff2)$/.test(name)) return new Response(null, { status: 404 });
  const file = name === "preact.mjs" ? fileURLToPath(import.meta.resolve("preact")) : inPage(name);
  const content = await readFile(file).catch(() => undefined);
  if (!content) return new Response(null, { status: 404 });
  const body = name.endsWith(".ts") ? withoutTypes(String(content)).replaceAll('from "preact"', 'from "/preact.mjs"') : new Uint8Array(content);
  return new Response(body, { headers: { "content-type": types[extname(name)] ?? "text/javascript", "content-security-policy": rules } });
}

/** Does what the page asks for. An error comes back as text for the person. */
async function onCall(event: IpcMainInvokeEvent, name: string, args: unknown[]): Promise<{ value?: unknown; problem?: string }> {
  const open = windows.get(event.sender.id);
  if (!open || event.senderFrame?.parent !== null || !event.senderFrame.url.startsWith(address)) throw new Error("Only the app's own page can ask for something");
  const calls: Record<string, (...args: any[]) => unknown> = { ...open.calls, ...toolbox.calls, ...open.desk?.calls };
  if (!Object.hasOwn(calls, name)) throw new Error(`There is no call ${name}`);
  try {
    return { value: await calls[name]!(...args) };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}

/** The folder that the person named when they started the app, if any. */
function givenFolder(): string | undefined {
  // When run from source, the first word is the app's own folder.
  const [given] = process.argv.slice(1).filter((word) => !word.startsWith("-")).slice(app.isPackaged ? 0 : 1);
  return given && resolve(given);
}

/** An app that was started from the desktop doesn't know where the person's shell finds its programs. */
async function useShellPath(): Promise<void> {
  if (!app.isPackaged || process.platform === "win32" || !process.env.SHELL) return;
  const mark = "teletraan-path";
  const { text } = await outputOf([process.env.SHELL, "-ilc", `printf %s "${mark}$PATH${mark}"`], process.env);
  process.env.PATH = text.split(mark)[1] || process.env.PATH;
}

// Chromium would fetch updates and word lists from Google, and this app talks to nobody by itself.
for (const service of ["disable-background-networking", "disable-component-update"]) app.commandLine.appendSwitch(service);
// Without this, it doesn't look for voices on Linux.
if (process.platform === "linux") app.commandLine.appendSwitch("enable-speech-dispatcher");

let isQuitting = false;
app.on("before-quit", () => (isQuitting = true));
// Handled where each window closes, because a window first stops its agents.
app.on("window-all-closed", () => {});
app.on("activate", () => windows.size === 0 && openWindow(settings.recent[0]));
app.on("second-instance", (_event, _argv, _folder, data) => void openAgain((data as { folder?: string }).folder));

/** For when the computer or a terminal ends the app. Then nobody is there to answer a question. */
async function leaveNow(): Promise<void> {
  toolbox.close();
  await Promise.all([...windows.values()].map(({ desk }) => desk?.close()));
  app.exit();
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
    ipcMain.handle("call", onCall);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
      { label: "File", submenu: [{ label: "New window", accelerator: "CmdOrCtrl+N", click: () => openWindow() }, { role: "close" }] },
      { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    ]));
    recall();
    toolbox = openToolbox(() => {
      sendAll();
      windows.forEach(({ desk }) => void desk?.refresh());
    });
    openWindow(givenFolder() ?? settings.recent[0]);
    await useShellPath();
    lookInNewPlaces();
    await toolbox.look();
  });
  app.on("will-quit", () => toolbox?.close());
}
