import { h, type ComponentChild } from "preact";
import type { ToolView } from "../view.ts";
import { icon } from "./parts.ts";
import { call, mainTools, run, view } from "./state.ts";

// Which tools the agents can run on, and the one-time set-up.

export const iconOf = (state: ToolView["state"]) => (({ looking: "working", ready: "finished", "signed out": "needs you", "not in this plan": "stopped", "not installed": "stopped" }) as const)[state];

function toolRow({ id, name, state, detail, signingIn, helperOnly }: ToolView): ComponentChild {
  const isUsed = state === "ready" && (view.desk?.tool ?? mainTools()[0]?.id) === id;
  const about = signingIn ? "Finish signing in, in your browser." : { looking: "Looking for it.", ready: detail ? `Ready, ${detail}` : "Ready", "signed out": "Installed, not signed in", "not in this plan": "Signed in, but your plan doesn’t include it", "not installed": "Not on this computer" }[state];
  return h("li", { class: `tool ${state.replaceAll(" ", "-")}`, key: id },
    icon(signingIn ? "working" : iconOf(state)),
    h("div", null, h("b", null, name), h("p", null, about), isUsed && h("p", null, "Teletraan I runs on this one."), state === "ready" && helperOnly && h("p", null, "Helps Teletraan I, but can’t run it.")),
    signingIn && [
      h("button", { class: "small", onClick: () => void call("openPage", "sign in", id) }, "Open the page again"),
      h("button", { class: "small", onClick: () => void call("cancelSignIn", id) }, "Cancel"),
    ],
    !signingIn && state === "signed out" && h("button", { class: "go", onClick: () => void call("signIn", id) }, "Sign in"),
    !signingIn && state === "not installed" && h("button", { class: "small", onClick: () => void call("openPage", "get", id) }, "Get it"),
    !signingIn && state === "ready" && !isUsed && !helperOnly && view.desk && h("button", { class: "small", onClick: () => void run("use", id) }, "Use this one"));
}

export const toolList = (): ComponentChild =>
  h("div", { class: "tools-list" },
    view.missingStep && h("section", { class: "card" },
      h("p", null, "Your Linux doesn’t let agents make their sandbox yet, so they can’t work. Type this once in a terminal, and then come back:"),
      h("pre", null, view.missingStep)),
    h("ul", null, view.tools.map(toolRow)));
