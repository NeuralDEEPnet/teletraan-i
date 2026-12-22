import { h, type ComponentChild } from "preact";
import type { ToolView } from "../view.ts";
import { icon } from "./parts.ts";
import { call, run, view } from "./state.ts";

// Which tools the agents can run on, and the one-time set-up.

function toolRow({ id, name, state, detail, signingIn }: ToolView): ComponentChild {
  const isUsed = state === "ready" && (view.desk?.tool ?? view.tools.find((tool) => tool.state === "ready")?.id) === id;
  const about = signingIn ? "Finish signing in, in your browser." : { looking: "Looking for it.", ready: detail ? `Ready, ${detail}` : "Ready", "signed out": "Installed, not signed in", "not installed": "Not on this computer" }[state];
  return h("li", { class: `tool ${state.replaceAll(" ", "-")}`, key: id },
    icon(signingIn || state === "looking" ? "working" : state === "ready" ? "finished" : state === "signed out" ? "needs you" : "stopped"),
    h("div", null, h("b", null, name), h("p", null, about), isUsed && h("p", null, "Teletraan I runs on this one.")),
    signingIn && [
      h("button", { class: "small", onClick: () => void call("openPage", "sign in", id) }, "Open the page again"),
      h("button", { class: "small", onClick: () => void call("cancelSignIn", id) }, "Cancel"),
    ],
    !signingIn && state === "signed out" && h("button", { class: "go", onClick: () => void call("signIn", id) }, "Sign in"),
    !signingIn && state === "not installed" && h("button", { class: "small", onClick: () => void call("openPage", "get", id) }, "Get it"),
    !signingIn && state === "ready" && !isUsed && view.desk && h("button", { class: "small", onClick: () => void run("use", id) }, "Use this one"));
}

export const toolList = (): ComponentChild =>
  h("div", { class: "tools-list" },
    view.needsSandbox && h("section", { class: "card" },
      h("p", null, "This computer doesn’t let agents make their sandbox yet, so they can’t work. It takes one step to set that up."),
      h("div", { class: "actions" }, h("button", { class: "go", onClick: () => void call("openPage", "sandbox") }, "Show me how"))),
    h("ul", null, view.tools.map(toolRow)));
