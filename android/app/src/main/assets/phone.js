"use strict";
// Draws what the computer says. Every text from there goes in as text, never as markup.

const $ = (id) => document.getElementById(id);
const main = document.querySelector("main");

/** Makes an element. Strings among the children stay plain text. */
function h(tag, props, ...children) {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children.flat().filter((child) => child !== undefined && child !== null && child !== false && child !== ""));
  return element;
}

const ui = { project: undefined, agent: undefined, changes: undefined, diff: undefined, sure: undefined, isUnpairing: false };
let state;
/** What is on the screen, so that nothing is drawn again while nothing changes. That keeps buttons still under the finger. */
let drawn = "";
let isFresh = false;

const waiting = new Map();
let calls = 0;
function call(name, body = {}) {
  return new Promise((resolve) => {
    waiting.set(++calls, resolve);
    Native.call(calls, name, JSON.stringify(body));
  });
}
window.answered = (id, status, text) => {
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { problem: "The computer's answer could not be read." };
  }
  waiting.get(id)?.({ status, body });
  waiting.delete(id);
};

function note(text) {
  $("note").textContent = text || "";
  $("note").hidden = !text;
}

/** Does something, says what came of it, and looks again. */
async function act(name, body) {
  const { status, body: answer } = await call(name, body);
  note(answer.problem || answer.said || (status === 200 ? "" : "That did not work."));
  look();
  return { status, ...answer };
}

let isLooking = false;
async function look() {
  if (isLooking || !Native.computer() || document.hidden) return;
  isLooking = true;
  const { status, body } = await call("state");
  isLooking = false;
  if (!Native.computer()) return;
  isFresh = status === 200;
  if (isFresh) state = body;
  if (status === 401) {
    Native.unpair();
    state = undefined;
    note(body.problem);
  }
  draw(isFresh ? "" : body.problem);
}

const project = () => state?.projects.find(({ id }) => id === ui.project) ?? state?.projects[0];
const agent = () => project()?.agents.find(({ id }) => id === ui.agent);

function open(id) {
  Object.assign(ui, { agent: id, changes: undefined, diff: undefined });
  draw();
  window.scrollTo(0, 0);
}

async function showChanges() {
  const { status, body } = await call("changes", { project: project().id, agent: ui.agent });
  if (status !== 200) return note(body.problem);
  ui.changes = body;
  draw();
}

async function showDiff(file) {
  const { status, body } = await call("diff", { project: project().id, agent: ui.agent, file });
  if (status !== 200) return note(body.problem);
  ui.diff = { file, text: body.text };
  draw();
}

async function answer(request, allow, sure) {
  const result = await act("answer", { project: project().id, key: request.key, allow, sure });
  if (result.sure) {
    ui.sure = { key: request.key, question: result.sure };
    draw();
  }
}

const requestCard = (request) =>
  h("section", { className: "screen request" },
    h("h2", {}, `${request.agent} asks`),
    h("pre", {}, request.detail),
    request.reason && h("p", {}, `It says: ${request.reason}`),
    h("p", { className: "quiet" }, `In ${request.cwd}`),
    ui.sure?.key === request.key ? [
      h("p", { className: "danger" }, ui.sure.question),
      h("div", { className: "actions" },
        h("button", { className: "stop", onclick: () => answer(request, true, true) }, "Yes, allow it"),
        h("button", { onclick: () => { ui.sure = undefined; draw(); } }, "Go back")),
    ] : [
      request.risks.length > 0 && h("p", { className: "danger" }, `Look twice: this ${request.risks.join(" and ")}.`),
      h("div", { className: "actions" },
        h("button", { className: "go", onclick: () => answer(request, true) }, "Approve"),
        h("button", { onclick: () => answer(request, false) }, "Refuse")),
    ]);

const mood = (standing) => (standing === "needs you" ? "needs" : standing === "working" ? "working" : ["stuck", "failed"].includes(standing) ? "failed" : "");

const agentRow = (one) =>
  h("button", { className: `tile ${mood(one.standing)}`, onclick: () => open(one.id) },
    h("span", {}, h("b", {}, one.name), h("small", {}, one.provider)),
    h("span", { className: "standing" }, one.standing),
    h("span", { className: "task" }, one.task),
    one.files > 0 && h("small", {}, one.files === 1 ? "1 file changed" : `${one.files} files changed`));

