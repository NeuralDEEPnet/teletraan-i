import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { getParcel, unpack, type Parcel, type Way } from "../src/app/parcels.ts";
import { openSpeech } from "../src/app/speech.ts";
import type { SpeechView } from "../src/app/view.ts";
import { program } from "./fake-speech.ts";
import { setup, until } from "./setup.ts";

/** A package as npm makes one. */
function pack(files: Record<string, string>, kind = "0"): Buffer {
  const blocks = Object.entries(files).flatMap(([name, content]) => {
    const head = Buffer.alloc(512);
    head.write(name, 0);
    head.write(Buffer.byteLength(content).toString(8).padStart(11, "0"), 124);
    head.write(kind, 156);
    return [head, Buffer.concat([Buffer.from(content), Buffer.alloc((512 - (Buffer.byteLength(content) % 512)) % 512)])];
  });
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

interface Habits {
  /** After how many bytes it hangs up, each time. */
  most?: number;
  /** How much the app has of the file. The server hangs up when all that it sent has arrived, because what is still on its way then gets lost. */
  here?: () => number;
  /** Whether it can begin in the middle. */
  hasRanges?: boolean;
  /** Whether it says nothing at all. */
  isSilent?: boolean;
}

/** Sends these files, with bad habits if need be. */
async function serve(t: TestContext, files: Record<string, Buffer>, habits: Habits = {}) {
  const asked: { path: string; range?: string }[] = [];
  const server = createServer((request, response) => {
    const { most = Infinity, here = () => Infinity, hasRanges = true, isSilent } = habits;
    const { range } = request.headers;
    asked.push({ path: request.url!, range });
    const content = files[request.url!];
    if (isSilent) return;
    if (!content) return void response.writeHead(404).end();
    const from = hasRanges ? Number(range?.match(/bytes=(\d+)-/)?.[1] ?? 0) : 0;
    const rest = content.subarray(from);
    response.writeHead(from > 0 ? 206 : 200, { "content-length": rest.length });
    if (rest.length <= most) return void response.end(rest);
    response.write(rest.subarray(0, most), () => until(() => here() >= from + most).finally(() => response.destroy()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const parcel = (path: string, file = path.slice(1)): Parcel => ({ file, from: url + path, bytes: files[path]!.length, sha256: createHash("sha256").update(files[path]!).digest("hex") });
  return { asked, habits, parcel };
}

describe("big files", () => {
  const content = Buffer.from(Array.from({ length: 50_000 }, (_, index) => index % 251));
  const begin = async (t: TestContext, habits?: Habits) => {
    const { home } = setup(t);
    let here = 0;
    const server = await serve(t, { "/ears/big": content }, { ...habits, here: () => here });
    const way: Way = { get: fetch, onBytes: (more) => (here += more), signal: AbortSignal.timeout(20_000), pause: 1 };
    return { ...server, folder: home, file: join(home, "ears", "big"), way, parcel: server.parcel("/ears/big"), here: () => here };
  };

  test("one that is cut off goes on where it stopped", async (t) => {
    const { parcel, folder, file, way, here, asked, habits } = await begin(t, { most: 20_000 });
    await getParcel(parcel, folder, way);
    assert.deepEqual(readFileSync(file), content);
    assert.equal(here(), content.length);
    assert.deepEqual(asked.map(({ range }) => range), [undefined, "bytes=20000-", "bytes=40000-"]);
    // What is here already doesn't come again, unless something damaged it.
    await getParcel(parcel, folder, way);
    assert.equal(asked.length, 3);
    writeFileSync(file, Buffer.alloc(content.length));
    habits.most = undefined;
    await getParcel(parcel, folder, way);
    assert.deepEqual(readFileSync(file), content);
  });

  test("a server that can only begin at the start is asked again from there", async (t) => {
    const { parcel, folder, file, way, here, habits } = await begin(t, { most: 20_000, hasRanges: false });
    const getting = getParcel(parcel, folder, { ...way, pause: 50 });
    setTimeout(() => (habits.most = undefined), 60);
    await getting;
    assert.deepEqual(readFileSync(file), content);
    assert.equal(here(), content.length);
  });

  test("nobody can hand us another file", async (t) => {
    const { parcel, folder, file, way, here } = await begin(t);
    await assert.rejects(getParcel({ ...parcel, sha256: "0".repeat(64) }, folder, way), /is not the file that Teletraan I knows/);
    await assert.rejects(getParcel({ ...parcel, bytes: 10 }, folder, way), /sent too much/);
    assert.equal(existsSync(file), false);
    assert.ok(here() <= 0);
  });

  test("one that doesn't answer is given up, and so is one that the person doesn't want any more", async (t) => {
    const { parcel, folder, way } = await begin(t, { isSilent: true });
    await assert.rejects(getParcel(parcel, folder, { ...way, patience: 20 }), /127\.0\.0\.1:\d+ can't be reached \(.*stopped answering/);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 30);
    await assert.rejects(getParcel(parcel, folder, { ...way, signal: stop.signal }), { name: "AbortError" });
  });

  test("a package can only put plain files into its own folder", async (t) => {
    const { home } = setup(t);
    const file = join(home, "a.tgz");
    const into = join(home, "package");
    writeFileSync(file, pack({ "package/index.js": "one", "package/empty.txt": "", "package/x.node": "z".repeat(700) }));
    await unpack(file, into);
    assert.deepEqual(["index.js", "empty.txt", "x.node"].map((name) => readFileSync(join(into, name), "utf8").length), [3, 0, 700]);
    for (const odd of [pack({ "package/../../x.js": "" }), pack({ "/x.js": "" }), pack({ "package/x": "" }, "2")]) {
      writeFileSync(file, odd);
      await assert.rejects(unpack(file, into), /something odd/);
    }
  });
});

test("speech gets what it needs, hears and speaks, and mends itself", async (t) => {
  // Cleanup runs in the order it is asked for, and Windows keeps a folder as long as a program is in it.
  t.after(() => speech.close());
  const { home } = setup(t);
  // Without a recorded sound, the stand-in hears what this file says.
  const files = { "/sherpa.tgz": pack({ "package/index.js": program, "package/package.json": "{}" }), "/said": Buffer.from("What's next?") };
  const { asked, parcel } = await serve(t, files);
  const parcels = [parcel("/sherpa.tgz", "packages/sherpa-onnx-node.tgz"), parcel("/said", "said.txt")];
  const folder = join(home, ".teletraan");
  const speech = openSpeech({ folder, get: fetch, onChange: () => void seen.push(speech.view()), parcels: () => parcels });
  const seen: SpeechView[] = [];
  const { calls } = speech;
  assert.equal(speech.view().state, "missing");
  await assert.rejects(calls.listen(), /has to get what it needs for this first/);
  // What an older version kept is in the way.
  mkdirSync(join(folder, "speech", "0", "ears"), { recursive: true });

  calls.getSpeech();
  await until(() => speech.view().state === "ready", "the parts");
  assert.ok(seen.some(({ state, here, bytes }) => state === "getting" && here === bytes));
  await until(() => !existsSync(join(folder, "speech", "0")), "the older version to go");

  const say = async (sound: Int16Array) => {
    await calls.listen();
    const heard = await calls.hear(sound);
    return { heard, words: await calls.understand() };
  };
  const loud = Int16Array.from({ length: 16_000 }, (_, at) => Math.sin(at / 12) * 9000);
  const { heard, words } = await say(loud);
  assert.deepEqual([heard.hasSpoken, heard.silence, words], [true, 0, "What's next?"]);
  // In silence, models like to hear something all the same.
  assert.deepEqual(await say(new Int16Array(16_000)), { heard: { words: "", hasSpoken: false, silence: 1 }, words: "" });
  const { sound, rate } = await calls.speak("On it.", 6);
  assert.ok(sound.length > 1000 && rate === 44_100 && Math.max(...sound) > 5000);

  // Something damaged a part of it.
  const main = join(folder, "speech", "1", "program", "node_modules", "sherpa-onnx-node", "index.js");
  await speech.close();
  writeFileSync(main, "throw new Error('No such thing')");
  rmSync(join(folder, "speech", "1", "said.txt"));
  await assert.rejects(calls.listen(), /can't hear or speak right now/);
  assert.equal(speech.view().state, "missing");
  assert.match(speech.view().problem!, /No such thing/);
  const before = asked.length;
  calls.getSpeech();
  await until(() => speech.view().state === "ready", "the parts again");
  assert.deepEqual(asked.slice(before).map(({ path }) => path), ["/said"]);
  assert.equal((await say(loud)).words, "What's next?");
});
