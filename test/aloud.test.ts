import assert from "node:assert/strict";
import { test } from "node:test";
import { agentAloud, allAloud, beginningOf, requestAloud, sayable, stepsAloud } from "../src/app/page/aloud.ts";
import type { AgentView, DeskView, RequestView } from "../src/app/view.ts";

const agent = (part: Partial<AgentView>): AgentView => ({
  id: "heron-1", name: "Heron", provider: "claude", task: "Fix the total", coordinates: false, onTeam: false, standing: "working", changes: "none", canUndo: false, files: 0, changed: [], helpers: [], seesNames: false, pictures: [], ...part,
});
const request = (part: Partial<RequestView>): RequestView => ({ number: 1, agent: "heron-1", action: "command", detail: "npm test", cwd: "/x", risks: [], ...part });

test("a text is said the way a person would read it", () => {
  const cases: [written: string, said: string][] = [
    ["**Done.** See `src/app/main.ts` and [the guide](https://example.com/a/b).", "Done. See main dot T S and the guide."],
    ["## What I did\n- Fixed `getTotal` in package.json", "What I did Fixed get Total in package dot J S O N"],
    ["It answers with error 404 now, not 312 times.", "It answers with error 4 0 4 now, not 312 times."],
    ["It is 40% faster & all 1,240 tests pass ✅", "It is 40 percent faster and all 1,240 tests pass"],
    ["Open https://www.example.com/a?b=c to see it.", "Open example.com to see it."],
    ["user_id → userId, e.g. in api/users.py", "user id to user Id, for example in users dot P Y"],
    ["Run `npm install`, then `git push`.", "Run npm install, then git push."],
    ["I changed src/app/page/ and package-lock.json", "I changed page and package-lock dot J S O N"],
    ["```ts\nconst a = 1;\n```\nThat is it.", "That is it."],
    ["Either/or, 3/4 of it, and $5/month for C:\\Users\\Zoë\\x.txt", "Either or, 3/4 of it, and $5 a month for x dot T X T"],
    ["I ran `npm run build -- --prod && npm test` on **größere _naïve_** files", "I ran npm run build prod on größere naïve files"],
  ];
  for (const [written, said] of cases) assert.equal(sayable(written), said);
});

test("only the beginning of an answer is said, in whole sentences", () => {
  const report = "The total is right again.\nAll 12 tests pass.\n\nShall I go on?\n\n## Details\n- `total.ts`: no more rounding\n- a test\n\nThat is all.";
  assert.equal(beginningOf(report), "The total is right again. All 12 tests pass. Shall I go on?");
  assert.equal(beginningOf(`# Report\n${report}`), beginningOf(report));
  assert.equal(beginningOf("- `total.ts`: no more rounding\n- a test"), "total dot T S: no more rounding.");
  const long = `${"This sentence has exactly six words. ".repeat(20)}The end.`;
  const said = beginningOf(long);
  assert.ok(said.length <= 320 && said.endsWith("words."), said);
  assert.ok(beginningOf("word ".repeat(200)).length <= 321);
  assert.equal(beginningOf("```\ncode\n```"), "");
});

test("a request is said with what can go wrong first", () => {
  assert.equal(requestAloud(request({ reason: "To see if it works" }), "Heron"), "Heron wants to run a command. npm test. The reason: To see if it works");
  assert.equal(requestAloud(request({ action: "file change", detail: "../notes.md" }), "Heron"), "Heron wants to change a file outside its copy. notes dot M D.");
  assert.equal(requestAloud(request({ action: "file change", detail: "../notes.md" }), "Teletraan"), "I want to change a file outside my copy. notes dot M D.");
  assert.match(requestAloud(request({ detail: "git push origin HEAD:preview", risks: ["goes public"] }), "Heron"), /^Heron wants to run a command\. Careful: this goes public\. git push origin HEAD:preview\./);
  assert.match(requestAloud(request({ detail: "a\nb" }), "Heron"), /read it on the screen/);
});

test("how things stand begins with what needs the person", () => {
  const lead = agent({ id: "teletraan-1", name: "Teletraan", coordinates: true, standing: "leading", task: "Renew the page" });
  const desk = (part: Partial<DeskView>): DeskView => ({ project: { name: "x", path: "/x", isPlain: false }, agents: [], requests: [], everyTime: [], clashes: [], next: [], memory: { here: [], everywhere: [] }, ...part });
  assert.equal(allAloud(desk({})), "Nothing is going on yet. Tell me what you want done.");
  assert.equal(allAloud(desk({ agents: [lead, agent({ onTeam: true }), agent({ id: "swift-1", name: "Swift", standing: "needs you" })], requests: [request({ agent: "swift-1" })] })), "Swift needs you. I have agents at work: Renew the page. Heron is at work too.");
  assert.equal(allAloud(desk({ agents: [{ ...lead, standing: "finished", files: 2, changes: "to look over" }], next: [{ title: "See what changed", does: { command: ["changes"] } }] })), "I am finished, and my copy holds changes to 2 files. Next, you could: See what changed.");
  assert.equal(agentAloud(agent({ standing: "stuck", message: "The plan is used up." })), "Heron is stuck. The plan is used up.");
  assert.equal(stepsAloud(["Renew the page", "Add a title"]), "One: Renew the page. Two: Add a title.");
});
