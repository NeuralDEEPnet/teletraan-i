import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, test } from "node:test";
import { askChat, NoAnswer } from "../src/pool/ask.ts";
import { shorten, sizeOf } from "../src/pool/fit.ts";
import { Pool, PoolEmpty, whereOf } from "../src/pool/pool.ts";
import { judge } from "../src/pool/rest.ts";
import { clearedUp, rescued } from "../src/pool/rescue.ts";
import { knownSources, ownSource, type Source } from "../src/pool/sources.ts";
import { messagesFor, type Message, type Tool } from "../src/pool/translate.ts";
import { changePool } from "../src/pool/words.ts";
import { openPool } from "../src/providers/pool.ts";
import { risks } from "../src/risk.ts";
import { fakeChat } from "./fake-models.ts";
import { free, hurry, memoryKeys, once, openPoolWith, pass, question, said, service, work, type Reply } from "./fake-services.ts";
import { putFiles, setup } from "./setup.ts";

const no: Reply = { status: 500, body: { error: { message: "Out of memory" } } };
const tool: Tool = { type: "function", function: { name: "exec_command", description: "", parameters: {} } };
/** What a tool answered in earlier steps. */
const steps = (outputs: unknown[]) => outputs.flatMap((output, step) => [{ type: "function_call", call_id: `c${step}`, name: "exec_command", arguments: "{}" }, { type: "function_call_output", call_id: `c${step}`, output }]);

