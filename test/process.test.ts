import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { until } from "./setup.ts";

const isRunning = (id: number) => {
  try {
    return process.kill(id, 0);
  } catch {
    return false;
  }
};

for (const end of ["is killed", "exits"]) {
  test(`when Teletraan I ${end}, its agents end too`, { timeout: 30_000 }, async (t) => {
    const script = `
      import { launch } from ${JSON.stringify(pathToFileURL(resolve("src/process.ts")).href)};
      const agents = [1, 2].map(() => launch(process.execPath, ["-e", "setInterval(() => {}, 1000)"], process.cwd(), process.env));
      console.log(JSON.stringify(agents.map(({ pid }) => pid)));
      process.stdin.once("end", () => process.exit()).resume();
    `;
    const teletraan = spawn(process.execPath, ["--input-type=module-typescript", "-e", script], { stdio: ["pipe", "pipe", "inherit"] });
    t.after(() => teletraan.kill("SIGKILL"));
    const [line] = await once(teletraan.stdout, "data");
    const agents: number[] = JSON.parse(line);
    assert.ok(agents.every(isRunning));
    if (end === "exits") teletraan.stdin.end();
    else teletraan.kill("SIGKILL");
    await until(() => !agents.some(isRunning), "the agents to end");
  });
}
