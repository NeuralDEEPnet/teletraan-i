import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { openKeys } from "../src/pool/keys.ts";
import { realKeychain } from "./keychain.ts";

const real = await realKeychain();
const name = `test-${process.pid}`;
const key = "sk-or-v1_A.b~c+d/e=f:g-0123456789";

test("a key goes into this system's own keychain, and out of it again", { skip: !real && "this computer has no keychain for a test", timeout: 60_000 }, async (t) => {
  const { keys, hide } = real!;
  t.after(() => keys.remove(name));
  assert.equal(await keys.get(name), undefined);
  await keys.set(name, key);
  // Another window has not read it yet.
  assert.equal(await keys.get(name, true), key);
  await keys.set(name, `${key}2`);
  assert.equal(await keys.get(name, true), `${key}2`, "a new one takes its place");
  await keys.remove(name);
  assert.equal(await keys.get(name, true), undefined);
  // Shows that the checks of the sandbox try something that would work outside of it.
  const home = mkdtempSync(join(tmpdir(), "keys-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const steal = await hide(home, name, key);
  const [program, args] = process.platform === "win32" ? ["powershell.exe", ["-NoProfile", "-Command", steal]] as const : ["/bin/sh", ["-c", steal]] as const;
  const { PSModulePath, ...env } = process.env;
  assert.equal((await promisify(execFile)(program, args, { env })).stdout.trim(), key);
});

test("nothing but a key and a name gets to the programs that keep them", async () => {
  const keys = openKeys(tmpdir());
  for (const wrong of ["short", 'a"key$(rm -rf)', "a key with spaces", "two\nlines-of-it"]) await assert.rejects(keys.set("groq", wrong), /doesn't look like a key/);
  for (const wrong of ["../groq", "-w", "Groq", ""]) assert.throws(() => keys.get(wrong), /no service/);
});

test("without a keychain, it says what to install, and there is just no key", { skip: process.platform !== "linux" }, async (t) => {
  const { PATH } = process.env;
  const empty = mkdtempSync(join(tmpdir(), "keys-"));
  process.env.PATH = empty;
  t.after(() => (process.env.PATH = PATH, rmSync(empty, { recursive: true })));
  const keys = openKeys(empty);
  assert.equal(await keys.get("groq"), undefined);
  await assert.rejects(keys.set("groq", key), /sudo apt install libsecret-tools/);
});
