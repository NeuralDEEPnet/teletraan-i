// How long the first copy of 4,000 files takes, with other settings of Git.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { projectAt } from "../src/folder.ts";
import { git } from "../src/git.ts";
import { createWorkspace } from "../src/workspace.ts";
const place = join(homedir(), "speed");
const variants: Record<string, Record<string, string>> = {
  asItIs: {}, one: { "checkout.workers": "1" }, noLoose: { "core.fsync": "committed,-loose-object" }, none: { "core.fsync": "none" }, batch: { "core.fsyncMethod": "batch" },
  pack: { "core.bigFileThreshold": "1" }, packNone: { "core.bigFileThreshold": "1", "core.fsync": "none" }, again: {},
};
console.log(await git(["--version"]), process.platform, process.arch);
for (const [name, settings] of Object.entries(variants)) {
  const folder = join(place, name);
  for (let group = 0; group < 80; group++) {
    mkdirSync(join(folder, `g${group}`), { recursive: true });
    for (let index = 0; index < 50; index++) writeFileSync(join(folder, `g${group}`, `${index}.txt`), `${name} ${group} ${index}\n`.repeat(20 + index));
  }
  const pairs = Object.entries(settings);
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([key, value], index) => Object.assign(env, { [`GIT_CONFIG_KEY_${index}`]: key, [`GIT_CONFIG_VALUE_${index}`]: value }));
  Object.assign(process.env, env, { GIT_TRACE2_EVENT: "", TELETRAAN_TIMES: "yes" });
  await projectAt(folder);
  const steps: string[] = [];
  (globalThis as any).onGit = (args: string[], took: number) => took > 300 && steps.push(`${args.find((arg) => /^[a-z]+(-[a-z]+)?$/.test(arg) && !/^(core|safe)/.test(arg))} ${took}`);
  const began = Date.now();
  await createWorkspace(folder, "one-1", join(place, "copies"));
  const first = Date.now() - began;
  await createWorkspace(folder, "two-1", join(place, "copies"));
  console.log(name.padEnd(10), "first", first, "second", Date.now() - began - first, "|", steps.join(", "));
}
