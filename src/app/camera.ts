import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Camera, Seen } from "../pictures.ts";
import { endTree } from "../process.ts";
import { commandEnv } from "../reach.ts";

/** Electron as it came, and not the copy with our name that a Mac has, because that one only ever opens the app. */
function electronFile(): string {
  const folder = dirname(createRequire(import.meta.url).resolve("electron/package.json"));
  return join(folder, "dist", readFileSync(join(folder, "path.txt"), "utf8"));
}

/** Whether it can work here. Its program comes with the app, so a computer without a screen may not have it, and it doesn't run as root. */
export function hasCamera(): boolean {
  try {
    return process.getuid?.() !== 0 && existsSync(electronFile());
  } catch {
    return false;
  }
}

interface Viewer {
  child: ChildProcess;
  isReady: Promise<void>;
  waiting: Map<number, { resolve(seen: Seen): void; reject(error: Error): void }>;
  /** Ends it, whatever it does, and tells all that wait for it. */
  end(why: string): void;
}

/**
 * Takes pictures of pages in a program that has no way to the internet. It starts when it is needed, and ends after some quiet
 * minutes. `patience` is how long it may take until it can work, and for an answer. A page that takes too long is over sooner
 * than that, so after that time, the program itself is stuck.
 */
export function openCamera(folder: string, flags: string[] = [], patience = { start: 40_000, answer: 55_000 }): Camera & { close(): Promise<void> } {
  let viewer: Viewer | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let lastId = 0;

  function start(): Viewer {
    const { ELECTRON_RUN_AS_NODE: _, ...env } = commandEnv(process.env);
    // On Linux, it needs no screen at all.
    const without = process.platform === "linux" ? ["--ozone-platform=headless"] : [];
    const child = spawn(electronFile(), [...without, ...flags, `--user-data-dir=${join(folder, "camera")}`, fileURLToPath(new URL("viewer.ts", import.meta.url))], {
      env, stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true, detached: process.platform !== "win32",
    });
    const waiting: Viewer["waiting"] = new Map();
    let said = "";
    child.stderr!.setEncoding("utf8").on("data", (more: string) => (said = (said + more).slice(-2000)));
    const { promise: isReady, resolve, reject } = Promise.withResolvers<void>();
    const over = (why = said.trim().split("\n").at(-1) ?? "") => {
      clearTimeout(late);
      if (viewer === mine) viewer = undefined;
      const problem = new Error(`Pages can't be shown on this computer right now. ${why}`.trim());
      reject(problem);
      waiting.forEach((one) => one.reject(problem));
    };
    const end = (why: string) => {
      over(why);
      void endTree(child, 0);
    };
    const late = setTimeout(() => end("The program for that doesn't start."), patience.start);
    child.once("error", ({ message }) => over(message)).once("exit", () => over());
    child.on("message", ({ isReady, id, seen, problem }: any) => {
      if (isReady) {
        clearTimeout(late);
        return resolve();
      }
      const one = waiting.get(id);
      waiting.delete(id);
      // Node and Electron can only exchange text, because each brings its own version of the engine.
      if (seen) one?.resolve({ ...seen, small: Buffer.from(seen.small, "base64"), sharp: Buffer.from(seen.sharp, "base64") });
      else one?.reject(new Error(problem));
    });
    isReady.catch(() => {});
    const mine: Viewer = { child, isReady, waiting, end };
    return mine;
  }

  async function close(): Promise<void> {
    clearTimeout(idle);
    const mine = viewer;
    viewer = undefined;
    if (!mine) return;
    // It ends by itself once it can't hear us any more.
    if (mine.child.connected) mine.child.disconnect();
    await endTree(mine.child);
  }

  const open = async (): Promise<Viewer> => {
    const mine = (viewer ??= start());
    await mine.isReady;
    return mine;
  };

  return {
    async look(what) {
      clearTimeout(idle);
      // On a very busy computer, it can give up while it starts. A second try gets there.
      const { child, waiting, end } = await open().catch(open);
      const id = ++lastId;
      const late = setTimeout(() => end("The program for that got stuck."), patience.answer);
      try {
        return await new Promise<Seen>((resolve, reject) => {
          waiting.set(id, { resolve, reject });
          child.send({ id, what }, (error) => error && reject(error));
        });
      } finally {
        clearTimeout(late);
        if (viewer && waiting.size === 0) {
          idle = setTimeout(() => void close(), 5 * 60_000);
          idle.unref?.();
        }
      }
    },
    close,
  };
}
