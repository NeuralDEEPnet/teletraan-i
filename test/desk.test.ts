import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { projectAt } from "../src/folder.ts";
import type { Situation } from "../src/next.ts";
import { putFiles, setup, until } from "./setup.ts";

const noScripts = process.platform === "win32" && "Windows needs a real program in the place of Git";

test("a slow look at the project doesn't bring back old next steps", { timeout: 60_000, skip: noScripts }, async (t) => {
  const { home, repo } = setup(t);
  const realGit = execFileSync("which", ["git"]).toString().trim();
  // While there is a file "slow", each Git that starts waits for a file "go".
  putFiles(home, { "bin/git": `#!/bin/sh\ncd "${home}" && [ -e slow ] && touch waits && until [ -e go ]; do sleep 0.02; done\nexec "${realGit}" "$@"\n` });
  chmodSync(join(home, "bin", "git"), 0o755);
  Object.assign(process.env, { HOME: home, PATH: join(home, "bin") + delimiter + process.env["PATH"] });
  const { openDesk } = await import("../src/app/desk.ts");
  // A window knows this before it opens a project.
  const project = await projectAt(repo);
  putFiles(home, { slow: "" });

  let tools: Situation["tools"] = [];
  const desk = openDesk(project, () => tools, { onEntry() {}, onCall() {}, onChange() {} });
  t.after(() => desk.close());
  await until(() => existsSync(join(home, "waits")), "the first look");
  rmSync(join(home, "slow"));
  tools = [{ id: "first", name: "First", state: "ready" }];
  await desk.refresh();
  const steps = () => desk.view().next.map(({ title }) => title);
  assert.deepEqual(steps(), ["Look around, and suggest what to do"]);
  putFiles(home, { go: "" });
  for (let round = 0; round < 40; round++) {
    await sleep(25);
    assert.deepEqual(steps(), ["Look around, and suggest what to do"]);
  }
});