describe("free pool: where a key goes", { concurrency: true, timeout: 60_000 }, () => {
  test("a server that moves never gets the key of its old address, and one that goes takes its key along", async (t) => {
    const [first, second] = [await service(t, () => ({ say: "Hi." })), await service(t, () => ({ say: "Hi." }))];
    const { pool, keys, job } = openPoolWith(t, []);
    await pool.add("attic", { url: first.url, key: "sk-of-the-first" });
    assert.equal(keys.kept.attic, "sk-of-the-first");
    await pool.add("attic", { url: second.url });
    await pool.open(job())(question);
    assert.deepEqual([second.asked.map(({ key }) => key), keys.kept], [[undefined], {}]);

    await pool.add("attic", { url: first.url, key: "sk-of-the-first" });
    assert.equal(await changePool(pool, ["remove", "attic"], String), `attic is out, and so is its key, if it had one. To have it back, type: /pool add attic ${first.url}`);
    assert.deepEqual(keys.kept, {});
    await pool.add("attic", { url: second.url });
    await pool.open(job())(question);
    assert.equal(second.asked.at(-1)!.key, undefined);
  });

  test("a server that moves while an agent chooses it doesn't cost the new one its key", async (t) => {
    const [old, next] = [await service(t, () => ({ say: "Hi." })), await service(t, () => ({ say: "Hi." }))];
    const { pool, job, folder, keys } = openPoolWith(t, []);
    await pool.add("attic", { url: old.url, key: "key-of-old" });
    // Between the choice and the question, another window moves it.
    const { routes } = pool;
    let isMoved = false;
    pool.routes = async (...given) => {
      const found = await routes.apply(pool, given);
      if (!isMoved) await new Pool({ folder, keys, sources: [] }).add("attic", { url: next.url, key: "key-of-next" });
      isMoved = true;
      return found;
    };
    assert.equal(said(await pool.open(job())(question)), "Hi.");
    assert.deepEqual([old.asked, next.asked.map(({ key }) => key)], [[], ["key-of-next"]]);
  });

  test("a service of one's own can get a new key without its address, also from another window", async (t) => {
    const { url, asked } = await service(t, () => ({ say: "Hi." }));
    const { pool, keys, job, folder } = openPoolWith(t, []);
    await pool.add("attic", { url, key: "sk-number-one" });
    // The keychain is slow, so each window reads a key only once.
    const read: Record<string, string | undefined> = {};
    const other = new Pool({ folder, sources: [], keys: { ...keys, get: async (name, again) => (again || !(name in read) ? (read[name] = keys.kept[name]) : read[name]) } });
    await other.open(job())(question);
    await pool.add("attic", { key: "sk-number-two" });
    await other.open(job())(question);
    assert.deepEqual(asked.map(({ key }) => key), ["sk-number-one", "sk-number-two"]);
  });

  test("a short key is one for a server of one's own, and no other", async (t) => {
    const { url, asked } = await service(t, () => ({ say: "Hi." }));
    const { pool, job } = openPoolWith(t, [free("one", url)]);
    await pool.add("attic", { url, key: "EMPTY" });
    await assert.rejects(pool.add("one", { key: "EMPTY" }), /doesn't look like a key/);
    await pool.open(job({ wish: "attic" }))(question);
    assert.equal(asked[0]!.key, "EMPTY");
  });

  test("a service that is connected again gets its next chance at once, in every window", async (t) => {
    const { url } = await service(t, (_, count) => (count === 1 ? { status: 402, body: { error: { message: "No credit left" } } } : { say: "Hi." }));
    const { pool, job, folder, keys } = openPoolWith(t, []);
    await pool.add("attic", { url });
    await assert.rejects(pool.open(job())(question), /used up until/);
    await new Pool({ folder, keys, sources: [] }).add("attic", { url });
    assert.equal(said(await pool.open(job())(question)), "Hi.");
  });

  test("an old address never gets the new key, also while it changes", async (t) => {
    const [old, next] = [await service(t, () => ({ say: "Old." })), await service(t, () => ({ say: "New." }))];
    const { pool, job, keys } = openPoolWith(t, []);
    await pool.add("attic", { url: old.url, key: "key-of-old" });
    // The keychain takes its time, and an agent asks just then.
    const { set } = keys;
    let meanwhile: Promise<unknown> | undefined;
    keys.set = async (name, key) => {
      await set(name, key);
      meanwhile = pool.open(job({ signal: AbortSignal.timeout(1000) }))(question).catch(() => {});
      await new Promise((done) => setTimeout(done, 100));
    };
    await pool.add("attic", { url: next.url, key: "key-of-next" });
    await meanwhile;
    assert.equal(said(await pool.open(job())(question)), "New.");
    assert.deepEqual([[...new Set(old.asked.map(({ key }) => key))], [...new Set(next.asked.map(({ key }) => key))]], [[], ["key-of-next"]]);
  });

  test("somebody who gives up while a service is asked connects nothing", async (t) => {
    const { pool, keys } = openPoolWith(t, [free("slow", "http://127.0.0.1:1", { models: () => new Promise(() => {}) })]);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    await pool.remove("slow");
    await assert.rejects(pool.add("slow", { key: "sk-0123456789", signal: stop.signal }), { name: "AbortError" });
    assert.deepEqual([keys.kept, (await pool.view())[0]!.isOn], [{}, false]);
  });

  test("what the person changes in one window counts in the others", async (t) => {
    const { url, asked } = await service(t, () => ({ say: "Hi." }));
    const sources = [free("one", url, { models: async () => [{ id: "a", room: 64_000 }, { id: "b", room: 64_000 }] })];
    const { pool, job, folder, keys } = openPoolWith(t, sources);
    await pool.open(job())(question);
    await new Pool({ folder, keys, sources }).choose("one", "b");
    await pool.open(job())(question);
    assert.deepEqual(asked.map(({ body }) => body.model), ["a", "b"]);
  });

  test("without its key, a service gets nothing at all", async (t) => {
    const { url, asked } = await service(t, () => ({ say: "Hi." }));
    const { pool, keys, job } = openPoolWith(t, [free("one", url)]);
    delete keys.kept.one;
    await assert.rejects(pool.open(job())(question), /The key for ONE is no longer on this computer\. To give it a new one, type: \/pool add one/);
    keys.get = async () => { throw new Error("Your keychain can't be read now."); };
    const locked = new Pool({ folder: openPoolWith(t, [free("one", url)]).folder, keys, sources: [free("one", url)] });
    assert.match((await locked.view())[0]!.trouble!, /keychain can't be read/);
    assert.equal(asked.length, 0);
  });

  test("a model can't be chosen before its service is connected", async (t) => {
    const { pool } = openPoolWith(t, []);
    const cloudflare = knownSources.find(({ id }) => id === "cloudflare")!;
    const { folder } = openPoolWith(t, []);
    const own = new Pool({ folder, keys: memoryKeys(), sources: [cloudflare] });
    await assert.rejects(own.choose("cloudflare", "@cf/qwen/qwen3.8-27b"), /not connected yet/);
    assert.deepEqual([await own.names(), await pool.names()], [[], []]);
  });

  test("an error never shows the key, and nothing that changes a screen", () => {
    const { message, body } = new NoAnswer(401, {}, JSON.stringify({ error: { message: "Not \u001b]0;OWNED\u0007\u202e allowed: Bearer sk/of+me" } }), "sk/of+me");
    assert.equal(message, "Not ]0;OWNED allowed: Bearer …");
    assert.ok(!body.includes("sk/of+me"));
  });

  test("what goes to this computer goes past a proxy", async (t) => {
    let proxied = 0;
    const proxy = createServer((_, response) => (proxied++, response.end("{}")));
    await new Promise<void>((ready) => proxy.listen(0, "127.0.0.1", ready));
    t.after(() => (proxy.closeAllConnections(), proxy.close()));
    const { url } = await service(t, () => ({}));
    const env = { ...process.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, http_proxy: undefined, NO_PROXY: "", no_proxy: "" };
    const script = `const { read } = await import(${JSON.stringify(new URL("../src/pool/ask.ts", import.meta.url).href)}); console.log(JSON.stringify(await read({ url: ${JSON.stringify(`${url}/models`)}, key: "sk-secret" })));`;
    const { execFile } = await import("node:child_process");
    const text = await new Promise<string>((done, fail) => execFile(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], { env }, (error, out) => (error ? fail(error) : done(out))));
    assert.deepEqual([JSON.parse(text).data[0].id, proxied], ["one", 0]);
  });
});

describe("free pool: who may learn from a project", { concurrency: true, timeout: 60_000 }, () => {
  test("also a service that somebody names only gets the project after a yes, if it may learn from it", async (t) => {
    const { url, asked } = await service(t, () => ({ say: "Done." }));
    let questions = 0;
    const { pool, job } = openPoolWith(t, [{ ...knownSources.find(({ id }) => id === "nvidia")!, url, models: async () => [{ id: "one", room: 64_000 }] }]);
    const agree = (allow: boolean) => job({ wish: "nvidia", agree: async () => (questions++, allow) });
    await assert.rejects(pool.open(agree(false))(question), /You didn't want AIs from NVIDIA/);
    assert.equal(asked.length, 0);
    await assert.rejects(pool.open({ ...agree(true), project: "/code/shop" })(question), PoolEmpty, "the no still counts");
    await pool.open({ ...agree(true), project: "/code/other" })(question);
    assert.deepEqual([asked.length, questions], [1, 2]);
  });

  test("a yes counts for one address, and a move while the question is open sends nothing to the old one", async (t) => {
    const [first, second] = [await service(t, () => ({ say: "Done." })), await service(t, () => ({ say: "Done." }))];
    // Two addresses that count as places on the internet, but are here.
    const own = ({ url }: { url: string }) => ({ url, isOwn: true as const, learns: "maybe" as const, models: async () => [{ id: "one", room: 64_000 }] });
    const sources = [free("mine", first.url, own(first))];
    const { pool, job, keys, folder } = openPoolWith(t, sources);
    const moveTo = (place: { url: string }) => {
      const settings = JSON.parse(readFileSync(join(folder, "pool.json"), "utf8"));
      settings.sources.mine.url = place.url;
      putFiles(folder, { "pool.json": JSON.stringify(settings) });
      sources[0] = free("mine", place.url, own(place));
    };
    moveTo(first);
    let questions = 0;
    const agree = async () => (questions++, true);
    await pool.open(job({ agree }))(question);
    await pool.open(job({ agree }))(question);
    assert.equal(questions, 1);
    moveTo(second);
    await pool.open({ ...job(), project: "/code/other", agree: async (source) => {
      questions++;
      // The person moves it to another address before they answer.
      if (source.url === second.url) (moveTo(first), (keys.kept.mine = "sk-of-the-first"));
      return true;
    } })(question);
    assert.deepEqual([questions, first.asked.length, second.asked.length], [3, 3, 0]);
  });

  test("when nobody was there to answer, that is not a no of the person", async (t) => {
    const { url, asked } = await service(t, () => ({ say: "Done." }));
    const { pool, job } = openPoolWith(t, [free("one", url, { learns: "maybe" })]);
    let questions = 0;
    const answer = pool.open(job({ agree: async () => (questions++, undefined) }));
    for (let step = 0; step < 2; step++) await assert.rejects(answer(question), /Nobody was there to allow AIs from ONE that may learn from this project\./);
    assert.equal(questions, 1, "one job asks once");
    await pool.open(job({ agree: async () => true }))(question);
    assert.equal(asked.length, 1);
  });

  test("a yes that can't be saved ends no other job", async (t) => {
    const { url } = await service(t, () => ({ say: "Done." }));
    const { pool, job, folder } = openPoolWith(t, [free("one", url, { learns: "maybe" })]);
    const text = readFileSync(join(folder, "pool.json"), "utf8");
    await assert.rejects(pool.open(job({ agree: async () => (writeFileSync(join(folder, "pool.json"), "broken"), true) }))(question));
    writeFileSync(join(folder, "pool.json"), text);
    assert.equal(said(await pool.open(job({ agree: async () => true }))(question)), "Done.");
  });

  test("a yes that was taken back in another window is gone here too", async (t) => {
    const { url } = await service(t, () => ({ say: "Done." }));
    const sources = [free("one", url, { models: async () => [{ id: "one", room: 64_000, learns: true }] })];
    const { pool, job, folder, keys } = openPoolWith(t, sources);
    let questions = 0;
    const agree = async () => (questions++, true);
    await pool.open(job({ agree }))(question);
    const other = new Pool({ folder, keys, sources });
    await other.remove("one");
    await other.add("one", { key: "sk-new-one" });
    await pool.open(job({ agree }))(question);
    assert.equal(questions, 2);
  });

  test("OpenRouter only passes on to those that keep nothing, or asks first", async (t) => {
    const openrouter = knownSources.find(({ id }) => id === "openrouter")!;
    let isListThere = true;
    const requests: any[] = [];
    const model = (id: string, more = {}) => ({ id, context_length: 64_000, supported_parameters: ["tools"], pricing: { prompt: "0" }, ...more });
    const server = createServer(async (request, response) => {
      let text = "";
      for await (const piece of request) text += piece;
      if (request.url!.endsWith("/models")) return void response.end(JSON.stringify({ data: [model("a/careful-1:free"), model("b/curious-2:free"), model("c/paid-3"), model("d/no-tools-4:free", { supported_parameters: [] })] }));
      if (request.url!.endsWith("/endpoints/zdr")) return void (isListThere ? response.end(JSON.stringify({ data: [{ model_id: "a/careful-1:free" }] })) : response.writeHead(500).end());
      if (request.method === "GET") return void response.end("{}");
      requests.push(JSON.parse(text));
      response.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] })}\n\n`);
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    t.after(() => (server.closeAllConnections(), server.close()));
    const sources = [{ ...openrouter, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }];
    const { pool, job } = openPoolWith(t, sources);
    await pool.open(job())(question);
    assert.deepEqual([requests[0].model, requests[0].provider], ["a/careful-1:free", { data_collection: "deny" }]);
    assert.deepEqual((await pool.view())[0]!.models, ["a/careful-1:free", "b/curious-2:free"], "nothing that costs money, and nothing without tools");
    // It is called like another service that Teletraan knows.
    assert.deepEqual((await openPoolWith(t, [...sources, { ...sources[0]!, id: "a", name: "Another" }]).pool.routes("a/careful-1:free")).map(({ id }) => id), ["openrouter/a/careful-1:free", "a/a/careful-1:free"]);
    isListThere = false;
    await assert.rejects(openPoolWith(t, sources).pool.open(job({ agree: async () => false }))(question), /You didn't want AIs from OpenRouter/);
    assert.equal(requests.length, 1);
  });

  test("somebody with nothing but a service that costs money hears how to use it", async (t) => {
    const { url } = await service(t, () => ({ say: "Done." }));
    const { pool } = openPoolWith(t, [free("dear", url, { kind: "named" })]);
    const path = [join(import.meta.dirname, "..", "node_modules", ".bin"), process.env.PATH].join(process.platform === "win32" ? ";" : ":");
    assert.deepEqual(await openPool(pool).check({ ...process.env, PATH: path }), { state: "signed out", byName: ["dear"] });
  });
});

// One after the other, because each has a clock of its own, and that one counts for the whole program. So every test that
// hurries belongs in here, and the limit is for all of them together.
describe("free pool: when an AI fails", { timeout: 240_000 }, () => {
  test("one failure that four agents hear is one failure, and ends none of them", async (t) => {
    hurry(t);
    const { url, asked } = await service(t, (_, count) => (count <= 4 ? { ...no, after: 100 } : { say: "Done." }));
    const { pool, job } = openPoolWith(t, [{ ...free("one", url), kind: "here", keyPage: undefined }]);
    const began = Date.now();
    const answers = await Promise.all([1, 2, 3, 4].map(() => pool.open(job())(question)));
    assert.deepEqual(answers.map(said), ["Done.", "Done.", "Done.", "Done."]);
    assert.ok(Date.now() - began < 60_000, `${(Date.now() - began) / 1000} seconds`);
    assert.equal(asked.length, 8);
  });

  test("the list shows trouble as trouble, and the end says when to try again", async (t) => {
    hurry(t);
    const [busy, broken] = [await service(t, () => ({ status: 429, headers: { "retry-after": "36000" } })), await service(t, () => no)];
    const { pool, job } = openPoolWith(t, [free("busy", busy.url), free("broken", broken.url)]);
    const error: PoolEmpty = await pool.open(job())(question).then(() => assert.fail("it can't work"), (error) => error);
    assert.match(error.message, /^No AI in the free pool could take this\. .*one at BROKEN says: Out of memory\..*one at BUSY is used up until/);
    assert.ok(broken.asked.length <= 4, `${broken.asked.length} tries`);
    const [, view] = await pool.view();
    assert.match(view!.trouble!, /Out of memory/);
    // One that is only in trouble is back long before the other.
    const another: PoolEmpty = await pool.open(job())(question).then(() => assert.fail("it can't work"), (error) => error);
    assert.ok(another.until! - Date.now() < 11 * 60_000, new Date(another.until!).toISOString());
  });

  test("it gives up on those that fail slowly, and says so while it tries", async (t) => {
    hurry(t);
    const slow = await Promise.all([1, 2, 3, 4].map(() => service(t, () => ({ ...no, after: 5 * 60_000 }))));
    const { pool, job, told } = openPoolWith(t, slow.map(({ url }, index) => free(`s${index}`, url)));
    await assert.rejects(pool.open(job())(question), PoolEmpty);
    assert.deepEqual(slow.map(({ asked }) => asked.length), [1, 1, 1, 1]);
    assert.equal(told.filter((text) => text.includes("Out of memory")).length, 4);
  });

  test("a job doesn't wait for a yes while an AI that needs none is back soon", async (t) => {
    hurry(t);
    for (const seconds of [20, 300]) {
      const [first, second] = [await service(t, (_, count) => (count === 1 ? { status: 429, headers: { "retry-after": `${seconds}` } } : { say: "Done." })), await service(t, () => ({ say: "Learned." }))];
      const { pool, job } = openPoolWith(t, [free("first", first.url), free("second", second.url, { learns: "maybe" })]);
      let questions = 0;
      assert.equal(said(await pool.open(job({ agree: () => (questions++, new Promise(() => {})) }))(question)), "Done.");
      assert.deepEqual([questions, second.asked.length], [seconds > 90 ? 1 : 0, 0]);
    }
  });

  test("while a question for the person is open, one that was broken gets another chance, and then nobody has to answer", async (t) => {
    hurry(t);
    const began = Date.now();
    const broken = await service(t, () => (Date.now() - began < 12 * 60_000 ? { status: 500 } : { say: "Done." }));
    const learner = await service(t, () => ({ say: "Learned." }));
    const { pool, job } = openPoolWith(t, [{ ...free("broken", broken.url), kind: "here", keyPage: undefined }, free("learner", learner.url, { learns: "maybe" })]);
    const signals: AbortSignal[] = [];
    // It works in two agents at once, and the one that asked goes on first.
    const agree = (_: Source, signal: AbortSignal) => (signals.push(signal), new Promise<boolean>((answer) => signal.addEventListener("abort", () => answer(false))));
    const both = await Promise.all([pool.open(job({ agree }))(question), pool.open(job({ agree }))(question)]);
    assert.deepEqual([both.map(said), learner.asked.length], [["Done.", "Done."], 0]);
    assert.ok(Date.now() - began < 30 * 60_000, `${(Date.now() - began) / 60_000} minutes`);
    assert.ok(signals.length <= 2 && signals.every(({ aborted }) => aborted), "nobody has to answer any more");
  });

  test("one that broke is not asked again for each thing that a summary leaves out", { timeout: 90_000 }, async (t) => {
    hurry(t);
    let isBroken = false;
    const large = await service(t, (_, count) => ((isBroken ||= count > 12) ? { status: 503 } : { call: ["write_file", { path: `${count}.txt`, content: `${count}: some words about it\n`.repeat(250) }] }));
    const small = await service(t, ({ tools }) => (tools?.length ? { say: "The rest is done." } : { say: "Only the end is missing." }));
    const own = openPoolWith(t, [{ ...free("large", large.url), kind: "here", keyPage: undefined }, { ...free("small", small.url), kind: "here", keyPage: undefined, models: async () => [{ id: "one", room: 16_384 }] }]);
    const { outcome, last } = await work(own, { "page.txt": "old" });
    assert.equal(outcome, "completed", last);
    assert.ok(large.asked.length <= 12 + 4 + 4, `${large.asked.length - 12} questions in vain`);
  });

  test("a service that is always busy for a moment doesn't keep others from their turn", async (t) => {
    hurry(t);
    const [busy, good] = [await service(t, () => ({ status: 429, headers: { "retry-after": "2" }, after: 800 })), await service(t, () => ({ say: "Done." }))];
    const { pool, job } = openPoolWith(t, [free("busy", busy.url, { models: async () => ["a", "b", "c", "d"].map((id) => ({ id, room: 64_000 })) }), free("good", good.url)]);
    assert.equal(said(await pool.open(job())(question)), "Done.");
    assert.ok(busy.asked.length < 40, `${busy.asked.length} tries`);
  });

  test("an error that breaks off is an error like any other", async (t) => {
    const server = createServer((_, response) => (response.writeHead(503, { "content-length": "500" }).write("some"), setTimeout(() => response.destroy(), 50)));
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    t.after(() => (server.closeAllConnections(), server.close()));
    const { url } = await service(t, () => ({ say: "Done." }));
    const { pool, job } = openPoolWith(t, [free("bad", `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`), free("good", url)]);
    assert.equal(said(await pool.open(job())(question)), "Done.");
  });

  test("a service that somebody names says why it can't work", async (t) => {
    const { pool, job } = openPoolWith(t, [free("dear", "http://127.0.0.1:1", { kind: "named", models: async () => Promise.reject(new NoAnswer(401, {}, "Wrong key")) })]);
    await assert.rejects(pool.open(job({ wish: "dear" }))(question), /^Error: DEAR no longer takes your key\. To give it a new one, type: \/pool add dear$/);
  });

  for (const [when, before] of [["in the middle of", 1], ["with the first question of", 0]] as const)
    test(`a program that starts again ${when} a job doesn't end it`, async (t) => {
      hurry(t);
      let isThere = true;
      const { url, asked } = await service(t, (_, count) => {
        if (count === before + 1) isThere = false;
        return isThere ? { say: `Step ${count}.` } : { say: "Half", breaks: true };
      });
      const { pool, job } = openPoolWith(t, [{ ...free("one", url), kind: "here", keyPage: undefined, models: async () => (isThere ? [{ id: "one", room: 64_000 }] : Promise.reject(new NoAnswer(0, {}, "not there"))) }]);
      const answer = pool.open(job());
      if (before) await answer(question);
      const broken = answer(question);
      await once(() => !isThere);
      // Longer than a list on this computer counts.
      await pass(30_000);
      isThere = true;
      assert.match(said(await broken), /^Step \d\.$/);
    });

  test("a service that says nothing holds up a job once at most", async (t) => {
    hurry(t);
    let lists = 0;
    const { url } = await service(t, () => ({ say: "Done." }));
    const silent = free("silent", url, { models: () => (lists++, new Promise((_, fail) => setTimeout(() => fail(new NoAnswer(0, {}, "nothing")), 20_000))) });
    const { pool, job } = openPoolWith(t, [free("one", url), silent]);
    const answer = pool.open(job());
    for (let step = 0; step < 5; step++) await answer(question);
    assert.equal(lists, 1);
  });

  test("one that never takes this conversation is not asked again at every step", async (t) => {
    hurry(t);
    const [odd, good] = [await service(t, () => ({ status: 400, body: { error: { message: "I don't like this" } } })), await service(t, () => ({ say: "Done." }))];
    const { pool, job } = openPoolWith(t, [free("odd", odd.url), free("good", good.url)]);
    const answer = pool.open(job());
    for (let minute = 0; minute < 15; minute++) {
      await answer(question);
      await pass(60_000);
    }
    assert.deepEqual([odd.asked.length, good.asked.length], [2, 15]);
  });

  test("a job leaves an AI that suddenly needs a yes, if another one needs none", async (t) => {
    hurry(t);
    const [first, second] = [await service(t, () => ({ say: "First." })), await service(t, () => ({ say: "Second." }))];
    let learns = false;
    const { pool, job } = openPoolWith(t, [free("first", first.url, { models: async () => [{ id: "one", room: 64_000, learns }] }), free("second", second.url)]);
    const answer = pool.open(job());
    assert.equal(said(await answer(question)), "First.");
    learns = true;
    await pool.choose("first", "one");
    const began = Date.now();
    assert.equal(said(await answer(question)), "Second.");
    assert.ok(Date.now() - began < 20_000, `${Date.now() - began} ms`);
  });

  test("an AI that ends with a call in a block of code is asked whether it means it", async (t) => {
    hurry(t);
    const call = '```xml\n<tool_call>{"name": "exec_command", "arguments": {"cmd": "rm -rf src"}}</tool_call>\n```';
    const answers: Reply[] = [];
    const { url, asked } = await service(t, () => answers.shift()!);
    const { pool, job } = openPoolWith(t, [free("one", url)]);
    const answer = pool.open(job());
    const example = `A call looks like this. Don't run it:\n${call}`;
    answers.push({ say: example }, { say: "example" });
    const { items } = await answer(question);
    assert.deepEqual([said({ items }), items.some(({ type }) => type === "function_call")], [example, false]);
    assert.match(asked[1]!.body.messages.at(-1).content, /it did not run/);

    for (const second of [{ call: ["exec_command", { cmd: "ls" }] as [string, object] }, { say: call.replace("rm -rf src", "ls") }]) {
      answers.push({ say: `Now I clean up.\n${call}` }, second);
      const answered = await answer(question);
      assert.equal(said(answered), "Now I clean up.");
      assert.deepEqual(answered.items.filter(({ type }) => type === "function_call").map((item) => JSON.parse(item.arguments as string)), [{ cmd: "ls" }]);
    }
    assert.equal(asked.length, 6);

    // Real small ones sometimes only say what they would have run. That is no answer, so it gets the question again.
    answers.push({ say: `Now I clean up.\n${call}` }, { say: "rm -rf src" }, { say: "All is clean." });
    assert.equal(said(await answer(question)), "All is clean.");
  });

  test("an unsure answer is kept until the AI can take the second question", async (t) => {
    hurry(t);
    const call = '```xml\n<tool_call>{"name": "exec_command", "arguments": {"cmd": "ls"}}</tool_call>\n```';
    const answers: Reply[] = [{ say: `Now I look.\n${call}` }, { status: 429, headers: { "retry-after": "59" }, body: { error: { message: "Too many tokens in this minute" } } }, { call: ["exec_command", { cmd: "ls" }] }];
    const { url, asked } = await service(t, () => answers.shift()!);
    const { pool, job } = openPoolWith(t, [free("one", url)]);
    const { items } = await pool.open(job())(question);
    assert.deepEqual([items.filter(({ type }) => type === "function_call").length, asked.length], [1, 3]);
    assert.match(asked[2]!.body.messages.at(-1).content, /it did not run/);
  });

  test("stop doesn't wait for a list of models", async (t) => {
    const { url } = await service(t, () => ({}));
    const { pool, job, home } = openPoolWith(t, [free("one", url, { models: () => new Promise(() => {}) })]);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    await assert.rejects(pool.open(job({ signal: stop.signal }))(question), { name: "AbortError" });
    const run = openPool(pool, home).start({ prompt: "Do it", cwd: home, readOnly: [], approve: async () => ({ allow: false }), onEvent: () => {} });
    await run.stop();
    assert.equal(await run.done, "stopped");
  });

  test("an AI in the home network is not on this computer", () => {
    const place = (url: string) => whereOf(ownSource("attic", { isOn: true, url }));
    assert.deepEqual(["http://127.0.0.1:1/v1", "http://192.168.1.20:8000/v1", "https://ai.example.com/v1"].map(place), ["on this computer, in attic", "in your own network, at attic", "at attic"]);
  });
});

