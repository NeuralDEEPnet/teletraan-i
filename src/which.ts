import { accessSync, constants, readFileSync, statSync } from "node:fs";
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

/** The program and first arguments that start an installed tool. */
export function commandFor(name: string, path?: string): [program: string, ...args: string[]] {
  const file = isAbsolute(name) ? name : findExecutable(name, path);
  if (!file.endsWith(".js")) return [file];
  // In the desktop app, this program is the app and not Node.
  return [process.versions.electron ? findExecutable("node", path) : process.execPath, file];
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
