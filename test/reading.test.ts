import assert from "node:assert/strict";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { readingTools } from "../src/reading.ts";
import { git, putFiles, setup } from "./setup.ts";

/** A copy with these files, and what an agent sees when it uses a tool there. */
function open(t: TestContext, files: Record<string, string>) {
  const { home, repo: copy } = setup(t);
  putFiles(copy, files);
  putFiles(home, { "Documents/plan.txt": "a lantern" });
  const noted: string[] = [];
  const tools = readingTools(copy, (tool, detail) => noted.push(`${tool}: ${detail}`));
  const use = async (name: string, given: object = {}): Promise<string> => {
    const { input, run } = tools.find((tool) => tool.name === name)!;
    return (await run(z.object(input).parse(given))) as string;
  };
  return { home, copy, use, noted };
}
const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join("");

test("a file is shown as it is, and a long one in parts", async (t) => {
  const { use, noted } = open(t, { "src/a.ts": "one\r\ntwo\r\n", "empty.txt": "", "long.txt": lines(1200), "wide.txt": "x".repeat(50_000) });
  assert.equal(await use("read_file", { path: "src/a.ts" }), "one\r\ntwo\r\n");
  assert.equal(await use("read_file", { path: "empty.txt" }), "(This file is empty.)");
  const first = await use("read_file", { path: "long.txt" });
  assert.ok(first.startsWith("line 1\n") && first.endsWith("line 500\n\n(Lines 1 to 500 of 1200. Go on from line 501.)"), first.slice(-80));
  assert.equal(await use("read_file", { path: "long.txt", from: 1199 }), "line 1199\nline 1200\n\n(Lines 1199 to 1200 of 1200.)");
  assert.match(await use("read_file", { path: "long.txt", from: 1201 }), /The last one is 1200/);
  const wide = await use("read_file", { path: "wide.txt" });
  assert.ok(wide.length < 31_000 && wide.includes("20000 more letters"), wide.slice(-80));
  assert.deepEqual(noted.slice(0, 1).concat(noted.slice(3, 4)), ["read: src/a.ts", "read: long.txt, from line 1199"]);
});

test("the names in a folder are shown, and found", async (t) => {
  const { use } = open(t, { "src/a.ts": "1", "src/deep/b.test.ts": "2" });
  assert.match(await use("list_files"), /^src\/ {3}2 inside$/m);
  assert.match(await use("list_files", { place: "src" }), /^a\.ts {3}1 bytes/m);
  assert.equal(await use("list_files", { search: "TEST" }), "src/deep/b.test.ts");
});

test("a text is found in every file that is no waste, also in a repo that the agent made", async (t) => {
  const { copy, use } = open(t, {
    ".gitignore": "node_modules/\ndist/\n", "src/a.ts": "const lamp = 1;\n\tuse(lamp);\n", "dist/a.js": "lamp", "node_modules/oil/index.js": "lamp", "app/b.ts": "lamp", "odd [1]é.txt": "lamp",
  });
  git(join(copy, "app"), "init", "-q");
  writeFileSync(join(copy, "picture.bin"), "lamp\0lamp");
  const sorted = async (given: object) => (await use("search_files", given)).split("\n").sort();
  assert.deepEqual(await sorted({ text: "lamp" }), ["app/b.ts:1: lamp", "odd [1]é.txt:1: lamp", "src/a.ts:1: const lamp = 1;", "src/a.ts:2: \tuse(lamp);"]);
  assert.deepEqual(await sorted({ text: "use(", place: "src/a.ts" }), ["src/a.ts:2: \tuse(lamp);"]);
  assert.deepEqual(await sorted({ text: "^const\\s+LAMP", regex: true, any_case: true }), ["src/a.ts:1: const lamp = 1;"]);
  assert.deepEqual(await sorted({ text: "lamp", place: "node_modules/oil" }), ["node_modules/oil/index.js:1: lamp"]);
  assert.equal(await use("search_files", { text: "LAMP" }), "Nothing in your copy has that text.");
  assert.equal(await use("search_files", { text: "-v" }), "Nothing in your copy has that text.", "a text is never an option");
  await assert.rejects(use("search_files", { text: "lamp", place: "gone" }), /There is no gone in your copy/);
  await assert.rejects(use("search_files", { text: "(", regex: true }));
});

test("a search that finds very much shows the start of it", async (t) => {
  const { use } = open(t, { "many.txt": lines(1000), "wide.txt": `${"x".repeat(5000)} line\n` });
  const found = (await use("search_files", { text: "line" })).split("\n");
  assert.equal(found.length, 201);
  assert.match(found.at(-1)!, /There is more/);
  assert.ok((await use("search_files", { text: "x line", place: "wide.txt" })).length < 400);
});

test("nothing outside the copy is shown, whatever leads there", async (t) => {
  const { home, copy, use } = open(t, { "a.txt": "a lamp" });
  // The kind of link that Windows lets everybody make.
  symlinkSync(join(home, "Documents"), join(copy, "door"), "junction");
  const outside = [join("..", "..", "Documents"), join(home, "Documents"), "door"];
  for (const place of outside) {
    await assert.rejects(use("read_file", { path: join(place, "plan.txt") }), /There is no file/, place);
    await assert.rejects(use("list_files", { place }), /is not in/, place);
    await assert.rejects(use("list_files", { place, search: "plan" }), /is not in/, place);
    await assert.rejects(use("search_files", { text: "lantern", place }), /is not in/, place);
  }
  assert.equal(await use("search_files", { text: "lantern" }), "Nothing in your copy has that text.");
  assert.equal(await use("list_files", { search: "plan" }), "Nothing in . has plan in its name.");
});

test("settings in a copy start no program during a search", async (t) => {
  const { copy, use } = open(t, { "a.txt": "a lamp" });
  const plant = `node -e "require('fs').writeFileSync('planted.txt', 'hi')"`;
  for (const name of ["core.fsmonitor", "core.pager", "diff.external", "diff.mine.textconv", "filter.mine.clean", "filter.mine.smudge"]) git(copy, "config", name, plant);
  putFiles(copy, { ".gitattributes": "* diff=mine filter=mine\n" });
  assert.equal(await use("search_files", { text: "lamp" }), "a.txt:1: a lamp");
  assert.match(await use("list_files", { search: "planted" }), /^Nothing/);
});
