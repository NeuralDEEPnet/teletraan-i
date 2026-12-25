import { h, type ComponentChild } from "preact";
import type { AgentView } from "../view.ts";
import { canStop, open, stop } from "./acts.ts";
import { firstLine, icon, iconFor, styleOf, wordFor } from "./parts.ts";
import { agents, change, coordinator, plural, requestsOf, run, selected, toolName, ui, view } from "./state.ts";

// The team board: every agent side by side, with what it does, who helps it, what it changed and what it needs.

/** The order of the cards: what waits for the person comes first. */
function urgency({ standing, changes }: AgentView): number {
  if (standing === "needs you") return 0;
  if (standing === "stuck") return 1;
  if (standing === "working" || standing === "leading") return 2;
  if (standing === "in line") return 3;
  return standing === "finished" && changes === "to look over" ? 4 : 5;
}

function show(agent: AgentView, tab: typeof ui.tab = "activity"): void {
  open(agent);
  change({ tab });
}

const helperIcons = { working: "working", finished: "finished", failed: "stuck", stopped: "stopped" } as const;

/** Sends one line to one agent, and empties the box. */
function send(agent: AgentView, event: Event): void {
  event.preventDefault();
  const box = (event.currentTarget as HTMLFormElement).querySelector("input")!;
  const text = box.value.trim();
  if (!text) return;
  box.value = "";
  void run("tell", agent.name, text);
}

/** Each file that it changed, and who else changed it. */
function files(agent: AgentView): ComponentChild {
  if (agent.files === 0) return undefined;
  const others = (file: string) => view.desk!.clashes.find((clash) => clash.file === file && clash.names.includes(agent.name))?.names.filter((name) => name !== agent.name);
  return h("button", { class: "changed", title: "Look at its changes", onClick: () => show(agent, "changes") },
    agent.changed.slice(0, 5).map((file) => {
      const also = others(file);
      return h("code", { key: file, class: also ? "clash" : "" }, file, also && h("em", null, ` also ${also.join(", ")}`));
    }),
    agent.files > Math.min(5, agent.changed.length) && h("small", null, `and ${agent.files - Math.min(5, agent.changed.length)} more`));
}

function card(agent: AgentView): ComponentChild {
  const [request] = requestsOf(agent);
  const helpers = agent.helpers.slice(-6);
  return h("li", { key: agent.id, class: `member ${styleOf(agent)}${agent === selected() ? " chosen" : ""}` },
    h("header", null,
      h("button", { class: "name", title: "Open it", onClick: () => show(agent) }, agent.name),
      h("span", { class: "standing" }, iconFor(agent), wordFor(agent)),
      h("small", null, `${toolName(agent.provider)}${agent.onTeam ? ", for Teletraan" : ""}`)),
    h("p", { class: "task", title: agent.task }, firstLine(agent.task)),
    request
      ? h("div", { class: "wants" }, h("span", null, "Wants to: ", h("code", null, firstLine(request.detail))), h("button", { class: "small", onClick: () => show(agent) }, "Read and answer"))
      : agent.now && h("p", { class: "doing" }, h("code", null, agent.now)),
    agent.standing === "stuck" && agent.message && h("p", { class: "trouble" }, firstLine(agent.message)),
    helpers.length > 0 && h("ul", { class: "helpers", "aria-label": `Helpers of ${agent.name}` }, helpers.map((helper) =>
      h("li", { key: helper.id, class: helper.state }, icon(helperIcons[helper.state]), h("span", { title: helper.task }, helper.task)))),
    files(agent),
    h("form", { class: "tell", onSubmit: (event: Event) => send(agent, event) },
      h("input", { placeholder: `Tell ${agent.name} something`, "aria-label": `Tell ${agent.name} something`, autocomplete: "off", spellcheck: false }),
      canStop(agent) && h("button", { type: "button", class: "small", onClick: () => stop(agent) }, "Stop")));
}

/** Teletraan I itself, above those who work for it and for the person. */
function lead(agent: AgentView): ComponentChild {
  const [request] = requestsOf(agent);
  const team = agents().filter(({ onTeam }) => onTeam);
  const busy = team.filter(({ standing }) => standing === "working" || standing === "needs you" || standing === "in line").length;
  return h("button", { class: `lead-card ${styleOf(agent)}${agent === selected() ? " chosen" : ""}`, onClick: () => show(agent) },
    h("span", { class: "top" }, h("b", null, agent.name), h("span", { class: "standing" }, iconFor(agent), wordFor(agent)),
      team.length > 0 && h("small", null, busy > 0 ? `${plural(busy, "agent")} of ${team.length} at work` : `${plural(team.length, "agent")} done`)),
    h("span", { class: "task" }, request ? `Wants to: ${firstLine(request.detail)}` : firstLine(agent.task)));
}

export function teamBoard(): ComponentChild {
  const members = agents().filter(({ coordinates }) => !coordinates).toSorted((a, b) => urgency(a) - urgency(b));
  const chief = coordinator();
  return h("div", { class: "team" },
    chief && lead(chief),
    members.length > 0
      ? h("ul", { class: "members" }, members.map(card))
      : h("p", { class: "quiet" }, "No agents beside Teletraan yet. Say what you want done, or start several at once."),
    h("div", { class: "actions" },
      h("button", { onClick: () => change({ dialog: "launch", kind: "several" }) }, "Start several agents")));
}
