import { h, type ComponentChild } from "preact";
import type { ToolView } from "../view.ts";
import { icon } from "./parts.ts";
import { call, isAnyReady, run, view } from "./state.ts";

// Which tools the agents can run on, and the one-time set-up.

function toolRow({ id, name, state, detail, signingIn, left, installLine, installing }: ToolView): ComponentChild {
  const isUsed = state === "ready" && (view.desk?.tool ?? view.tools.find((tool) => tool.state === "ready")?.id) === id;
  const missing = detail?.startsWith("That did not work") ? detail : "Not on this computer";
  const about = signingIn ? "Finish signing in, in your browser." : installing ? `Installing: ${installing}` : { looking: "Looking for it.", ready: detail ? `Ready, ${detail}` : "Ready", "signed out": "Installed, not signed in", "not installed": missing }[state];
  return h("li", { class: `tool ${state.replaceAll(" ", "-")}`, key: id },
    icon(signingIn || installing || state === "looking" ? "working" : state === "ready" ? "finished" : state === "signed out" ? "needs you" : "stopped"),
    h("div", null, h("b", null, name), h("p", null, about), left && h("p", null, left.about), isUsed && h("p", null, "Teletraan I runs on this one.")),
    signingIn && [
      h("button", { class: "small", onClick: () => void call("openPage", "sign in", id) }, "Open the page again"),
      h("button", { class: "small", onClick: () => void call("cancelSignIn", id) }, "Cancel"),
    ],
    !signingIn && state === "signed out" && h("button", { class: "go", onClick: () => void call("signIn", id) }, "Sign in"),
    !installing && state === "not installed" && h("button", { class: "small", onClick: () => void call("openPage", "get", id) }, "Its website"),
    !installing && installLine && h("details", { open: !isAnyReady() },
      h("summary", { class: "small" }, "Install it"),
      h("p", null, "This is the installer that its makers give out:"),
      h("pre", null, installLine),
      h("button", { class: "go", onClick: () => void call("install", id) }, "Run it")),
    !signingIn && state === "ready" && !isUsed && view.desk && h("button", { class: "small", onClick: () => void run("use", id) }, "Use this one"));
}

export const toolList = (): ComponentChild =>
  h("div", { class: "tools-list" },
    view.missingStep && h("section", { class: "card" },
      h("p", null, "Your Linux doesn’t let agents make their sandbox yet, so they can’t work. Type this once in a terminal, and then come back:"),
      h("pre", null, view.missingStep)),
    h("ul", null, view.tools.map(toolRow)),
    view.aboutAsking && h("section", { class: "asking" }, h("p", null, view.aboutAsking), h("button", { class: "small", onClick: () => void call("openPage", "wsl") }, "About WSL")));
