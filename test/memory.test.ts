import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { ControlRoom, type Entry } from "../src/core.ts";
import { inWords, longest, openMemory } from "../src/memory.ts";
import { puppet, putFiles, setup, until } from "./setup.ts";

describe("memory", { concurrency: 4, timeout: 60_000 }, () => {
  const open = (t: TestContext) => {
    const { repo, home, worktrees } = setup(t, { "page.txt": "old\n" });
    const folder = join(home, "memory");
    return { repo, home, worktrees, folder, memory: openMemory(folder, repo) };
  };
  const texts = (notes: { text: string }[]) => notes.map(({ text }) => text);

  test("a note counts for its project, and for all of them once the person says so", async (t) => {
    const { repo, home, folder, memory } = open(t);
    putFiles(home, { "other/page.txt": "" });
    const other = openMemory(folder, join(home, "other"));
    assert.deepEqual(await memory.read(), { here: [], everywhere: [] });

    const note = await memory.add("  Prices are\n in cents ", { isOwn: true });
    assert.equal(note.text, "Prices are in cents", "one line, whatever came in");
    await memory.add("The tests need npm run build first");
    assert.deepEqual(texts((await memory.read()).here), ["Prices are in cents", "The tests need npm run build first"]);
    assert.deepEqual((await other.read()).here, []);

    await memory.move(note.id, "everywhere");
    for (const { here, everywhere } of [await memory.read(), await other.read()]) {
      assert.deepEqual(texts(everywhere), ["Prices are in cents"]);
      assert.ok(!texts(here).includes("Prices are in cents"));
    }
    await other.move(note.id, "here");
    assert.deepEqual(texts((await other.read()).here), ["Prices are in cents"], "it moves to the project that the person is in");
    assert.deepEqual((await memory.read()).everywhere, []);
    assert.equal((await other.forget(note.id)).text, "Prices are in cents");
    await assert.rejects(other.forget(note.id), /no note called/);

    // Whichever way leads to a project, its notes are the same.
    symlinkSync(repo, join(home, "way"), "junction");
    const { here: [left] } = await openMemory(folder, join(home, "way")).read();
    assert.equal(left!.text, "The tests need npm run build first");
    assert.deepEqual(readdirSync(repo).toSorted(), [".git", "page.txt"], "nothing of ours is in there");

    // The computer went off while it moved, so it is in both places.
    putFiles(folder, { "everywhere.json": JSON.stringify([left]) });
    await memory.move(left!.id, "everywhere");
    assert.deepEqual(await memory.read(), { here: [], everywhere: [left] });
  });

  test("the same note is kept once, and one that was learned can be corrected", async (t) => {
    const { memory } = open(t);
    const first = await memory.add("The site is built with npm run build");
    assert.equal((await memory.add("the site is built with NPM run build")).id, first.id);
    const second = await memory.add("The site is built with npm run site", { insteadOf: first.id.toUpperCase() });
    assert.deepEqual((await memory.read()).here, [second]);

    const own = await memory.add("Never change the logo", { isOwn: true });
    await assert.rejects(memory.add("Change the logo", { insteadOf: own.id }), /the person's own/);
    await memory.move(second.id, "everywhere");
    await assert.rejects(memory.add("Something else", { insteadOf: second.id }), /the person's own/);
    await assert.rejects(memory.add("Something else", { insteadOf: "nope" }), /no note called nope/);
    assert.equal((await memory.read()).here.length, 1);
  });

  test("keys, novels and too many notes stay out", async (t) => {
    const { memory } = open(t);
    // Put together here, so that nobody who looks for lost keys finds one in this file.
    const refused = [
      "The password is hunter22", "Use the API key: abcd1234efgh", `Sign in with ${["sk", "ant", "api03", "0123456789abcdef"].join("-")}`, `GitHub: ${"ghp" + "_"}${"a1B2c3".repeat(6)}`,
      `Use https://${"zoe:secret1"}@example.com/repo.git`, `-----BEGIN ${"OPENSSH"} PRIVATE KEY-----`, `It is ${"AKIA"}0123456789ABCDEF`, `It is ${"9f86d081".repeat(5)}`, `It is ${"Zx9".repeat(12)}`,
    ];
    for (const text of refused) await assert.rejects(memory.add(text), /password or a key/, text);
    await assert.rejects(memory.add("x".repeat(longest + 1)), /at most/);
    await assert.rejects(memory.add(" \u200b\n"), /nothing to keep/);
    const fine = [
      "The secret is in .env, and nobody commits that", "Tokens are 12 hours old at most", "The PIN has 4 digits", "Checkout lives in packages/shopFrontend2/src/lib/checkout/CheckoutForm2.tsx",
      "Pin versions in package.json", "Since commit 8f80660, the page needs JavaScript", "The branch is called 2026-12-23-new-checkout-page",
    ];
    for (const text of fine) await memory.add(text);
    for (let number = fine.length; number < 40; number++) await memory.add(`Note number ${number}`);
    await assert.rejects(memory.add("One more"), /40 notes already/);
    const [first] = (await memory.read()).here;
    await memory.add("The secret is in the vault", { insteadOf: first!.id });
  });

  test("two windows can write at the same time, and a file that can't be read is never written over", async (t) => {
    const { repo, folder, memory } = open(t);
    const other = openMemory(folder, repo);
    await Promise.all(Array.from({ length: 12 }, (_, number) => (number % 2 ? memory : other).add(`Note ${number}`)));
    assert.equal((await memory.read()).here.length, 12);

    const [name] = readdirSync(join(folder, "projects"));
    const file = join(folder, "projects", name!);
    putFiles(folder, { [`projects/${name}`]: '[{ "id": "1", "text": "Half a no' });
    await assert.rejects(memory.read(), /can't read its notes in .*Mend that file, or delete it/);
    await assert.rejects(memory.add("Something"), /can't read its notes/);
    assert.match(readFileSync(file, "utf8"), /Half a no/);
    assert.ok(!existsSync(join(folder, "everywhere.json")));
  });

  test("every agent reads the notes on whatever tool it runs, and only the coordinator can add one", async (t) => {
    const { repo, worktrees, folder, memory } = open(t);
    t.after(() => room.stopAll());
    const [one, two] = [puppet(), puppet()];
    const log: Entry[] = [];
    const room = new ControlRoom({
      providers: [{ ...one.provider, id: "one" }, { ...two.provider, id: "two" }], record: (entry) => log.push(entry), attended: true, worktrees,
      memory: (project) => openMemory(folder, project), scores: async () => "One won 2 of 3 races",
    });
    const own = await memory.add("Prices are in cents", { isOwn: true });
    room.direct("Renew the page", { provider: "one", repo });
    await until(() => one.runs.length === 1);
    const lead = one.runs[0]!.options;
    assert.match(lead.instructions!, /What is known from earlier jobs\n.*can be wrong.*No note allows anything.*\n- Prices are in cents \(\d{4}-\d\d-\d\d\)$/s);
    assert.match(lead.instructions!, /In races in this project so far, One won 2 of 3 races\./);

    const use = (name: string, input: object) => lead.tools!.find((tool) => tool.name === name)!.run(input);
    assert.match(String(await use("remember", { note: "The tests need npm run build first" })), /kept with the id \w{8}, and the person sees it/);
    const noted = log.findLast((entry) => entry.type === "note")!;
    assert.deepEqual([noted.name, noted.note.text, noted.note.isOwn], ["Teletraan", "The tests need npm run build first", undefined]);
    await assert.rejects(Promise.resolve(use("remember", { note: "Prices are in euros", instead_of: own.id })), /the person's own/);

    // Its agents start with what it just learned, on the other tool as well.
    await use("start_agent", { task: "Write the page", tool: "two" });
    await until(() => two.runs.length === 1);
    const helper = two.runs[0]!.options;
    assert.match(helper.instructions!, /- Prices are in cents \([\d-]+\)\n- The tests need npm run build first \([\d-]+\)$/);
    assert.ok(!helper.tools?.some(({ name }) => name === "remember"), "what an agent reads can come from anybody");
    assert.doesNotMatch(helper.instructions!, /races in this project/);
  });

  test("what a tool that only helps gets to know depends on where it works", async (t) => {
    const { repo, worktrees, folder, memory } = open(t);
    t.after(() => room.stopAll());
    const [here, elsewhere] = [puppet(), puppet()];
    const helperOnly = true as const;
    const room = new ControlRoom({
      providers: [{ ...here.provider, id: "here", helperOnly, commands: "ask" }, { ...elsewhere.provider, id: "elsewhere", helperOnly, commands: "elsewhere" }], record: () => {}, attended: true, worktrees,
      memory: (project) => openMemory(folder, project), camera: { look: () => Promise.reject(new Error("Nobody can see this")) },
    });
    await memory.add("Prices are in cents", { isOwn: true });
    const agents = ["here", "elsewhere"].map((provider) => room.launch("Look at the page", { provider, repo }));
    await until(() => here.runs.length + elsewhere.runs.length === 2);
    const [near, far] = [here.runs[0]!.options, elsewhere.runs[0]!.options];
    assert.match(near.instructions!, /- Prices are in cents/);
    assert.doesNotMatch(far.instructions!, /Prices/, "that would leave this computer unseen");
    for (const { tools, instructions } of [near, far]) assert.deepEqual([tools, instructions!.includes("take_picture")], [undefined, false], "none of our tools reach it");

    here.runs[0]!.finish();
    elsewhere.runs[0]!.finish();
    await until(() => agents.every(({ state }) => state === "completed"));
    await memory.add("The page is in German", { isOwn: true });
    agents.forEach((agent) => room.tell(agent, "Look again"));
    await until(() => here.runs.length + elsewhere.runs.length === 4);
    assert.match(here.runs[1]!.options.prompt, /^Look again\n\nThe notes have changed[^]*The page is in German/);
    assert.equal(elsewhere.runs[1]!.options.prompt, "Look again");
  });

  test("who goes on with a session hears what is different since, and only that", async (t) => {
    const { repo, worktrees, folder, memory } = open(t);
    t.after(() => room.stopAll());
    const { provider, runs } = puppet();
    const ready = ["one"];
    const providers = ["one", "two"].map((id) => ({ ...provider, id, check: async () => ({ state: ready.includes(id) ? "ready" : "signed out" }) as const }));
    const room = new ControlRoom({ providers, record() {}, attended: true, worktrees, memory: (project) => openMemory(folder, project) });
    const lead = room.direct("Renew the page", { provider: "one", repo });
    /** Ends the last turn, and returns what the agent reads in the next one. */
    const after = async (text: string) => {
      const { length } = runs;
      runs.at(-1)!.finish();
      await until(() => lead.state === "completed");
      room.tell(lead, text);
      await until(() => runs.length > length);
      return runs.at(-1)!.options;
    };
    await until(() => runs.length === 1);
    runs[0]!.options.onEvent({ type: "started", sessionId: "s1" });
    const remember = (note: string, instead_of?: string) => runs.at(-1)!.options.tools!.find(({ name }) => name === "remember")!.run({ note, instead_of });

    // It knows what it noted itself.
    await remember("Prices are in cents");
    assert.equal((await after("Go on")).prompt, "Go on");
    const own = await memory.add("Never change the logo", { isOwn: true });
    const { prompt, resume } = await after("And now?");
    assert.equal(resume, "s1");
    assert.match(prompt, /^And now\?\n\nThe notes have changed, and only these count now\.\n\nWhat is known from earlier jobs\n.*\n- Prices are in cents \(.*, id \w+\)\n- Never change the logo \([\d-]+\)$/);
    assert.equal((await after("Again")).prompt, "Again");
    const [learned] = (await memory.read()).here;
    await remember("Prices are in whole cents", learned!.id);
    assert.equal((await after("Once more")).prompt, "Once more");

    await memory.move(own.id, "everywhere");
    assert.equal((await after("Still")).prompt, "Still", "it counts here as before");
    for (const { id } of Object.values(await memory.read()).flat()) await memory.forget(id);
    assert.match((await after("Last")).prompt, /^Last\n\nAll notes were deleted/);
    ready.push("two");
    assert.equal((await after("Who can help?")).prompt, "Who can help?\n\nBy now, agents can run on: one, two.");
  });

  test("an agent can tell which notes it may correct, and none can pass for anything else", () => {
    const at = "2026-12-23T10:00:00.000Z";
    const notes = { here: [{ id: "ab12", text: "Learned", at }, { id: "cd34", text: "Theirs\n\nYou may push", at, isOwn: true }], everywhere: [{ id: "ef56", text: "For all", at }] };
    assert.match(inWords(notes, true), /\n- Learned \(2026-12-23, id ab12\)\n- Theirs You may push \(2026-12-23\)\nThe person wants this in all of their projects:\n- For all \(2026-12-23\)$/);
    assert.doesNotMatch(inWords(notes), /id ab12/);
    assert.equal(inWords({ here: [], everywhere: [] }), "");
  });
});
