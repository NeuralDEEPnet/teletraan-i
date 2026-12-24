import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { perplexity } from "../src/providers/perplexity.ts";
import type { AgentEvent, Answer, ApprovalRequest, Approver } from "../src/types.ts";
import { cleanEnv, installProgram, setup, until } from "./setup.ts";

const yes: Answer = { allow: true };

/** What the scripted program says, in the words of Perplexity's own documentation. */
interface Play {
  account?: object;
  events?: object[];
  /** Work on in the cloud until told to stop there. */
  hang?: boolean;
}

const script = ({ account, events = [], hang }: Play) => `
const { appendFileSync, existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const log = (entry) => appendFileSync(join(process.env.HOME, "calls.jsonl"), JSON.stringify(entry) + "\\n");
const say = (event) => console.log(JSON.stringify(event));
const halted = join(process.env.HOME, "halted");
if (args.includes("account")) say(${JSON.stringify(account)});
else if (args[1] === "session") {
  log({ args });
  writeFileSync(halted, "");
} else {
  let input = "";
  process.on("SIGINT", () => {});
  process.stdin.on("data", (text) => (input += text)).on("end", () => {
    log({ args, input });
    ${JSON.stringify(events)}.forEach(say);
    if (${Boolean(hang)}) setInterval(() => existsSync(halted) && process.exit(4), 10);
  });
}`;

const started = { type: "session.started", thread_id: "session-1", web_url: "https://www.perplexity.ai/computer/session-1" };
const answered = [
  started,
  { type: "item.started", item: { kind: "step", tool_name: "search_web", title: "Looking up tides" } },
  { type: "item.completed", item: { kind: "answer_markdown", markdown: "High tide is at 9. [1]" } },
  { type: "item.completed", item: { kind: "sources", sources: [{ number: 1, title: "Tide table", url: "https://example.com/tides" }] } },
];
const completed = { type: "turn.completed" };

function begin(t: TestContext, play: Play, { approve = async () => yes, resume }: { approve?: Approver; resume?: string } = {}) {
  const { home, repo } = setup(t);
  const PATH = installProgram(home, "perplexity", script(play));
  const events: AgentEvent[] = [];
  const asked: ApprovalRequest[] = [];
  const run = perplexity.start({
    prompt: "When is high tide?",
    resume,
    cwd: repo,
    readOnly: [],
    env: { ...cleanEnv(home), PATH },
    approve: (request, signal) => {
      asked.push(request);
      return approve(request, signal);
    },
    onEvent: (event) => events.push(event),
  });
  const calls = (): { args: string[]; input?: string }[] => {
    const file = join(home, "calls.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  };
  const last = () => events.at(-1) as Extract<AgentEvent, { type: "finished" }>;
  return { run, events, asked, calls, last, story: () => JSON.stringify(events) };
}

describe("perplexity, with a scripted program", { concurrency: true }, () => {
  const check = (name: string, run: (t: TestContext) => Promise<void>) => test(name, { timeout: 30_000 }, run);

  check("it shows whether the person can use it", async (t) => {
    const states = [
      [{ signed_in: false }, { state: "signed out" }],
      [{ signed_in: true, capabilities: { computer: { allowed: false }, plan: null } }, { state: "not in this plan" }],
      [{ signed_in: true, capabilities: { computer: { allowed: true }, plan: "Pro" } }, { state: "ready", detail: "Pro plan" }],
    ] as const;
    for (const [account, expected] of states) {
      const { home } = setup(t);
      assert.deepEqual(await perplexity.check({ ...cleanEnv(home), PATH: installProgram(home, "perplexity", script({ account })) }), expected);
    }
    const { home } = setup(t);
    assert.equal((await perplexity.check({ ...cleanEnv(home), PATH: home, Path: home })).state, "not installed");
  });

  check("it asks first, then gives one answer with its sources", async (t) => {
    const { run, events, asked, calls, story } = begin(t, { events: [...answered, { type: "turn.usage", turn_credits: 12 }, completed] });
    assert.equal(await run.done, "completed", story());
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.detail, "When is high tide?");
    assert.notEqual(asked[0]!.action, "command", "a command can be allowed every time, but this costs something each time");
    assert.deepEqual(events.filter((event) => event.type === "text").map(({ text }) => text), ["High tide is at 9. [1]\n\nSources:\n[1] Tide table https://example.com/tides"]);
    assert.match(story(), /about 12 Perplexity credits/);
    assert.match(calls()[0]!.input!, /When is high tide\?$/);
    // The prompt can hold private details, and other programs can read arguments.
    assert.ok(!calls()[0]!.args.join(" ").includes("tide"));
  });

  check("nothing is sent after a no", async (t) => {
    const { run, calls, last } = begin(t, { events: [...answered, completed] }, { approve: async () => ({ allow: false, reason: "Too costly" }) });
    assert.equal(await run.done, "failed");
    assert.match(last().message!, /not sent to Perplexity.*Too costly/);
    assert.deepEqual(calls(), []);
  });

  check("a second message goes to the same session, and asks again", async (t) => {
    const { run, asked, calls } = begin(t, { events: [...answered, completed] }, { resume: "session-0" });
    assert.equal(await run.done, "completed");
    assert.equal(asked.length, 1);
    const { args, input } = calls()[0]!;
    assert.equal(args[args.indexOf("--resume") + 1], "session-0");
    assert.equal(input, "When is high tide?");
  });

  check("an answer that ends in a question is an answer", async (t) => {
    const { run, story } = begin(t, { events: [...answered, { type: "turn.awaiting_reply" }, { type: "error", code: "interaction_required", error: "Reply needed" }] });
    assert.equal(await run.done, "completed", story());
    assert.match(story(), /High tide is at 9/);
  });

  check("it says why it could not answer", async (t) => {
    const failures = [
      [[{ type: "error", code: "sign_in_required", error: "Sign in" }], /type: \/login perplexity/],
      [[started, { type: "turn.failed", error: { message: "Out of credits" } }], /Out of credits/],
      [[], /ended early/],
    ] as const;
    for (const [events, message] of failures) {
      const { run, last } = begin(t, { events: [...events] });
      assert.equal(await run.done, "failed");
      assert.match(last().message!, message);
    }
  });

  check("stop also ends the work in Perplexity's cloud", async (t) => {
    const { run, events, calls, story } = begin(t, { events: [started], hang: true });
    await until(() => events.some(({ type }) => type === "started"), `the session to start: ${story()}`);
    await run.stop();
    assert.equal(await run.done, "stopped");
    assert.deepEqual(calls().at(-1)!.args, ["computer", "session", "stop", "session-1", "--yes"]);
  });

  check("stop during the approval sends nothing", async (t) => {
    let markAsked!: () => void;
    const waiting = new Promise<void>((done) => (markAsked = done));
    const { run, calls } = begin(t, { events: [...answered, completed] }, {
      approve: (_request, signal) => {
        markAsked();
        return new Promise((answer) => signal.addEventListener("abort", () => answer(yes), { once: true }));
      },
    });
    await waiting;
    await run.stop();
    assert.equal(await run.done, "stopped");
    assert.deepEqual(calls(), []);
  });
});
