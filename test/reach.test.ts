import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { symlinkSync } from "node:fs";
import { delimiter, join, relative } from "node:path";
import { test } from "node:test";
import { isElsewhere, programsAround, readInside, toolFolders } from "../src/reach.ts";
import { putFiles, setup, until } from "./setup.ts";

/** What is open in a home folder with these files. */
const openIn = (home: string, files: string[], onPath: string[]) => {
  putFiles(home, Object.fromEntries(files.map((file) => [file, ""])));
  const PATH = [...onPath.map((folder) => join(home, folder)), "relative"].join(delimiter);
  return toolFolders({ HOME: home, USERPROFILE: home, PATH }).map((path) => relative(home, path).replaceAll("\\", "/")).sort();
};

test("a program on the PATH opens what belongs to it, and not the person's folder around it", (t) => {
  const { home } = setup(t);
  const program = process.platform === "win32" ? "go.exe" : "go";
  const files = [`sdk/go/bin/${program}`, "sdk/go/src/runtime/a.go", "ruby/bin/ruby", "ruby/lib/set.rb", `Documents/bin/${program}`, "Documents/plan.txt", ".cargo/config.toml", ".cargo/credentials.toml"];
  assert.deepEqual(openIn(home, files, ["sdk/go/bin", "ruby/bin", "Documents/bin", "gone/bin", "."]),
    [".cargo/config.toml", "Documents/bin", "ruby/bin", "ruby/lib", "sdk/go", "sdk/go/bin"]);
});

test("sign-ins and other projects stay closed, also where a tool keeps them among its own files", (t) => {
  const { home } = setup(t);
  const files = [
    ".local/share/uv/credentials/credentials.toml", ".local/share/uv/python/3.14/python", ".deno/credentials.json", ".deno/bin/deno",
    "go/src/mine/main.go", "go/bin/tool", "go/pkg/mod/a.go", "AppData/Local/pnpm/config/auth.ini", "AppData/Local/pnpm/bin/tool",
  ];
  assert.deepEqual(openIn(home, files, ["AppData/Local/pnpm"]), [".deno/bin", ".local/share/uv/python", "AppData/Local/pnpm/bin", "go/bin", "go/pkg"]);
});

test("what is the person's own project, or was told to be closed, stays closed among programs", (t) => {
  const { home } = setup(t);
  putFiles(home, { "tools/node/node": "", "tools/shop/a.txt": "", "scripts/run": "", "scripts/.env": "", "scripts/keys/a": "" });
  const env = { HOME: home, USERPROFILE: home, PATH: ["tools", "scripts"].map((name) => join(home, name)).join(delimiter) };
  const open = (project: string, kept: string[] = []) => programsAround(env, { origin: join(home, project), kept: kept.map((name) => join(home, name)) }).tools.map((path) => relative(home, path).replaceAll("\\", "/")).sort();
  assert.deepEqual(open("tools/shop"), ["scripts", "tools/node"]);
  // Programs are in the project itself, so only what the person was told about is closed there.
  assert.deepEqual(open("scripts", ["scripts/.env", "scripts/keys/"]), ["scripts/run", "tools"]);
});

test("a link on the PATH also opens the place that it leads to, but never the home folder", (t) => {
  const { home } = setup(t);
  putFiles(home, { "versions/22/bin/node": "" });
  symlinkSync(join(home, "versions/22/bin"), join(home, "node"), "junction");
  symlinkSync(home, join(home, "me"), "junction");
  assert.deepEqual(openIn(home, [], ["node"]), ["node", "versions/22/bin"]);
  assert.deepEqual(openIn(home, [], ["me"]), ["me"]);
});

test("only plain files inside a folder are read for an AI", (t) => {
  const { home } = setup(t);
  putFiles(home, { "copy/a.txt": "inside", "copy/big.txt": "x".repeat(6_000_000), "outside/b.txt": "SECRET" });
  const copy = join(home, "copy");
  symlinkSync(join(home, "outside"), join(copy, "door"), "junction");
  assert.equal(readInside(copy, "a.txt"), "inside");
  assert.equal(readInside(copy, join(copy, "a.txt")), "inside");
  for (const path of ["../outside/b.txt", join(home, "outside", "b.txt"), "door/b.txt", "big.txt", "door", ".", "gone.txt", "a\0.txt"]) assert.equal(readInside(copy, path), undefined, path);
  if (process.platform === "win32") return;
  // A pipe would keep all of Teletraan waiting for somebody who writes into it.
  execFileSync("mkfifo", [join(copy, "pipe")]);
  assert.equal(readInside(copy, "pipe"), undefined);
});

test("a folder that turns into a link while a file is read opens nothing outside", { skip: process.platform === "win32" && "Windows doesn't let a folder that is in use be renamed" }, async (t) => {
  const { home } = setup(t);
  putFiles(home, { "copy/real/a.txt": "inside", "outside/a.txt": "SECRET" });
  const copy = join(home, "copy");
  symlinkSync(join(home, "outside"), join(copy, "link"));
  // A program of an agent that changes them as fast as it can.
  const swap = `const { renameSync: go } = require("fs"); console.log("on"); for (;;) { go("real", "other"); go("link", "real"); go("real", "link"); go("other", "real"); }`;
  const attacker = spawn(process.execPath, ["-e", swap], { cwd: copy, stdio: ["ignore", "pipe", "ignore"] });
  const isOver = new Promise((done) => attacker.on("exit", done));
  let isOn = false;
  attacker.stdout.once("data", () => (isOn = true));
  await until(() => isOn, "the attacker");
  const end = Date.now() + 1500;
  while (Date.now() < end) assert.notEqual(readInside(copy, "real/a.txt"), "SECRET");
  attacker.kill("SIGKILL");
  await isOver;
});

test("a path to another computer is told from one on this computer", () => {
  const there = [String.raw`\\server\share\a.txt`, "//server/share/a.txt", String.raw`\\?\C:\a.txt`];
  assert.deepEqual([...there, "C:\\code\\a.txt", "src/a.txt", "/home/me/a.txt"].map((path) => isElsewhere(path)), [...there.map(() => process.platform === "win32"), false, false, false]);
});
