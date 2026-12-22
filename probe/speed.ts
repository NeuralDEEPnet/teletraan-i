// How long each step takes with a folder of 4,000 files.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { projectAt } from "../src/folder.ts";
import { git } from "../src/git.ts";
import { catchUp, createWorkspace, keepChanges, mergeBranch, undoMerge } from "../src/workspace.ts";
const place = join(homedir(), "speed");
console.log((await git(["--version"])).trim(), process.platform, process.arch);
const folder = join(place, "things");
for (let group = 0; group < 80; group++) {
  mkdirSync(join(folder, `g${group}`), { recursive: true });
  for (let index = 0; index < 50; index++) writeFileSync(join(folder, `g${group}`, `${index}.txt`), `${group} ${index}\n`.repeat(20 + index));
}
let [calls, steps]: [number, string[]] = [0, []];
(globalThis as any).onGit = (args: string[], took: number) => (calls++, took > 300 && steps.push(`${args.find((arg) => /^[a-z]+(-[a-z]+)?$/.test(arg) && !/^(core|safe)/.test(arg))} ${took}`));
async function time<T>(name: string, act: () => Promise<T>): Promise<T> {
  [calls, steps] = [0, []];
  const began = Date.now();
  const result = await act();
  console.log("TIME", name.padEnd(12), Date.now() - began, "ms", calls, "calls |", steps.join(", "));
  return result;
}
await time("look", () => projectAt(folder));
const copy = await time("first copy", () => createWorkspace(folder, "one-1", join(place, "copies")));
await time("second copy", () => createWorkspace(folder, "two-1", join(place, "copies")));
for (const name of ["1.txt", "2.txt", "new.txt"]) writeFileSync(join(copy.path, "g1", name), "new\n");
await time("keep", () => keepChanges(copy, "Work"));
await time("merge", () => mergeBranch(folder, copy, "Work"));
await time("undo", () => undoMerge(folder));
await time("catch up", () => catchUp(copy, folder));