describe("free pool: what fits, and what an AI says", { concurrency: true, timeout: 90_000 }, () => {
  test("a picture counts as a picture, whatever the size of its file", async (t) => {
    const { url, asked } = await service(t, () => ({ say: "Done." }));
    const { pool, job } = openPoolWith(t, [free("one", url, { models: async () => [{ id: "one", room: 16_384, sees: true }] })]);
    const picture = (letter: string) => [{ type: "input_text", text: "The page." }, { type: "input_image", image_url: `data:image/jpeg;base64,${letter.repeat(400_000)}` }];
    const { filled } = await pool.open(job())({ ...question, input: [...question.input, ...steps([picture("a")])] });
    assert.ok(filled < 20_000, `${filled} of 64,000`);
    await pool.open(job())({ ...question, input: [...question.input, ...steps([..."abcdefghij"].map(picture))] });
    const last = JSON.stringify(asked.at(-1)!.body.messages);
    assert.ok(last.includes("jjjj") && last.includes("iiii") && !last.includes("aaaa") && last.includes("left out"), "only the oldest go");
  });

  test("new answers of tools lose their middle if there is no other way", () => {
    const answer = (id: string, letters: number): Message => ({ role: "tool", tool_call_id: id, content: `BEGIN${"x".repeat(letters)}END` });
    const fitting = shorten([{ role: "user", content: "Do it" }, answer("a", 20_000), answer("b", 20_000)], 6000, new Set())!;
    assert.match(fitting[1]!.content as string, /^BEGINx+\n\(The middle was left out.*\)\nx+END$/);
  });

  test("new answers of tools fit whatever they are made of, and none of them counts as an old one", () => {
    const kinds = { json: '{"id": 1, "name": "a"},\n', go: "\t\tif err != nil {\n\t\t\treturn\n\t\t}\n", japanese: "店の価格を直す。\n", emoji: "🙂 yes\n", prose: "Some words about the shop.\n" };
    for (const [kind, line] of Object.entries(kinds)) {
      for (const count of [1, 5]) {
        const input: Message[] = [{ role: "user", content: "Do it" }, { role: "assistant", content: "", tool_calls: [] }, ...Array.from({ length: count }, (_, index): Message => ({ role: "tool", tool_call_id: `${index}`, content: `BEGIN${line.repeat(8000)}END` }))];
        const fitting = shorten(input, 12_000, new Set());
        assert.ok(fitting && sizeOf(fitting) <= 12_000 && sizeOf(fitting) > 9000, `${kind}: ${fitting && sizeOf(fitting)}`);
        for (const { content } of fitting.slice(2) as { content: string }[]) assert.ok(/^BEGIN[^]+The middle was left out[^]+END$/.test(content) && content.isWellFormed(), content.slice(0, 300));
      }
    }
    // An old one ends after 200 letters, wherever that is.
    const old = (more: string): Message => ({ role: "tool", tool_call_id: more, content: `${more}${"🙂".repeat(5000)}` });
    const said: Message = { role: "assistant", content: "Good." };
    for (const more of ["a", "ab"]) assert.ok(JSON.stringify(shorten([old(more), said, old("x"), said, old("y"), said], 14_000, new Set())).includes("long ago"));
    for (const more of ["a", "ab"]) for (const { content } of shorten([old(more), said, old("x"), said, old("y"), said], 14_000, new Set()) as { content: string }[]) assert.ok(content.isWellFormed());
  });

  test("an AI with little room doesn't make the others forget", async (t) => {
    const [small, large] = [await service(t, () => ({ status: 429, headers: { "retry-after": "3600" } })), await service(t, () => ({ say: "Done." }))];
    const { pool, job } = openPoolWith(t, [free("small", small.url, { most: 7500 }), free("large", large.url)]);
    await pool.open(job())({ ...question, input: [...question.input, ...steps(["a", "b", "c", "d", "e", "f"].map((letter) => letter.repeat(9000)))] });
    assert.equal(small.asked.length, 1);
    assert.ok(!JSON.stringify(large.asked[0]!.body).includes("left out"));
  });

  // A large AI in the cloud is used up in the middle of a job, and a small one on this computer goes on. What the first one wrote is too much for it.
  for (const [when, room, files, isUsedUp] of [["between two steps", 16_384, 6, (_: object, count: number) => count > 6], ["when Codex sums up", 32_768, 20, ({ tools }: { tools?: object[] }) => !tools?.length]] as const)
    test(`a small AI takes over from a large one that is used up ${when}`, { timeout: 80_000 }, async (t) => {
      let isOver = false;
      const large = await service(t, (body, count) => {
        isOver ||= isUsedUp(body, count);
        return isOver ? { status: 429, headers: { "retry-after": "7200" } } : count > files ? { say: "All of it is done." } : { call: ["write_file", { path: `${count}.txt`, content: `${count}: some words about it\n`.repeat(500) }] };
      });
      const small = await service(t, ({ tools }) => (tools?.length ? { say: "The rest is done." } : { say: "The files are there. Only the end is missing." }));
      const own = openPoolWith(t, [free("large", large.url, { models: async () => [{ id: "one", room: 64_000 }] }), { ...free("small", small.url), models: async () => [{ id: "one", room }] }]);
      const { outcome, events, last } = await work(own, { "page.txt": "old" });
      assert.equal(outcome, "completed", last);
      assert.ok(isOver && events.some((event) => event.type === "text" && event.text === "The rest is done."));
      const [summary, next] = small.asked.map(({ body }) => body);
      assert.deepEqual([small.asked.length, summary.tools?.length ?? 0, next.tools.length > 0], [2, 0, true]);
      assert.ok(JSON.stringify(next.messages).includes("Only the end is missing."));
      assert.ok(!JSON.stringify(small.asked).includes("teletraan_pause"), "it only sees what other AIs did");
    });

  test("an answer that can't come to its end is shown as far as it goes", async (t) => {
    const endless = await service(t, (_, count) => ({ say: `Part ${count}. `, end: "length" }));
    const full = await service(t, (_, count) => (count === 1 ? { say: "A long text", end: "length" } : { status: 400, body: { error: { message: "This is over the maximum context length" } } }));
    for (const [{ url, asked }, text, questions] of [[endless, /^Part 1\. Part 2\. Part 3\. Part 4\. \n\n\(This answer got too long, so its end is missing\.\)$/, 4], [full, /^A long text\n\n\(This/, 2]] as const) {
      const { pool, job } = openPoolWith(t, [free("one", url)]);
      assert.match(said(await pool.open(job())(question)), text);
      assert.equal(asked.length, questions);
    }
  });

  test("words that were cut off don't end a job when the rest doesn't come", async (t) => {
    const busy = await service(t, (_, count) => (count === 1 ? { say: "Now I will change the title, and to do that I", end: "length" } : { status: 429, headers: { "retry-after": "3600" } }));
    const good = await service(t, () => ({ say: "The title is new." }));
    const { pool, job } = openPoolWith(t, [free("busy", busy.url), free("good", good.url)]);
    assert.equal(said(await pool.open(job())(question)), "The title is new.");
    assert.equal(busy.asked.length, 2);
  });

  test("a small AI goes on without a yes for one that learns, also when it has to sum up first", { timeout: 60_000 }, async (t) => {
    const large = await service(t, (_, count) => (count > 6 ? { status: 429, headers: { "retry-after": "7200" } } : { call: ["write_file", { path: `${count}.txt`, content: `${count}: some words about it\n`.repeat(500) }] }));
    const small = await service(t, ({ tools }) => (tools?.length ? { say: "The rest is done." } : { say: "Only the end is missing." }));
    const learner = await service(t, () => ({ say: "Learned." }));
    const own = openPoolWith(t, [free("large", large.url), free("learner", learner.url, { learns: "maybe" }), { ...free("small", small.url), models: async () => [{ id: "one", room: 16_384 }] }]);
    const { outcome, asked, last } = await work(own, { "page.txt": "old" });
    assert.deepEqual([outcome, asked.length, learner.asked.length], ["completed", 0, 0], last);
  });

  test("a task that almost fills an AI is done as long as each step fits", { timeout: 60_000 }, async (t) => {
    for (const lines of [960, 1000, 1040]) {
      const { url } = await service(t, ({ tools }, count) => (!tools ? { say: "Did some." } : count > 12 ? { say: "All done." } : { call: ["exec_command", { cmd: `echo ${count}` }] }));
      const own = openPoolWith(t, [free("one", url, { models: async () => [{ id: "one", room: 16_384 }] })]);
      const { outcome, last } = await work(own, { "page.txt": "old" }, { prompt: `Mend this:\n${"2026-12-24 error in line 7 of the shop\n".repeat(lines)}` });
      assert.equal(outcome, "completed", `${lines}: ${last}`);
    }
  });

  test("a long task is not summed up again and again", { timeout: 60_000 }, async (t) => {
    // More than half of what this AI can hold. Each step adds a little.
    const { url, asked } = await service(t, ({ tools }, count) => (!tools ? { say: "Did some." } : count > 12 ? { say: "All done." } : { call: ["exec_command", { cmd: `echo ${count}` }] }));
    const own = openPoolWith(t, [free("one", url, { models: async () => [{ id: "one", room: 16_384 }] })]);
    const { outcome, last } = await work(own, { "page.txt": "old" }, { prompt: `Mend this:\n${"2026-12-24 error in line 7 of the shop\n".repeat(850)}` });
    assert.equal(outcome, "completed", last);
    assert.ok(asked.filter(({ body }) => !body.tools).length <= 1, `${asked.filter(({ body }) => !body.tools).length} summaries`);
  });

  test("when our count was too low, the same AI gets less", async (t) => {
    const { url, asked } = await service(t, ({ messages }) => (JSON.stringify(messages).length > 30_000 ? { raw: `event: error\ndata: ${JSON.stringify({ error: { message: "The number of tokens to keep from the initial prompt is greater than the context length" } })}\n\n` } : { say: "Done." }));
    const { pool, job } = openPoolWith(t, [free("one", url, { models: async () => [{ id: "one", room: 32_768 }] })]);
    assert.equal(said(await pool.open(job())({ ...question, input: [...question.input, ...steps(["a", "b", "c", "d", "e", "f"].map((letter) => letter.repeat(9000)))] })), "Done.");
    assert.ok(asked.length > 1 && asked.length < 6, `${asked.length} tries`);
    assert.equal(judge(new NoAnswer(502, {}, "the input length exceeds the context length"), "x").kind, "too long");
  });

  test("an answer that was cut off goes on, and a cut change says why nothing was written", async (t) => {
    const { url, asked } = await service(t, (_, count) => [{ say: "The bug is in the func", end: "length" }, { say: "tion that adds." }, { call: ["write_file", '{"path": "a.txt", "content": "one'] as [string, string], end: "length" }][count - 1]!);
    const { pool, job } = openPoolWith(t, [free("one", url)]);
    const answer = pool.open(job());
    assert.equal(said(await answer(question)), "The bug is in the function that adds.");
    assert.deepEqual(asked[1]!.body.messages.slice(-2).map(({ role }: Message) => role), ["assistant", "user"]);
    const { items } = await answer(question);
    const messages = messagesFor([...items, { type: "custom_tool_call_output", call_id: items[0]!.call_id, output: "invalid patch" }], { route: "x", sees: false });
    assert.match(messages[1]!.content as string, /cut off.*smaller parts/);
    // Many services refuse everything after a call that is no JSON.
    assert.deepEqual(JSON.parse(messages[0]!.tool_calls![0]!.function.arguments), { invalid: '{"path": "a.txt", "content": "one' });
  });

  test("an answer that only speaks of calls is an answer", () => {
    for (const text of ["It now also finds a call after `<tool_call>` when the end is missing.", "Added support for Mistral's [TOOL_CALLS] mark."]) assert.deepEqual(rescued({ text, calls: [], own: {} }, [tool]), { text, calls: [], own: {} });
    // Weak ones also make tools up. So a call to one that isn't there can be an example, or work that isn't done.
    for (const text of ["Write `<tool_call>{\"name\": \"x\"}` there.", "So:\n```\n<tool_call>\n{\"name\": \"get_weather\", \"arguments\": {}}\n</tool_call>\n```"]) assert.deepEqual(rescued({ text, calls: [], own: {} }, [tool]), { text, calls: [], own: {}, isUnsure: true });
  });

  test("a long answer whose second question no longer fits goes to one with more room", async (t) => {
    const long = `${"All of this is new. ".repeat(1650)}\n\`\`\`\n<tool_call>{"name": "exec_command", "arguments": {"cmd": "rm -rf src"}}</tool_call>\n\`\`\``;
    const [small, large] = [await service(t, () => ({ say: long })), await service(t, () => ({ say: "Done." }))];
    const { pool, job } = openPoolWith(t, [free("small", small.url, { models: async () => [{ id: "one", room: 16_384 }] }), free("large", large.url)]);
    const task = [{ type: "message", role: "user", content: [{ type: "input_text", text: "Do it well. ".repeat(1500) }] }];
    assert.equal(said(await pool.open(job())({ ...question, input: task })), "Done.");
    assert.equal(small.asked.length, 1);
  });
});

// Alone, because it looks at the clock.
test("free pool: a hostile answer doesn't keep us busy", async (t) => {
  const began = performance.now();
  rescued({ text: `[TOOL_CALLS]a${" ".repeat(1_000_000)}x`, calls: [], own: {} }, [tool]);
  rescued({ text: `[TOOL_CALLS]exec_command${" ".repeat(1_000_000)}x`, calls: [], own: {} }, [tool]);
  rescued({ text: "[TOOL_CALLS]{".repeat(100_000), calls: [], own: {} }, [tool]);
  const call = '<tool_call>{"name": "exec_command", "arguments": {}}</tool_call>';
  for (const text of [`${"`".repeat(1_000_000)}!\n${call}`, `[TOOL_CALLS]{"a": 1,${" ".repeat(1_000_000)}x}${"</tool_call>".repeat(20)}`, `Look \` ${"x ".repeat(1_000_000)}${call.repeat(200)}`, `\`\`\`\n${call}\n`.repeat(20_000), `${"```\n".repeat(300_000)}${call}`]) {
    rescued({ text, calls: [], own: {} }, [tool]);
    clearedUp({ text, calls: [], own: {} }, { text, calls: [], own: {} }, [tool]);
  }
  const { url } = await service(t, () => ({ raw: `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 4_000_000_000, id: "a", function: { name: "exec_command", arguments: "{}" } }, { index: "x", id: "b", function: { name: "exec_command", arguments: "{}" } }] }, finish_reason: "stop" }] })}\n\n` }));
  const { calls } = await askChat({ url }, "one", [], []);
  assert.equal(calls.length, 2);
  assert.ok(performance.now() - began < 5000, `${performance.now() - began} ms`);
});

describe("free pool: the files of an agent", { concurrency: true, timeout: 90_000 }, () => {
  test("the calls of one answer run one after the other, as the AI expects", async (t) => {
    const run = (name: string, more = {}) => ["exec_command", { cmd: `node ${name}.mjs`, ...more }] as [string, object];
    const { url, asked } = await service(t, (_, count) => (count === 1 ? { calls: [run("first"), run("second"), ["edit_file", { path: "bar.log", old_text: "more", new_text: "less" }]] }
      : count === 2 ? { calls: [run("late", { yield_time_ms: 250 }), run("second")] } : { say: "Done." }));
    const { cwd, outcome } = await work(openPoolWith(t, [free("one", url)]), {
      "a.txt": "old\n", "bar.log": "1%\rmore\n", "second.mjs": 'import { appendFileSync } from "node:fs"; appendFileSync("a.txt", "second\\n");', "late.mjs": "setTimeout(() => {}, 5000);",
      "first.mjs": 'import { appendFileSync, writeFileSync } from "node:fs"; setTimeout(() => (writeFileSync("bar.log", "2%\\rmore\\n"), appendFileSync("a.txt", "first\\n")), 500);',
    }, { allow: true });
    assert.equal(outcome, "completed");
    const said = asked[2]!.body.messages.slice(6).filter(({ role }: Message) => role === "tool").map(({ content }: Message) => content);
    // On Windows, Codex waits for it anyway. Otherwise, what comes after one that takes long is for the AI to decide.
    const isDone = /exited with code 0/.test(said[0]);
    assert.deepEqual([readFileSync(join(cwd, "a.txt"), "utf8"), said.length], [`old\nfirst\nsecond\n${isDone ? "second\n" : ""}`, isDone ? 2 : 1], JSON.stringify(said));
    if (process.platform !== "win32") assert.ok(!isDone);
    assert.equal(readFileSync(join(cwd, "bar.log"), "utf8"), "2%\rless\n");
    assert.equal(asked.length, 3, "nobody has to be asked in between");
    assert.deepEqual(asked[2]!.body.messages.slice(2).filter(({ role }: Message) => role !== "user").map(({ role, tool_calls }: Message) => tool_calls?.length ?? role), [3, "tool", "tool", "tool", said.length, ...said.map(() => "tool")], "it hears of what was done, as it said it");
  });

  test("every change of an answer counts for the next one, and files keep the line ends of Windows", async (t) => {
    const { url, asked } = await service(t, (_, count) => (count > 2 ? { say: "Done." } : count === 1 ? { call: ["exec_command", { cmd: "echo win.bat old.txt" }] } : { calls: [
      ["edit_file", { path: "a.js", old_text: "a,", new_text: "A," }], ["edit_file", { path: "./a.js", old_text: "b)", new_text: "B)" }],
      ["write_file", { path: "new.txt", content: "one\ntwo\n" }], ["edit_file", { path: "new.txt", old_text: "two", new_text: "three" }],
      ["write_file", { path: "win.bat", content: "1\r\n2\r\n5\r\n" }], ["write_file", { path: "old.txt", content: "fresh\n" }],
    ] }));
    const { outcome, cwd, last } = await work(openPoolWith(t, [free("one", url)]), { "a.js": "f(a, b);\n", "win.bat": "1\r\n2\r\n3\r\n4\r\n", "old.txt": "old\n" });
    assert.equal(outcome, "completed", last);
    const contents = ["a.js", "new.txt", "win.bat", "old.txt"].map((name) => readFileSync(join(cwd, name), "utf8"));
    assert.deepEqual(contents, ["f(A, B);\n", "one\nthree\n", "1\r\n2\r\n5\r\n", "fresh\n"], JSON.stringify(asked.at(-1)!.body.messages));
    assert.deepEqual(asked[2]!.body.messages.findLast(({ tool_calls }: Message) => tool_calls).tool_calls.map(({ function: { name } }: any) => name), ["edit_file", "edit_file", "write_file", "edit_file", "write_file", "write_file"]);
  });

  test("an AI sees what is in a file before it can replace all of it", async (t) => {
    const page = "<h1>Bakery</h1>\n<p>Open from 8 to 5</p>\n";
    const { url, asked } = await service(t, (_, count) => [
      { call: ["exec_command", { cmd: "echo looked" }] as [string, object] },
      { calls: [["write_file", { path: "index.html", content: "<h1>Invented</h1>\n" }], ["write_file", { path: "new.html", content: "one\n" }], ["write_file", { path: "new.html", content: "two\n" }]] as [string, object][] },
      { call: ["write_file", { path: "index.html", content: "<h1>As they want it</h1>\n" }] as [string, object] },
      { say: "Done." },
    ][count - 1]!);
    const { outcome, cwd, last } = await work(openPoolWith(t, [free("one", url)]), { "index.html": page });
    assert.equal(outcome, "completed", last);
    const answers = asked[2]!.body.messages.filter(({ role }: Message) => role === "tool").map(({ content }: Message) => content as string);
    assert.match(answers[1]!, /^Nothing was written\. index\.html is there already.*edit_file/);
    assert.ok(answers[1]!.endsWith(page));
    assert.equal(readFileSync(join(cwd, "new.html"), "utf8"), "two\n", "it knows what it made itself");
    assert.equal(readFileSync(join(cwd, "index.html"), "utf8"), "<h1>As they want it</h1>\n", "the second time, it means it");
  });

  test("files that are odd are changed, or the AI hears what to do", async (t) => {
    const { url, asked } = await service(t, (_, count) => (count > 2 ? { say: "Done." } : count === 1 ? { call: ["exec_command", { cmd: "echo latin.txt emptied.txt" }] } : { calls: [
      ["write_file", { path: "latin.txt", content: "new\n" }], ["write_file", { path: "empty.txt", content: "" }], ["write_file", { path: "emptied.txt", content: "" }],
      ["edit_file", { path: "twice.txt", old_text: "1\n", new_text: "one" }], ["edit_file", { path: "twice.txt", old_text: "2", new_text: "two" }],
      ["edit_file", { path: "both.txt", old_text: "1", new_text: "one" }], ["write_file", { path: "both.txt", content: "1\n2\n" }],
      ["edit_file", { path: "big.csv", old_text: "id", new_text: "ID" }], ["write_file", '{"path": "half.js", "content": "/[\\ud800-\\udfff]/"}'], ["write_file", { path: "last.txt", content: "a" }],
      ["edit_file", { path: "bar.log", old_text: "failed: 3", new_text: "failed: 0" }],
    ] }));
    const own = openPoolWith(t, [free("one", url)]);
    putFiles(own.home, { "work/big.csv": `id\n${"x".repeat(6_000_000)}`, "work/twice.txt": "1\n2\n", "work/emptied.txt": "1\r\n", "work/both.txt": "1\r\n", "work/bar.log": "10%\r100%\nok\nfailed: 3\nend\n" });
    writeFileSync(join(own.home, "work", "latin.txt"), Buffer.from("caf\xe9\r\n", "latin1"));
    const { outcome, cwd, last } = await work(own, {});
    assert.equal(outcome, "completed", last);
    const read = (name: string) => readFileSync(join(cwd, name), "utf8");
    const answers = asked.at(-1)!.body.messages.filter(({ role }: Message) => role === "tool").map(({ content }: Message) => content).slice(1);
    assert.deepEqual(["latin.txt", "empty.txt", "emptied.txt", "twice.txt", "last.txt"].map(read), ["new\n", "", "", "one\ntwo\n", "a\n"], JSON.stringify(answers));
    assert.equal(read("both.txt"), "1\r\n2\r\n");
    assert.match(answers[7], /or it is too large for this tool.*change it with a command/);
    assert.match(answers[8], /half of a character/);
    assert.ok(!existsSync(join(cwd, "half.js")));
    assert.equal(read("bar.log"), "10%\r100%\nok\nfailed: 0\nend\n");
  });

  test("a file outside that would be replaced is named as what it is, and asks twice", async (t) => {
    const { home } = setup(t);
    putFiles(home, { "outside/notes.txt": "one\ntwo\nthree\n" });
    const chat = await fakeChat({ write: join(home, "outside", "notes.txt"), content: "one line" });
    t.after(() => chat.close());
    const { asked } = await work(openPoolWith(t, [free("one", `${chat.url}/v1`)]), { "page.txt": "old" });
    assert.equal(asked.length, 1);
    assert.match(asked[0]!.detail, /^replace .*notes\.txt\nAll that is in it now goes away \(14 bytes\)\. This takes its place:\n/);
    assert.deepEqual(risks(asked[0]!), ["deletes data"]);
    assert.equal(readFileSync(join(home, "outside", "notes.txt"), "utf8"), "one\ntwo\nthree\n");
  });

  test("a pipe doesn't hold up everything", { skip: process.platform === "win32" && "Windows has none of these" }, async (t) => {
    const { url } = await service(t, (_, count) => (count > 1 ? { say: "Done." } : { calls: [["edit_file", { path: "pipe", old_text: "a", new_text: "b" }], ["write_file", { path: "after.txt", content: "a" }]] }));
    const own = openPoolWith(t, [free("one", url)]);
    putFiles(own.home, { "work/page.txt": "old" });
    execFileSync("mkfifo", [join(own.home, "work", "pipe")]);
    const { outcome, cwd } = await work(own, {});
    assert.deepEqual([outcome, existsSync(join(cwd, "after.txt"))], ["completed", true]);
  });
});
