import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { openGate } from "../src/gate.ts";
import { fakeInternet } from "./internet.ts";
import { setup } from "./setup.ts";

const tunnel = resolve("src/tunnel.ts");

/** Runs a script at the inner end, and gives back what comes out at the outer one. */
async function run(t: TestContext, script: string) {
  const { home } = setup(t);
  const gate = await openGate(await fakeInternet(t, home));
  const [node, inside] = [process.execPath, [tunnel, "inside", process.execPath, "-e", script]];
  return new Promise<{ code: number; output: string; errors: string }>((done) => {
    const child = execFile(node, [tunnel, "outside", String(gate.port), node, ...inside], { maxBuffer: 2 ** 26 }, (_, output, errors) => done({ code: child.exitCode!, output, errors }));
  });
}

test("what a command prints and how it ends comes out of the tunnel", async (t) => {
  const { code, output, errors } = await run(t, "console.log('x'.repeat(5e6)); console.error('oops'); process.exitCode = 7");
  assert.deepEqual([code, output.length, errors], [7, 5e6 + 1, "oops\n"]);
});

test("every connection of a command leads to the gate", async (t) => {
  const { output } = await run(t, `const { hostname, port } = new URL(process.env.HTTPS_PROXY);
    const ask = (place) => new Promise((done) => {
      const socket = require("net").connect(port, hostname, () => socket.write("CONNECT " + place + " HTTP/1.1\\r\\n\\r\\n"));
      socket.once("data", (answer) => { console.log(place, String(answer).split(" ")[1]); socket.destroy(); done(); });
    });
    Promise.all(["registry.npmjs.org:443", "example.com:443", "127.0.0.1:443"].map(ask)).then(() => process.exit())`);
  assert.deepEqual(output.trim().split("\n").sort(), ["127.0.0.1:443 403", "example.com:443 403", "registry.npmjs.org:443 200"]);
});

test("a command is over when it ends, also if it leaves something running", async (t) => {
  const began = Date.now();
  const { code, output } = await run(t, "const child = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'inherit', detached: true }); child.unref(); console.log(child.pid)");
  t.after(() => process.kill(Number(output)));
  assert.equal(code, 0);
  assert.ok(Date.now() - began < 10_000);
});
