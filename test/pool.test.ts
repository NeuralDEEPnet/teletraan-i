import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, test } from "node:test";
import { NoAnswer } from "../src/pool/ask.ts";
import { shorten } from "../src/pool/fit.ts";
import { Pool, PoolEmpty } from "../src/pool/pool.ts";
import { clearedUp, rescued } from "../src/pool/rescue.ts";
import { judge, lengthOf, midnight } from "../src/pool/rest.ts";
import { fitting, isNear, knownSources, ranked, withMarks, type Source } from "../src/pool/sources.ts";
import { openSwitchboard } from "../src/pool/switchboard.ts";
import { fromPatch, itemsFor, messagesFor, toolsFor, toPatch, type Message, type Tool } from "../src/pool/translate.ts";
import { adviceOn, describePool } from "../src/pool/words.ts";
import { fakeChat } from "./fake-models.ts";
import { free, memoryKeys, openPoolWith, question, said, service, work, type Reply } from "./fake-services.ts";
import { putFiles, setup } from "./setup.ts";

describe("free pool: who takes a job", { concurrency: true, timeout: 60_000 }, () => {
  test("it goes to the next AI when one is used up, says so, and leaves the first one alone until then", async (t) => {
    const until = Date.now() + 3 * 3_600_000;
    const [one, two] = [await service(t, () => ({ status: 429, headers: { "x-ratelimit-reset": String(until) }, body: { error: { message: "Too many" } } })), await service(t, () => ({ say: "Done." }))];
    const { pool, told, job } = openPoolWith(t, [free("one", one.url), free("two", two.url)]);
    const answer = pool.open(job());
    assert.equal(said(await answer(question)), "Done.");
    assert.equal(said(await answer(question)), "Done.");
    assert.deepEqual([one.asked.length, two.asked.length], [1, 2]);
    assert.deepEqual([one.asked[0]!.key, two.asked[0]!.key], ["key-of-one", "key-of-two"], "each gets its own key, and no other");
    assert.match(told.join("\n"), /^Works with one at TWO\.$/);
    // Another agent knows it too.
    await pool.open(job())(question);
    assert.equal(one.asked.length, 1);
    const [first] = await pool.view();
    assert.equal(first!.state, "resting");
    assert.ok(Math.abs(Date.parse(first!.until!) - until) < 1000);
  });

  test("in the middle of a job, it says why it changes", async (t) => {
    const one = await service(t, (_, count) => (count === 1 ? { say: "Begun." } : { status: 429, headers: { "retry-after": "7200" } }));
    const two = await service(t, () => ({ say: "Done." }));
    const { pool, told, job } = openPoolWith(t, [free("one", one.url), free("two", two.url)]);
    const answer = pool.open(job());
    await answer(question);
    await answer(question);
    assert.match(told[1]!, /^one at ONE is used up until .+\. Goes on with one at TWO\.$/);
  });

  test("when all are used up, it says until when", async (t) => {
    const [soon, later] = [Date.now() + 3_600_000, Date.now() + 7_200_000];
    const services = await Promise.all([later, soon].map((until) => service(t, () => ({ status: 429, headers: { "x-ratelimit-reset": String(until) } }))));
    const { pool, job } = openPoolWith(t, services.map(({ url }, index) => free(`s${index}`, url)));
    await assert.rejects(pool.open(job())(question), (error: PoolEmpty) => {
      assert.ok(error instanceof PoolEmpty);
      assert.equal(error.until, soon);
      assert.match(error.message, /used up until/);
      return true;
    });
  });

  test("a short break is worth waiting for", async (t) => {
    const { url, asked } = await service(t, (_, count) => (count === 1 ? { status: 429, headers: { "retry-after": "1" } } : { say: "Done." }));
    const { pool, job } = openPoolWith(t, [free("one", url)]);
    assert.equal(said(await pool.open(job())(question)), "Done.");
    assert.equal(asked.length, 2);
  });

  test("a lost key, a broken answer and an empty one each lead to the next", async (t) => {
    const replies: Reply[] = [{ status: 401, body: { error: { message: "No such key" } } }, { say: "Half of", breaks: true }, {}];
    const services = await Promise.all(replies.map((reply) => service(t, () => reply)));
    const last = await service(t, () => ({ say: "Done." }));
    const { pool, told, job } = openPoolWith(t, [...services.map(({ url }, index) => free(`s${index}`, url)), free("last", last.url)]);
    assert.equal(said(await pool.open(job())(question)), "Done.");
    assert.deepEqual(services.map(({ asked }) => asked.length), [1, 1, 1]);
    assert.match(told[0]!, /^S0 no longer takes your key\. .*\/pool add s0$/);
    assert.equal((await pool.view())[0]!.state, "key refused");
  });

  test("one that takes nothing but the plainest question gets that", async (t) => {
    const { url, asked } = await service(t, ({ messages }, count) => (count === 1 ? { call: ["exec_command", { cmd: "ls" }], more: { reasoning_content: "Let me think" } } : JSON.stringify(messages).includes("reasoning_content") ? { status: 400, body: { error: { message: "Unknown field reasoning_content" } } } : { say: "Done." }));
    const { pool, job } = openPoolWith(t, [free("one", url)]);
    const answer = pool.open(job());
    const { items } = await answer(question);
    const next = { ...question, input: [...question.input, ...items, { type: "function_call_output", call_id: items.at(-1)!.call_id, output: "page.txt" }] };
    assert.equal(said(await answer(next)), "Done.");
    assert.deepEqual(asked.map(({ body }) => JSON.stringify(body).includes("Let me think")), [false, true, false]);
  });

  test("what costs money or is only for a trial never gets a job unless the person names it", async (t) => {
    const [cheap, dear] = [await service(t, () => ({ status: 429, headers: { "retry-after": "7200" } })), await service(t, () => ({ say: "Done." }))];
    const { pool, job } = openPoolWith(t, [free("cheap", cheap.url), free("dear", dear.url, { kind: "named", about: "It costs money." })]);
    await assert.rejects(pool.open(job())(question), PoolEmpty);
    assert.equal(dear.asked.length, 0);
    await assert.rejects(pool.putFirst("dear"), /only goes to DEAR if you name it/);
    assert.equal(said(await pool.open(job({ wish: "dear" }))(question)), "Done.");
    assert.equal(said(await pool.open(job({ wish: "dear/one" }))(question)), "Done.");
    await assert.rejects(pool.open(job({ wish: "dear/other" }))(question), /DEAR has no other now/);
  });

  test("nothing that may learn gets anything before the person said yes, once for each project", async (t) => {
    const { url, asked } = await service(t, () => ({ say: "Done." }));
    const learner = free("one", url, { learns: "asks", models: async () => [{ id: "one", room: 64_000, learns: true }] });
    let questions = 0;
    const answers = (allow: boolean) => ({ agree: async () => (questions++, allow) });
    const { pool, job, folder } = openPoolWith(t, [learner]);
    for (const _ of [1, 2]) await assert.rejects(pool.open(job(answers(false)))(question), /You didn't want AIs from ONE that may learn/);
    assert.deepEqual([asked.length, questions], [0, 1], "a no counts as well, until Teletraan I is started again");
    const again = new Pool({ folder, keys: memoryKeys({ one: "key-of-one" }), sources: [learner] });
    await Promise.all([1, 2].map(() => again.open(job(answers(true)))(question)));
    await again.open(job(answers(false)))(question);
    assert.deepEqual([asked.length, questions], [3, 2], "agents that ask at the same time share one question");
    await assert.rejects(again.open(job({ ...answers(false), project: "/code/other" }))(question), PoolEmpty);
    assert.equal(questions, 3);
    await again.remove("one");
    assert.deepEqual(JSON.parse(readFileSync(join(folder, "pool.json"), "utf8")).mayLearn, { "/code/shop": [] }, "whoever connects it again is asked again");
  });

  test("an agent that is stopped during that question leaves it open for the next one", async (t) => {
    const { url } = await service(t, () => ({ say: "Done." }));
    const { pool, job } = openPoolWith(t, [free("one", url, { models: async () => [{ id: "one", room: 64_000, learns: true }] })]);
    const stop = new AbortController();
    let ask = () => {};
    const isAsked = new Promise<void>((resolve) => (ask = resolve));
    const first = pool.open(job({ signal: stop.signal, agree: () => (ask(), new Promise((answer) => stop.signal.addEventListener("abort", () => answer(false)))) }))(question);
    await isAsked;
    const second = pool.open(job({ agree: async () => true }))(question);
    setTimeout(() => stop.abort(), 50);
    await assert.rejects(first, { name: "AbortError" });
    assert.equal(said(await second), "Done.");
  });

  test("an AI that doesn't learn comes before one that may, whatever comes first", async (t) => {
    const [learner, other] = [await service(t, () => ({ say: "Learned." })), await service(t, () => ({ say: "Done." }))];
    const { pool, job } = openPoolWith(t, [free("learner", learner.url, { models: async () => [{ id: "one", room: 64_000, learns: true }] }), free("other", other.url)]);
    await pool.putFirst("learner");
    assert.equal(said(await pool.open(job())(question)), "Done.");
    assert.equal(learner.asked.length, 0);
  });

  test("a conversation that is too long for one loses old answers of tools, and nothing else", async (t) => {
    const { url, asked } = await service(t, () => ({ say: "Done." }));
    const { pool, job } = openPoolWith(t, [free("one", url, { most: 8000 })]);
    const steps = [0, 1, 2, 3, 4].flatMap((step) => [
      { type: "function_call", call_id: `c${step}`, name: "exec_command", arguments: "{}" },
      { type: "function_call_output", call_id: `c${step}`, output: `${step}`.repeat(6000) },
    ]);
    await pool.open(job())({ ...question, input: [...question.input, ...steps] });
    const { messages } = asked[0]!.body;
    assert.equal(messages[0].content, "Do it");
    const lengths = messages.filter(({ role }: Message) => role === "tool").map(({ content }: { content: string }) => content.length);
    assert.equal(lengths.length, 5);
    assert.ok(lengths[0] < 400 && lengths[4] === 6000, lengths.join(" "));
  });

  test("stop ends a question at once", async (t) => {
    const stop = new AbortController();
    const { url } = await service(t, () => (stop.abort(), { status: 429, headers: { "retry-after": "60" } }));
    const { pool, job } = openPoolWith(t, [free("one", url)]);
    await assert.rejects(pool.open(job({ signal: stop.signal }))(question), { name: "AbortError" });
  });
});

describe("free pool: what the person sets up", { concurrency: true, timeout: 60_000 }, () => {
  test("a key goes to the keychain and to its own service, and into no file", async (t) => {
    const { url } = await service(t, () => ({ say: "Hi." }));
    const { home } = setup(t);
    const folder = join(home, ".teletraan");
    const keys = memoryKeys();
    let seen: string | undefined;
    const source = free("one", url, { models: async ({ key }) => ((seen = key), [{ id: "one", room: 64_000 }]) });
    const pool = new Pool({ folder, keys, sources: [source] });
    assert.deepEqual(await pool.names(), []);
    await assert.rejects(pool.add("one"), /needs a key/);
    for (const key of ["short", "a key with spaces", 'evil"key$(rm)', "line\nbreak-in-it"]) await assert.rejects(pool.add("one", { key }), /doesn't look like a key/);
    await pool.add("one", { key: "sk-test-123456" });
    assert.deepEqual([seen, keys.kept.one], ["sk-test-123456", "sk-test-123456"]);
    assert.ok(!readFileSync(join(folder, "pool.json"), "utf8").includes("sk-test"));
    if (process.platform !== "win32") assert.equal(statSync(folder).mode & 0o077, 0);
    assert.deepEqual(await pool.names(), ["ONE"]);
    await pool.remove("one");
    assert.deepEqual([keys.kept, await pool.names()], [{}, []]);
  });

  test("a key that doesn't work is not kept", async (t) => {
    const { home } = setup(t);
    const folder = join(home, ".teletraan");
    const keys = memoryKeys();
    const source = free("one", "https://example.com", { models: async () => { throw new NoAnswer(401, {}, '{"error":{"message":"No such key"}}'); } });
    await assert.rejects(new Pool({ folder, keys, sources: [source] }).add("one", { key: "sk-test-123456" }), /ONE doesn't take this key: No such key/);
    assert.deepEqual([keys.kept, existsSync(join(folder, "pool.json"))], [{}, false]);
  });

  test("any service can join by its address, and one on the internet only gets a job by name", async (t) => {
    const { url } = await service(t, () => ({ say: "Hi." }));
    const { pool } = openPoolWith(t, []);
    await pool.add("attic", { url });
    assert.deepEqual(await pool.names(), ["attic"]);
    assert.equal((await pool.about("attic")).kind, "here");
    for (const [id, address, why] of [["cloud", "http://api.example.com/v1", /not safe/], ["x y", url, /short name/], ["cloud", "ftp://example.com", /not an address/], ["cloud", "https://me:secret@example.com/v1", /not an address/]] as const) {
      await assert.rejects(pool.add(id, { url: address }), why);
    }
    assert.deepEqual([isNear("http://192.168.1.5:8000/v1"), isNear("http://localhost:1/v1"), isNear("https://10.example.com/v1"), isNear("https://api.example.com/v1"), isNear("http://[fd00::1]:80/v1"), isNear("http://[2a00::1]/v1")], [true, true, false, false, true, false]);
  });

  test("a server at home is found by the beginning of its address, whatever it speaks, also with a key", async (t) => {
    /** What this server has, by address. */
    let there: Record<string, object> = {};
    let isLoading = false;
    const server = createServer((request, response) => {
      request.resume();
      const isAllowed = request.headers.authorization === "Bearer sk-home";
      const found = there[request.url!];
      if (isLoading && request.url === "/v1/models") return void response.writeHead(503).end(JSON.stringify({ error: "Loading model" }));
      response.writeHead(!isAllowed ? 401 : found ? 200 : 404).end(JSON.stringify(isAllowed && found ? found : { error: "No" }));
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    t.after(() => server.close());
    const home = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { pool, folder } = openPoolWith(t, []);
    const tags = { models: [{ name: "qwen3.5:4b", capabilities: ["tools"] }] };
    const list = { data: [{ id: "one" }] };
    for (const [what, given, has, url, isOllama] of [
      ["Ollama", "", { "/api/tags": tags, "/api/ps": { models: [] }, "/v1/models": list }, "", true],
      // Under this address, it would cut long questions without a word.
      ["Ollama by the address for others", "/v1", { "/api/tags": tags, "/api/ps": { models: [] }, "/v1/models": list }, "", true],
      ["one at its first page", "", { "/models": list }, "", false],
      ["one in a folder", "/engines/x/", { "/engines/x/models": list }, "/engines/x", false],
      ["one without the end of its address", "", { "/v1/models": list }, "/v1", false],
      // It has one list for both, but doesn't speak as Ollama does.
      ["llama.cpp", "", { "/api/tags": { ...tags, ...list }, "/models": list, "/v1/models": list }, "", false],
    ] as const) {
      there = has;
      await pool.add("attic", { url: `${home}${given}`, key: "sk-home" });
      const { attic } = JSON.parse(readFileSync(join(folder, "pool.json"), "utf8")).sources;
      assert.deepEqual([attic.url, attic.isOllama], [`${home}${url}`, isOllama], what);
      assert.equal((await pool.view())[0]!.state, "ready", what);
    }
    // It is the same server, so it keeps its key.
    await pool.add("attic", { url: `${home}/v1` });
    await assert.rejects(pool.add("attic", { url: home, key: "sk-other" }), /doesn't take this key/);
    there = {};
    await assert.rejects(pool.add("attic", { url: home }), /attic doesn't answer/);
    isLoading = true;
    await assert.rejects(pool.add("attic", { url: `${home}/v1`, key: "sk-home" }), /attic doesn't answer: Loading model/);
  });

  test("the list says for each one what happens to what somebody sends", async (t) => {
    const { pool } = openPoolWith(t, []);
    const { home } = setup(t);
    const text = describePool(await new Pool({ folder: home, keys: memoryKeys(), sources: knownSources.map((source) => ({ ...source, models: async () => { throw new NoAnswer(0, {}, "off"); } })) }).view(), (text) => text);
    assert.match(text, /There is nothing in the free pool yet/);
    assert.match(text, /openrouter +Not connected\.\n.*Asks you before an AI that may learn/);
    assert.match(text, /groq +Not connected\.\n.*Doesn't learn from what you send/);
    assert.match(text, /only if you name it[^]*google/);
    assert.deepEqual(await pool.view(), []);
  });

  test("damaged settings are not overwritten", async (t) => {
    const { pool, folder } = openPoolWith(t, []);
    putFiles(folder, { "pool.json": "{ broken" });
    await assert.rejects(pool.add("attic", { url: "http://127.0.0.1:1/v1" }), /Mend that file/);
    assert.equal(readFileSync(join(folder, "pool.json"), "utf8"), "{ broken");
  });

  test("every service that we name has what a person must know", () => {
    for (const { id, kind, url, about, terms, keyPage, gives, learns } of knownSources) {
      if (kind === "here") assert.ok(new URL(url).hostname === "127.0.0.1" && learns === "no", id);
      else assert.ok(url.startsWith("https://") && keyPage?.startsWith("https://") && about, id);
      if (kind === "free") assert.ok(gives && terms?.startsWith("https://"), id);
      if (kind === "free") assert.notEqual(learns, "maybe", `${id} would learn without a question`);
    }
  });
});

describe("free pool: why an AI says no", () => {
  const now = Date.UTC(2026, 11, 24, 10, 0, 0);
  const no = (status: number, body = "", headers = {}, source = "x", tries = 0) => judge(new NoAnswer(status, headers, body), source, tries, now);

  test("each service says it in its own way", () => {
    assert.deepEqual(no(429, "", { "retry-after": "30" }), { kind: "used up", until: now + 30_000, isAll: false });
    assert.deepEqual(no(429, '{"error":{"message":"Rate limit exceeded: free-models-per-day","metadata":{}}}', { "x-ratelimit-reset": String(now + 3_600_000) }, "openrouter"), { kind: "used up", until: now + 3_600_000, isAll: true });
    assert.equal((no(429, '{"error":{"message":"Provider returned error","metadata":{"provider_name":"X"}}}', {}, "openrouter") as any).isAll, false, "somebody behind it is busy");
    assert.deepEqual(no(429, '{"errors":[{"code":3036,"message":"used up daily free allocation"}]}', {}, "cloudflare"), { kind: "used up", until: Date.UTC(2026, 11, 25, 0, 1, 0), isAll: true });
    assert.equal(no(429, '{"errors":[{"code":3040}]}', {}, "cloudflare").kind, "trouble");
    assert.equal(no(413).kind, "too long");
    assert.equal(no(400, '{"error":"request (6043 tokens) exceeds the available context size (4096 tokens)"}').kind, "too long");
    assert.deepEqual([401, 403, 404, 500, 0, 422].map((status) => no(status).kind), ["key", "gone", "gone", "trouble", "trouble", "odd"]);
  });

  test("without a time, each rest is longer than the last, and none is endless", () => {
    const rests = [0, 1, 2, 9].map((tries) => (no(429, "", {}, "x", tries) as any).until - now);
    assert.deepEqual(rests, [60_000, 120_000, 240_000, 3_600_000]);
    assert.ok((no(429, "", { "retry-after": "99999999" }) as any).until - now <= 25 * 3_600_000);
  });

  test("it reads lengths of time, and knows midnight elsewhere", () => {
    assert.deepEqual(["7.66s", "2m59.56s", "1h2m", "120ms", "soon"].map(lengthOf), [7660, 179_560, 3_720_000, 120, undefined]);
    assert.equal(midnight("America/Los_Angeles", now), Date.UTC(2026, 11, 25, 8, 1, 0));
  });
});

describe("free pool: between Codex and other AIs", () => {
  const files: Record<string, string> = { "a.txt": "one\ntwo\nthree\n", "win.txt": "one\r\ntwo\r\n" };
  const read = (path: string) => files[path];
  const patch = (name: string, given: object) => toPatch(name, JSON.stringify(given), read);

  test("a change to a file becomes a patch, and comes back as the same change", () => {
    const edit = patch("edit_file", { path: "a.txt", old_text: "wo", new_text: "ea" });
    assert.equal(edit, "*** Begin Patch\n*** Update File: a.txt\n@@\n-two\n+tea\n*** End Patch");
    assert.deepEqual(fromPatch(edit), { name: "edit_file", given: JSON.stringify({ path: "a.txt", old_text: "two", new_text: "tea" }) });
    assert.match(patch("edit_file", { path: "win.txt", old_text: "one\ntwo", new_text: "1" }), /-one\n-two\n\+1\n/);
    const fresh = patch("write_file", { path: "b.txt", content: "+ plus\n\n*** stars\n" });
    assert.equal(fresh, "*** Begin Patch\n*** Add File: b.txt\n++ plus\n+\n+*** stars\n*** End Patch");
    assert.deepEqual(fromPatch(fresh), { name: "write_file", given: JSON.stringify({ path: "b.txt", content: "+ plus\n\n*** stars\n" }) });
  });

  test("a change that can't be made never becomes a patch, and the AI reads why", () => {
    const wrong: [object, RegExp][] = [
      [{ path: "a.txt", old_text: "four", new_text: "" }, /not in a\.txt/], [{ path: "a.txt", old_text: "o", new_text: "" }, /2 times/], [{ path: "c.txt", old_text: "o", new_text: "" }, /no file/],
      [{ old_text: "o", new_text: "" }, /path is missing/], [{ path: "a\n*** Delete File: b", old_text: "o", new_text: "" }, /path is missing/],
    ];
    for (const [given, why] of wrong) {
      const made = patch("edit_file", given);
      assert.ok(!made.startsWith("***"));
      assert.match(fromPatch(made).problem!, why);
      const messages = messagesFor([{ type: "custom_tool_call", call_id: "a", name: "apply_patch", input: made }, { type: "custom_tool_call_output", call_id: "a", output: "invalid patch" }], { route: "x", sees: false });
      assert.match(messages[1]!.content as string, why);
    }
  });

  test("a change is made from what is in the file by then, and the AI still sees what it said", () => {
    const calls = [["edit_file", { path: "a.txt", old_text: "two", new_text: "tea" }], ["edit_file", { path: "a.txt", old_text: "tea", new_text: "$&" }]].map(([name, given]) => ({ id: "", type: "function" as const, function: { name: name as string, arguments: JSON.stringify(given) } }));
    const asked = new Map();
    let file = "one\r\ntwo\r\n";
    const items: any[] = [];
    for (const step of itemsFor({ text: "", own: {}, calls }, "x", { read: () => file, asked })) {
      assert.equal(step.length, 1);
      items.push(...step, { type: "custom_tool_call_output", call_id: step[0]!.call_id, output: "Done" });
      file = file.replace("two", "tea");
    }
    assert.deepEqual(messagesFor(items, { route: "x", sees: false, asked }).map(({ role }) => role), ["assistant", "tool", "tool"], "it said both at once");
    assert.deepEqual(items.flatMap(({ input }) => input ?? []), [["two", "tea"], ["tea", "$&"]].map(([old, fresh]) => `*** Begin Patch\n*** Update File: a.txt\n@@\n-${old}\n+${fresh}\n*** End Patch`));
    const [said] = messagesFor(items, { route: "x", sees: false, asked });
    assert.deepEqual(said!.tool_calls!.map((call) => call.function), calls.map((call) => call.function));
  });

  test("each call gets its answer, also one that was stopped, and only the beginning is an order", () => {
    const messages = messagesFor([
      { type: "message", role: "developer", content: [{ type: "input_text", text: "Rules" }] }, { type: "message", role: "user", content: [{ type: "input_text", text: "Go" }] },
      { type: "function_call", call_id: "a", name: "f", arguments: "{}" }, { type: "function_call", call_id: "b", name: "f", arguments: "{}" }, { type: "function_call_output", call_id: "a", output: "A" },
      { type: "message", role: "developer", content: [{ type: "input_text", text: "Later" }] },
    ], { route: "x", sees: false });
    assert.deepEqual(messages.map(({ role }) => role), ["system", "user", "assistant", "tool", "tool", "user"]);
    assert.equal(messages[2]!.tool_calls!.length, 2);
    assert.deepEqual(messages.slice(3, 5).map(({ tool_call_id }) => tool_call_id), messages[2]!.tool_calls!.map(({ id }) => id));
  });

  test("a picture reaches only an AI that can see", () => {
    const input = [{ type: "function_call", call_id: "a", name: "look", arguments: "{}" }, { type: "function_call_output", call_id: "a", output: [{ type: "input_text", text: "A square." }, { type: "input_image", image_url: "data:image/png;base64,AA" }] }];
    assert.match(JSON.stringify(messagesFor(input, { route: "x", sees: true })), /"image_url":\{"url":"data:image\/png;base64,AA"\}/);
    const blind = JSON.stringify(messagesFor(input, { route: "x", sees: false }));
    assert.ok(!blind.includes("base64") && blind.includes("which you can't see"));
  });

  test("an AI gets its own thoughts back while it works on one thing, and nobody else does", () => {
    const call = { id: "1", type: "function" as const, function: { name: "f", arguments: "{}" }, extra_content: { google: { thought_signature: "S" } } };
    const items = [...itemsFor({ text: "", calls: [call], own: { reasoning_content: "Let me think" } }, "one/a", { read })].flat();
    const input = [{ type: "message", role: "user", content: "Go" }, ...items, { type: "function_call_output", call_id: items[1]!.call_id, output: "ok" }];
    const [, own] = messagesFor(input, { route: "one/a", sees: false });
    assert.deepEqual([own!.reasoning_content, (own!.tool_calls![0]!.extra_content as any).google.thought_signature], ["Let me think", "S"]);
    assert.ok(!/Let me think|thought_signature/.test(JSON.stringify(messagesFor(input, { route: "two/b", sees: false }))));
    assert.ok(!/Let me think/.test(JSON.stringify(messagesFor([...input, { type: "message", role: "user", content: "Next" }], { route: "one/a", sees: false }))));
    assert.match(JSON.stringify(withMarks(messagesFor(input, { route: "two/b", sees: false }))), /skip_thought_signature_validator/);
    // Of two calls, the second one never came to its turn, because the person said something. The next answer has nothing of its own.
    const [first] = itemsFor({ text: "", calls: [call, { ...call, extra_content: { google: { thought_signature: "Never" } } }], own: {} }, "one/a", { read });
    const [then] = itemsFor({ text: "", calls: [{ id: "2", type: "function", function: { name: "f", arguments: "{}" } }], own: {} }, "one/a", { read });
    assert.ok(!/Never/.test(JSON.stringify(messagesFor([...first!, { type: "function_call_output", call_id: first!.at(-1)!.call_id, output: "ok" }, ...then!], { route: "one/a", sees: false }))));
  });

  const tool: Tool = { type: "function", function: { name: "exec_command", description: "", parameters: { type: "object", properties: { cmd: { type: "string" }, wait: { type: "number" } } } } };
  test("a call that ended up in the text is still a call", () => {
    const find = (text: string) => rescued({ text, calls: [], own: {} }, [tool]);
    for (const text of ['Look.\n<tool_call>\n{"name": "exec_command", "arguments": {"cmd": "ls"}}\n</tool_call>', 'Look.[TOOL_CALLS]exec_command{"cmd": "ls"}', 'Look.[TOOL_CALLS] [{"name": "exec_command", "arguments": {"cmd": "ls"}}]', 'Look.[TOOL_CALLS]exec_command[ARGS]{"cmd":"ls"}']) {
      const { text: words, calls } = find(text)!;
      assert.deepEqual([words, calls.map(({ function: { name, arguments: given } }) => [name, JSON.parse(given)])], ["Look.", [["exec_command", { cmd: "ls" }]]], text);
    }
    // How Qwen and MiMo write one, whose models fit most computers.
    const tags = "<tool_call>\n<function=exec_command>\n<parameter=cmd>\necho 1 > a.txt\n</parameter>\n<parameter=wait>\n500\n</parameter>\n</function>\n</tool_call>";
    assert.deepEqual(JSON.parse(find(tags)!.calls[0]!.function.arguments), { cmd: "echo 1 > a.txt", wait: 500 });
    assert.equal(find(tags.slice(0, -60)), undefined, "its end is missing");
    // GLM, Mistral and Llama have their own ways.
    const others = ["<tool_call>exec_command\n<arg_key>cmd</arg_key>\n<arg_value>ls</arg_value>\n<arg_key>wait</arg_key>\n<arg_value>5</arg_value>\n</tool_call>", '[TOOL_CALLS]exec_command[CALL_ID]abc123def[ARGS]{"cmd": "ls", "wait": 5}', '<function=exec_command>{"cmd": "ls", "wait": 5}</function>'];
    for (const text of others) assert.deepEqual(find(text)?.calls.map(({ function: { arguments: given } }) => JSON.parse(given)), [{ cmd: "ls", wait: 5 }], text);
    for (const text of [others[0]!.replace("</arg_value>\n<arg_key>", ""), others[2]!.replace("5}", "")]) assert.equal(find(text), undefined, text);
    const call = '<tool_call>\n{"name": "exec_command", "arguments": {"cmd": "ls"}}\n</tool_call>';
    for (const text of [`${call}\nThen I will read it.`, `${call}\n<tool_response>\na.txt\n</tool_response>`, `\`\`\`xml\n${call}\n\`\`\``, call.replace("{", "```json\n{").replace("}}", "}}\n```")]) assert.deepEqual([find(text)?.calls.length, find(text)?.isUnsure], [1, undefined], text);
    const block = `\`\`\`xml\n${call}\n\`\`\``;
    const inLine = call.replaceAll("\n", "");
    for (const text of [
      `Look.\n${block}`, `${block}\nThat is what it reads now.`, `Like this: \`\`\`${inLine}\`\`\``, `Write \`${inLine}\` there.`, `\`\`\`\`md\n${block}\n\`\`\`\``, `So:\n> \`\`\`xml\n> ${inLine}\n> \`\`\``,
      `So:\n\`\`\`\`md\nUse it:\n${block}\n\`\`\`\``, `First I look:\n\`\`\`bash\nls\n\`\`\`${inLine}`, `Put it between \`\`\` marks:\n${block}\nIt finds those.`, `Write \`${tags.replaceAll("\n", "")}\`.`, `${block}\nor\n${block}`,
    ]) assert.deepEqual([find(text)?.isUnsure, find(text)?.calls, find(text)?.text], [true, [], text], text);
    // One that is surely real doesn't have to wait for the other.
    assert.deepEqual([find(`${tags}\nLater:\n${block}`)].map((found) => [found?.isUnsure, found?.calls.map(({ function: { arguments: given } }) => JSON.parse(given).cmd)]), [[undefined, ["echo 1 > a.txt"]]]);
    for (const text of [`\`\`\`xml\n${call}\n${call}\n\`\`\``, `${tags.replace("echo 1", "echo '```'")}\n${call}`]) assert.deepEqual([find(text)?.isUnsure, find(text)?.calls.length], [undefined, 2], text);
    assert.equal(JSON.parse(find(`\`\`\`xml\n${tags.replace("echo 1 > a.txt", "cat > a.md <<E\n```sh\nls\n```\nE")}\n\`\`\``)!.calls[0]!.function.arguments).cmd, "cat > a.md <<E\n```sh\nls\n```\nE");
    assert.equal(find(`${call}\nand\n${call}`)?.calls.length, 2);
    assert.equal(find('<tool_call>{"name": "exec_command", "argu'), undefined, "nobody can tell what this wants");
    assert.equal(find('<tool_call>{"name": "format_disk", "arguments": {}}</tool_call>'), undefined);
    assert.deepEqual(find("All done."), { text: "All done.", calls: [], own: {} });
    // Other ways that such AIs have, or that they get wrong.
    const given = '{"cmd": "ls"}';
    const closed = "The task:\n```\nls\n```\n";
    for (const text of [
      `Look.<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>exec_command<｜tool▁sep｜>${given}<｜tool▁call▁end｜><｜tool▁calls▁end｜>`, `Look.<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>exec_command\n\`\`\`json\n${given}\n\`\`\`<｜tool▁call▁end｜><｜tool▁calls▁end｜>`,
      `Look.<function=exec_command${given}</function>`, `Look.<|tool_calls_section_begin|><|tool_call_begin|>functions.exec_command:0<|tool_call_argument_begin|>${given}<|tool_call_end|><|tool_calls_section_end|>`,
      `Look.<tool_call>{"arguments": ${given}, "name": "exec_command"}</tool_call>`, `Look.[TOOL_CALLS][{"id": "a1b2c3d4e", "type": "function", "function": {"name": "exec_command", "arguments": ${given}}}]`, `Look.<tool_call>{"function": "exec_command", "arguments": ${given}}</tool_call>`,
    ]) {
      const found = find(text);
      assert.deepEqual([found?.text.replace("<|tool_calls_section_begin|>", ""), found?.calls.map(({ function: called }) => [called.name, JSON.parse(called.arguments)])], ["Look.", [["exec_command", { cmd: "ls" }]]], text);
      assert.equal(find(closed + text)?.isUnsure, true, text);
    }
    for (const text of [`{"name": "exec_command", "arguments": ${given}}`, `\`\`\`json\n{"name": "exec_command", "parameters": ${given}}\n\`\`\``, `<|python_tag|>{"name": "exec_command", "parameters": ${given}}`]) assert.deepEqual([find(text)?.calls.length, find(text)?.text], [1, ""], text);
    // Nobody has to read all ways that there are. But nobody may take one for the end of the work either.
    for (const text of [
      `<|channel|>commentary to=functions.exec_command <|constrain|>json<|message|>${given}<|call|>`, `<minimax:tool_call>\n<invoke name="exec_command">\n<parameter name="cmd">ls</parameter>\n</invoke>\n</minimax:tool_call>`,
      `<｜DSML｜function_calls>\n<｜DSML｜invoke name="exec_command">`, `I look first: {"name": "exec_command", "arguments": ${given}}`, `${closed}<tool_call>{"name": "read_file", "arguments": {"path": "a.txt"}}</tool_call>`,
    ]) assert.equal(find(text)?.isUnsure, true, text);
    for (const text of ["I ran exec_command, and all tests pass.", '```json\n{"name": "shop", "version": "1.0.0"}\n```', '{"name": "shop", "arguments": []}', 'It has <input name="cmd"> now.', "[1, 2]", "{}"]) assert.deepEqual(find(text), { text, calls: [], own: {} }, text);
    // What it only thinks of can also be what it decides against.
    assert.deepEqual(find(`<think>I could: ${call}. But no.</think>\nAll done.`)?.calls, []);
    assert.equal(find(`<think>I could: ${call}. But no.</think>\nAll done.`)?.isUnsure, undefined);
    assert.equal(find(`<think>Hm.</think>\n${call}`)?.calls.length, 1);
    for (const text of [`<think>I run it: ${call}</think>\n`, `I could: ${call}. But no.</think>\nAll done.`, call.replace("ls", "echo '</think>' > a.txt")]) assert.equal(find(text)?.isUnsure, true, text);
    assert.equal(find(`<think>Hm.</think>${call.replace("ls", "echo '<think>' > a.txt")}`)?.calls.length, 1);
  });

  test("whether an AI meant its example is only taken from a clear answer", () => {
    const block = '```xml\n<tool_call>{"name": "exec_command", "arguments": {"cmd": "ls"}}</tool_call>\n```';
    const bare = block.replaceAll("```", "");
    const unsure = { text: `Now I look.\n${block}`, calls: [], own: {} };
    const decide = (text: string) => clearedUp(unsure, { text, calls: [], own: {} }, [tool]);
    for (const text of [
      "example", "Example.", "**example**", "No.", "Yes. Example.", "This was an example of the format.", "No, it was only an example.", "The tool call was only an example.", "It was meant as an example, not as a call.", "No, I did not mean to run it. It was only an example.",
      `It was only an example:\n${block}`, `${block}\nThis was just an example.`, `It was just an example:\n${bare}`, `No, I did not mean to run it:\n${block}`, "<think>\nDid I mean it? No.\n</think>\n\nexample", "It wants to know what I meant.\n</think>\n\nexample",
    ]) assert.deepEqual(decide(text), unsure, text);
    for (const text of ["I meant it as an example of the format, nothing to run:", "It was only for illustration, please don't run it:", "I only gave an example of the format:", "It was purely an example:", "It was simply an example:", "No, I didn't want that to run."]) assert.deepEqual(decide(`${text}\n${block}`), unsure, text);
    for (const text of ["No, it was not meant as an example. I make the call again:", "No, I didn't mean it as an example. Here is the real call:", "No, this was not meant to be an example. I want to run it:", "That was never meant to be just an example.", "Sorry, here is the real one:", "I didn't write it right. Again:"]) assert.equal(decide(`${text}\n${block}`)?.calls.length, 1, text);
    for (const text of ["That was only to show the format:", "I didn't mean to run that:", "Please don't run this:", "No, that was a mistake. Here is the real call:", "No, it was a real call. Let me make it again:", "There is nothing to run."]) assert.equal(decide(`${text}\n${block}`), undefined, `${text} Nobody can tell, so it is asked again`);
    for (const text of [block, bare, `Yes, I meant to run it.\n${block}\nNow it runs.`, `Examples are built now.\n${bare}`, `Example files are missing, so I create them:\n${bare}`, `Yes. Example call again:\n${block}`, `It is an example page, so I make it:\n${bare}`, `That was not an example:\n${block}`]) {
      assert.deepEqual([decide(text)?.text, decide(text)?.calls.length], ["Now I look.", 1], text);
    }
    for (const text of ["cat src/example.ts", "example.sh", "npm run example-app", "No, that was not an example. I meant to run it.", "<think>Was it an example? No, I meant it.</think>", "Yes.", `No.\n${bare}`]) assert.equal(decide(text), undefined, text);
  });

  test("a command only leaves the sandbox with a reason", () => {
    const ask = (given: object) => JSON.parse([...itemsFor({ text: "", own: {}, calls: [{ id: "", type: "function", function: { name: "exec_command", arguments: JSON.stringify(given) } }] }, "x", { read })].flat()[0]!.arguments as string);
    assert.deepEqual(ask({ cmd: "ls", sandbox_permissions: "require_escalated" }), { cmd: "ls" });
    assert.deepEqual(ask({ cmd: "ls", sandbox_permissions: "require_escalated", justification: "Needs the network" }), { cmd: "ls", sandbox_permissions: "require_escalated", justification: "Needs the network" });
  });

  test("tools are the same for every AI, without what some refuse", () => {
    const tools = toolsFor([{ type: "custom", name: "apply_patch" }, { type: "function", name: "view_image", parameters: {} }, { type: "web_search" }, { type: "function", name: "remember", description: "Notes", parameters: { $schema: "x", type: "object", additionalProperties: false, properties: { additionalProperties: { type: "string" } } } }], false);
    assert.deepEqual(tools.map(({ function: { name } }) => name), ["write_file", "edit_file", "remember"]);
    assert.deepEqual(tools[2]!.function.parameters, { type: "object", properties: { additionalProperties: { type: "string" } } });
  });

  test("better models come first, and those that may learn come last", () => {
    const models = ["qwen3.5:4b", "tiny", "qwen3.8:27b", "mimo-v2.6:9b"].map((id) => ({ id, room: 1 }));
    assert.deepEqual(ranked([{ id: "qwen9", room: 1, learns: true }, ...models], [/^qwen3\.8/, /^mimo/, /^qwen/]).map(({ id }) => id), ["qwen3.8:27b", "mimo-v2.6:9b", "qwen3.5:4b", "tiny", "qwen9"]);
  });

  test("LM Studio loads a model once, with enough room for an agent", async (t) => {
    const loads: any[] = [];
    let loaded: object[] = [];
    const models = () => [{ type: "llm", key: "qwen/qwen3.5-4b", max_context_length: 262_144, loaded_instances: loaded, capabilities: { trained_for_tool_use: true } }, { type: "embedding", key: "nomic" }];
    const server = createServer(async (request, response) => {
      let text = "";
      for await (const piece of request) text += piece;
      if (request.url === "/api/v1/models") return void response.end(JSON.stringify({ models: models() }));
      if (request.url === "/api/v1/models/load") {
        loads.push(JSON.parse(text));
        await new Promise((done) => setTimeout(done, 100));
        loaded = [{ id: "qwen/qwen3.5-4b", config: { context_length: loads[0].context_length } }];
        return void response.end("{}");
      }
      response.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] })}\n\n`);
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    t.after(() => (server.closeAllConnections(), server.close()));
    const lmStudio = { ...knownSources.find(({ id }) => id === "lmstudio")!, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
    const { pool, job } = openPoolWith(t, [lmStudio]);
    const answers = await Promise.all([1, 2].map(() => pool.open(job())(question)));
    assert.deepEqual(answers.map(said), ["Done.", "Done."]);
    assert.equal(loads.length, 1);
    assert.equal(loads[0].model, "qwen/qwen3.5-4b");
    assert.ok(loads[0].context_length >= 16_384);
    // The person can have loaded it for a short chat.
    loaded = [{ id: "qwen/qwen3.5-4b", config: { context_length: 4096 } }];
    await assert.rejects(openPoolWith(t, [lmStudio]).pool.open(job())(question), /can only hold 4,096 tokens now/);
    assert.equal(loads.length, 1);
  });

  test("somebody without an AI on their computer hears of one that fits it", async (t) => {
    const gigabyte = 1024 ** 3;
    assert.deepEqual([4, 8, 16, 64].map((memory) => fitting(memory * gigabyte)?.model), [undefined, "qwen3.5:4b", "mimo-v2.6:9b", "qwen3.8:27b"]);
    const nobody: Source = { ...free("ollama", "http://127.0.0.1:9/v1"), kind: "here", models: async () => assert.fail("not there") };
    const { pool } = openPoolWith(t, [nobody]);
    const views = await pool.view();
    assert.match(adviceOn(views, 16 * gigabyte)!, /ollama\.com\/download.*ollama pull mimo-v2\.6:9b\. That downloads 7 GB/);
    assert.equal(adviceOn(views, 4 * gigabyte), undefined, "nothing fits a very small computer");
    const { pool: other } = openPoolWith(t, [{ ...nobody, models: async () => [] }]);
    assert.equal(adviceOn(await other.view(), 16 * gigabyte), undefined);
  });

  test("an agent sums up its work in time, also when a smaller AI takes over", { timeout: 60_000 }, async (t) => {
    // It writes files, and nothing of that can be left out.
    let count = 0;
    const { url, asked } = await service(t, ({ tools }) => (!tools ? { say: "SUMMED-UP" } : ++count > 24 ? { say: "All done." } : { call: ["write_file", { path: `${count}.txt`, content: `line ${count} `.repeat(500) }] }));
    const big = await service(t, () => ({ status: 429, headers: { "retry-after": "7200" } }));
    const { outcome, last: end, cwd } = await work(openPoolWith(t, [free("big", big.url, { models: async () => [{ id: "one", room: 100_000 }] }), free("small", url, { models: async () => [{ id: "one", room: 16_384 }] })]), { "page.txt": "old" }, { prompt: "TASK-WORD" });
    assert.equal(outcome, "completed", end);
    assert.ok(existsSync(join(cwd, "24.txt")));
    const last = JSON.stringify(asked.at(-1)!.body.messages);
    assert.ok(last.includes("TASK-WORD") && last.includes("SUMMED-UP"), last.slice(0, 2000));
    assert.ok(asked.every(({ body }) => JSON.stringify(body).length < 16_384 * 3.4));
  });

  test("what still doesn't fit is not cut in the middle", () => {
    assert.equal(shorten([{ role: "user", content: "x".repeat(50_000) }], 1000, new Set()), undefined);
  });
});

test("free pool: an agent asks the person before anything goes to an AI that may learn from it", { timeout: 60_000 }, async (t) => {
  const chat = await fakeChat({ write: "new.txt", content: "hi" });
  t.after(() => chat.close());
  const own = openPoolWith(t, [free("one", `${chat.url}/v1`, { models: async () => [{ id: "one", room: 64_000, learns: true }] })]);
  putFiles(own.home, { "notes/other-client.txt": "secret" });
  const agent = async (project: string, allow: boolean) => {
    const { asked, cwd, ...rest } = await work(own, { "page.txt": "old" }, { project, allow });
    return { ...rest, asked: asked.map(({ action, detail }) => `${action}: ${detail}`), reasons: asked.map(({ reason }) => reason), hasWorked: existsSync(join(cwd, "new.txt")) };
  };
  const refused = await agent("first", false);
  assert.deepEqual([refused.outcome, refused.hasWorked, chat.requests.length], ["failed", false, 0]);
  assert.deepEqual(refused.asked, ["AI that may learn from this project: Use AIs from ONE that may learn from this project."]);
  assert.match(refused.reasons[0]!, /your task, the files that it reads, and the notes/);
  assert.match(refused.last, /You didn't want AIs from ONE that may learn from this project\./);
  const allowed = await agent("second", true);
  assert.deepEqual([allowed.outcome, allowed.asked.length, allowed.hasWorked], ["completed", 1, true], JSON.stringify(allowed.events));
  for (const request of chat.requests) assert.ok(!/environment_context|other-client|notes/.test(request), "nobody hears what else is on this computer");
});

test("free pool: only Codex can ask the switchboard, and only one thing", { timeout: 20_000 }, async () => {
  const board = await openSwitchboard(async () => ({ items: [], filled: 1 }), () => {});
  try {
    const ask = (path: string, token: string | undefined, method = "POST") => fetch(`${board.url}${path}`, { method, headers: token === undefined ? {} : { authorization: `Bearer ${token}` }, ...(method === "POST" && { body: "{}" }) }).then(({ status }) => status);
    assert.deepEqual([await ask("/responses", undefined), await ask("/responses", "wrong"), await ask("/responses", board.token.slice(1))], [401, 401, 401]);
    assert.deepEqual([await ask("/models", board.token, "GET"), await ask("/chat/completions", board.token), await ask("/responses", board.token)], [404, 404, 200]);
    assert.match(board.url, /^http:\/\/127\.0\.0\.1:/);
  } finally {
    await board.close();
  }
});
