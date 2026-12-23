import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { outputOf } from "../src/process.ts";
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

test("a program that Teletraan I only asks something ends with it too", { timeout: 30_000 }, async (t) => {
  const file = join(mkdtempSync(join(tmpdir(), "teletraan-")), "slow.txt");
  t.after(() => rmSync(dirname(file), { recursive: true, force: true }));
  const script = `
    import { outputOf } from ${JSON.stringify(pathToFileURL(resolve("src/process.ts")).href)};
    const ask = (code, ...more) => outputOf([process.execPath, "-e", code, ...more], process.env);
    void ask("require('fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)", ${JSON.stringify(file)});
    const answers = [await ask("console.log(' said '); process.exitCode = 3"), await ask("console.error('é')"), await outputOf(["no-such-program"], process.env)];
    console.log(JSON.stringify(answers));
    process.stdin.once("end", () => process.exit()).resume();
  `;
  const teletraan = spawn(process.execPath, ["--input-type=module-typescript", "-e", script], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => teletraan.kill("SIGKILL"));
  const [line] = await once(teletraan.stdout, "data");
  assert.deepEqual(JSON.parse(line), [{ ok: false, text: "said" }, { ok: true, text: "é" }, { ok: false, text: "" }]);
  await until(() => existsSync(file) && readFileSync(file, "utf8"), "the program to start");
  const slow = Number(readFileSync(file, "utf8"));
  assert.ok(isRunning(slow));
  teletraan.stdin.end();
  await until(() => !isRunning(slow), "it to end");
});

test("a program that leaves something behind with its output open doesn't keep Teletraan I waiting", { timeout: 30_000 }, async (t) => {
  const code = `
    const left = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 100000)"], { stdio: "inherit", detached: true });
    left.unref();
    console.log(left.pid);`;
  const { ok, text } = await outputOf([process.execPath, "-e", code], process.env, undefined, 10_000);
  // Without a number, this would end all that runs with this test.
  t.after(() => Number(text) > 0 && process.kill(Number(text), "SIGKILL"));
  assert.ok(ok && isRunning(Number(text)), text);
});
