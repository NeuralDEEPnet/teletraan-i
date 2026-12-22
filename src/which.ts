import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

export function findExecutable(name: string, path = process.env.PATH ?? ""): string {
  const suffixes = process.platform === "win32" ? [".exe", ".cmd"] : [""];
  for (const dir of path.split(delimiter).filter(Boolean)) {
    for (const suffix of suffixes) {
      const candidate = join(dir, name + suffix);
      try {
        accessSync(candidate, constants.X_OK);
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // Keep looking.
      }
    }
  }
  throw new Error(`${name} is not installed or not on PATH`);
}
