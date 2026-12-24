import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { askChat, NoAnswer } from "../src/pool/ask.ts";
import { Pool, PoolEmpty, shorten, whereOf } from "../src/pool/pool.ts";
import { judge } from "../src/pool/rest.ts";
import { rescued } from "../src/pool/rescue.ts";
import { knownSources, ownSource } from "../src/pool/sources.ts";
import { messagesFor, type Message, type Tool } from "../src/pool/translate.ts";
import { changePool } from "../src/pool/words.ts";
import { asksFirst } from "../src/providers/codex.ts";
import { openPool } from "../src/providers/pool.ts";
import { risks } from "../src/risk.ts";
import { findExecutable } from "../src/which.ts";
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

describe("free pool: when an AI fails", { timeout: 100_000 }, () => {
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

  test("a program that starts again in the middle of a job doesn't end it", async (t) => {
    hurry(t);
    let isThere = true;
    const { url, asked } = await service(t, (_, count) => (isThere ? { say: `Step ${count}.` } : { say: "Half", breaks: true }));
    const { pool, job } = openPoolWith(t, [{ ...free("one", url), kind: "here", keyPage: undefined, models: async () => (isThere ? [{ id: "one", room: 64_000 }] : Promise.reject(new NoAnswer(0, {}, "not there"))) }]);
    const answer = pool.open(job());
    await answer(question);
    isThere = false;
    // Longer than a list on this computer counts.
    await pass(30_000);
    const second = answer(question);
    await once(() => asked.length === 2);
    isThere = true;
    assert.match(said(await second), /^Step \d\.$/);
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
    for (const text of ["It now also finds a call after `<tool_call>` when the end is missing.", "Added support for Mistral's [TOOL_CALLS] mark.", "Write `<tool_call>{\"name\": \"x\"}` there.", "So:\n```\n<tool_call>\n{\"name\": \"get_weather\", \"arguments\": {}}\n</tool_call>\n```", "So:\n```\n<tool_call>{\"name\": \"exec_command\", \"arguments\": {}}</tool_call>\n```\nThat is all."]) assert.equal(rescued({ text, calls: [], own: {} }, [tool])?.text, text);
  });

  test("a hostile answer doesn't keep us busy", async (t) => {
    const began = performance.now();
    rescued({ text: `[TOOL_CALLS]a${" ".repeat(1_000_000)}x`, calls: [], own: {} }, [tool]);
    rescued({ text: `[TOOL_CALLS]exec_command${" ".repeat(1_000_000)}x`, calls: [], own: {} }, [tool]);
    rescued({ text: "[TOOL_CALLS]{".repeat(100_000), calls: [], own: {} }, [tool]);
    const { url } = await service(t, () => ({ raw: `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 4_000_000_000, id: "a", function: { name: "exec_command", arguments: "{}" } }, { index: "x", id: "b", function: { name: "exec_command", arguments: "{}" } }] }, finish_reason: "stop" }] })}\n\n` }));
    const { calls } = await askChat({ url }, "one", [], []);
    assert.equal(calls.length, 2);
    assert.ok(performance.now() - began < 5000, `${performance.now() - began} ms`);
  });
});

describe("free pool: the files of an agent", { concurrency: true, timeout: 90_000 }, () => {
  test("every change of an answer counts for the next one, and files keep the line ends of Windows", async (t) => {
    const { url, asked } = await service(t, (_, count) => (count > 1 ? { say: "Done." } : { calls: [
      ["edit_file", { path: "a.js", old_text: "a,", new_text: "A," }], ["edit_file", { path: "./a.js", old_text: "b)", new_text: "B)" }],
      ["write_file", { path: "new.txt", content: "one\ntwo\n" }], ["edit_file", { path: "new.txt", old_text: "two", new_text: "three" }],
      ["write_file", { path: "win.bat", content: "1\r\n2\r\n5\r\n" }], ["write_file", { path: "old.txt", content: "fresh\n" }],
    ] }));
    const { outcome, cwd, last } = await work(openPoolWith(t, [free("one", url)]), { "a.js": "f(a, b);\n", "win.bat": "1\r\n2\r\n3\r\n4\r\n", "old.txt": "old\n" });
    assert.equal(outcome, "completed", last);
    const contents = ["a.js", "new.txt", "win.bat", "old.txt"].map((name) => readFileSync(join(cwd, name), "utf8"));
    // An older Windows only takes whole files, and Codex writes those with the line ends of all others.
    const end = (await asksFirst(process.env, findExecutable("codex", resolve("node_modules/.bin")))) ? "\n" : "\r\n";
    assert.deepEqual(contents, ["f(A, B);\n", "one\nthree\n", ["1", "2", "5", ""].join(end), "fresh\n"], JSON.stringify(asked.at(-1)!.body.messages));
    assert.deepEqual(asked[1]!.body.messages.find(({ tool_calls }: Message) => tool_calls).tool_calls.map(({ function: { name } }: any) => name), ["edit_file", "edit_file", "write_file", "edit_file", "write_file", "write_file"]);
  });

  test("files that are odd are changed, or the AI hears what to do", async (t) => {
    const { url, asked } = await service(t, (_, count) => (count > 1 ? { say: "Done." } : { calls: [
      ["write_file", { path: "latin.txt", content: "new\n" }], ["write_file", { path: "empty.txt", content: "" }], ["write_file", { path: "emptied.txt", content: "" }],
      ["edit_file", { path: "twice.txt", old_text: "1\n", new_text: "one" }], ["edit_file", { path: "twice.txt", old_text: "2", new_text: "two" }],
      ["edit_file", { path: "both.txt", old_text: "1", new_text: "one" }], ["write_file", { path: "both.txt", content: "1\n2\n" }],
      ["edit_file", { path: "big.csv", old_text: "id", new_text: "ID" }], ["write_file", '{"path": "half.js", "content": "/[\\ud800-\\udfff]/"}'], ["write_file", { path: "last.txt", content: "a" }],
    ] }));
    const own = openPoolWith(t, [free("one", url)]);
    putFiles(own.home, { "work/big.csv": `id\n${"x".repeat(6_000_000)}`, "work/twice.txt": "1\n2\n", "work/emptied.txt": "1\r\n", "work/both.txt": "1\r\n" });
    writeFileSync(join(own.home, "work", "latin.txt"), Buffer.from("caf\xe9\r\n", "latin1"));
    const { outcome, cwd, last } = await work(own, {});
    assert.equal(outcome, "completed", last);
    const read = (name: string) => readFileSync(join(cwd, name), "utf8");
    const answers = asked.at(-1)!.body.messages.filter(({ role }: Message) => role === "tool").map(({ content }: Message) => content);
    assert.deepEqual(["latin.txt", "empty.txt", "emptied.txt", "twice.txt", "last.txt"].map(read), ["new\n", "", "", "one\ntwo\n", "a\n"], JSON.stringify(answers));
    assert.match(read("both.txt"), /^1\r?\n2\r?\n$/);
    assert.match(answers[7], /or it is too large for this tool.*change it with a command/);
    assert.match(answers[8], /half of a character/);
    assert.ok(!existsSync(join(cwd, "half.js")));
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
