import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";

/**
 * Finds an installed tool on PATH. On Windows, npm installs a .cmd wrapper that can only be started
 * through a shell, so this returns the program behind it instead.
 */
export function findExecutable(name: string, path = process.env.PATH ?? ""): string {
  // A relative entry would let the folder we happen to be in supply the program.
  for (const dir of path.split(delimiter).filter((entry) => isAbsolute(entry))) {
    const candidates =
      process.platform === "win32" ? [join(dir, `${name}.exe`), npmTarget(join(dir, `${name}.cmd`))] : [join(dir, name)];
    const found = candidates.find((file) => file !== undefined && isProgram(file));
    if (found) return found;
  }
  throw new Error(`${name} is not installed or not on PATH`);
}

/** Git, as a program to start. Windows would look for it in the folder that we are in first, and a project can hold a program of that name. */
export const gitProgram = (): string => (process.platform === "win32" ? findExecutable("git") : "git");

/** Node, for small programs of our own. In the desktop app, this program is the app and not Node. */
export const nodeProgram = (path?: string): string => (process.versions.electron ? findExecutable("node", path) : process.execPath);

/** The program and first arguments that start an installed tool. */
export function commandFor(name: string, path?: string): [program: string, ...args: string[]] {
  const file = isAbsolute(name) ? name : findExecutable(name, path);
  return file.endsWith(".js") ? [nodeProgram(path), file] : [file];
}

/** How to run an installer that is one line for the shell of each system. */
export function installWith({ posix, windows }: { posix: string; windows: string }): { line: string; command: [program: string, ...args: string[]] } {
  if (process.platform !== "win32") return { line: posix, command: ["sh", "-c", posix] };
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // By itself, PowerShell would say in six lines what went wrong, with the reason somewhere in the middle.
  return { line: windows, command: [powershell, "-NoProfile", "-ExecutionPolicy", "ByPass", "-Command", `try { ${windows} } catch { $_.Exception.Message; exit 1 }`] };
}

/**
 * In a terminal with a newer PowerShell, every program hears where that one keeps its parts. The PowerShell that comes
 * with Windows then takes those for its own, can't load them, and installers stop. Each one finds its own when nothing is said.
 */
export function forgetNewerPowerShell(): void {
  delete process.env.PSModulePath;
}

/** Also looks where the makers' own installers put their tools. What was open before such an installer ran doesn't know these places. */
export function lookInNewPlaces(): void {
  const { PATH = "", LOCALAPPDATA } = process.env;
  const onWindows = [["Programs", "OpenAI", "Codex", "bin"], ["agy", "bin"], ["perplexity", "cli", "current"]];
  const places = [join(homedir(), ".local", "bin"), ...(LOCALAPPDATA ? onWindows.map((steps) => join(LOCALAPPDATA, ...steps)) : [])];
  process.env.PATH = [...new Set([...PATH.split(delimiter), ...places])].join(delimiter);
}

function isProgram(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function npmTarget(wrapper: string): string | undefined {
  if (!isProgram(wrapper)) return undefined;
  const target = readFileSync(wrapper, "utf8").match(/"%dp0%\\([^"]+)"\s+%\*/)?.[1];
  return target && join(dirname(wrapper), target);
}