const agentPage = (one) => [
  h("button", { onclick: () => open(undefined) }, "‹ All agents"),
  h("section", { className: "screen" },
    h("h2", {}, one.name),
    h("p", { className: "standing" }, `${one.standing} · ${one.provider}`),
    h("p", {}, one.task),
    one.message && h("p", {}, one.message),
    h("div", { className: "actions" },
      one.standing !== "stopped" && h("button", { className: "stop", onclick: () => act("stop", { project: project().id, agent: one.id }) }, `Stop ${one.name}`),
      h("button", { onclick: showChanges }, "See changes"))),
  ui.changes && h("section", { className: "screen" },
    h("h2", {}, "Changes"),
    ui.changes.advice && h("p", { className: "danger" }, ui.changes.advice),
    ui.changes.files.length === 0 && h("p", {}, "Nothing is changed yet."),
    ui.changes.files.map(({ file, added, removed }) => h("button", { className: "file", onclick: () => showDiff(file) }, h("b", {}, file), h("small", {}, `+${added ?? 0} −${removed ?? 0}`))),
    ui.diff && [h("h3", {}, ui.diff.file), h("pre", { className: "diff" }, ui.diff.text.split("\n").map((line) => h("span", { className: line[0] === "+" ? "added" : line[0] === "-" ? "removed" : "" }, `${line}\n`)))]),
  one.did.length > 0 && h("section", { className: "screen" }, h("h2", {}, "Lately"), one.did.map((line) => h("p", { className: "did" }, line))),
];

const pairing = () => [
  h("section", { className: "screen" },
    h("h2", {}, "Pair with your computer"),
    h("p", {}, "1. Open Teletraan I on your computer."),
    h("p", {}, "2. Press Phone, then “Turn on and pair a phone”."),
    h("p", {}, "3. Scan the code that it shows."),
    h("p", { className: "quiet" }, "Both need to be on the same network."),
    h("div", { className: "actions" }, h("button", { className: "go", onclick: () => Native.scan() }, "Scan the code")),
    h("details", {}, h("summary", {}, "The camera doesn’t work"),
      h("label", { htmlFor: "code" }, "Paste the pairing text"),
      h("textarea", { id: "code", rows: 4 }),
      h("button", { onclick: () => { note("Pairing"); Native.pairWith($("code").value); } }, "Pair"))),
];

function draw(problem) {
  const name = Native.computer();
  const isPaired = name !== "";
  $("where").textContent = !isPaired ? "Not paired" : problem || (state ? `${isFresh ? "Linked to" : "Lost"} ${state.computer}` : `Looking for ${name}`);
  document.body.classList.toggle("lost", isPaired && !isFresh);
  // Stop is always there, also while the line is down. Then it says that it did not get through.
  $("stopAll").hidden = !isPaired;
  const now = project();
  if (ui.agent && now && !agent()) ui.agent = ui.changes = ui.diff = undefined;
  const next = JSON.stringify([isPaired, state, ui]);
  $("say").hidden = !isPaired || !now;
  $("to").textContent = `To ${agent()?.name ?? "Teletraan"}`;
  if (next === drawn) return;
  drawn = next;
  if (!isPaired) return main.replaceChildren(...pairing());
  if (!state) return main.replaceChildren();
  const content = !now ? [h("section", { className: "screen" }, h("p", {}, "Open a project in Teletraan I on your computer."))] : agent() ? [now.requests.map(requestCard), agentPage(agent())] : [
    state.projects.length > 1 && h("nav", {}, state.projects.map((one) => h("button", { className: one === now ? "on" : "", onclick: () => { ui.project = one.id; open(undefined); } }, one.name, one.requests.length > 0 && ` (${one.requests.length})`))),
    now.requests.map(requestCard),
    now.agents.length === 0 ? h("section", { className: "screen" }, h("h2", {}, now.name), h("p", {}, "No agents yet. Say what you want done.")) : now.agents.map(agentRow),
    h("button", { className: "quiet-button", onclick: () => { if (ui.isUnpairing) { Native.unpair(); state = undefined; note(""); } ui.isUnpairing = !ui.isUnpairing; draw(); } }, ui.isUnpairing ? "Press again to unpair" : "Unpair this phone"),
  ];
  main.replaceChildren(...content.flat(3).filter(Boolean));
}

$("stopAll").onclick = () => act("stopEverything");
$("say").onsubmit = async (event) => {
  event.preventDefault();
  const text = $("words").value.trim();
  if (!text || !project()) return;
  $("words").value = "";
  const { status } = await act("say", { project: project().id, agent: agent()?.id, text });
  // What did not get through is not lost.
  if (status !== 200) $("words").value = text;
};

window.paired = () => {
  note("");
  draw();
  look();
};
window.notPaired = note;
/** The back button of the phone. */
window.back = () => (ui.agent ? (open(undefined), true) : false);

document.addEventListener("visibilitychange", look);
setInterval(look, 2000);
draw();
look();
