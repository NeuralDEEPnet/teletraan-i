import { h, type ComponentChild } from "preact";
import type { ToolView } from "../view.ts";
import { icon } from "./parts.ts";
import { showPool } from "./pool.ts";
import { call, isAnyReady, mainTools, run, view } from "./state.ts";

// Which tools the agents can run on, and the one-time set-up.

export const iconOf = (state: ToolView["state"]) => (({ looking: "working", ready: "finished", "signed out": "needs you", "not in this plan": "stopped", "not installed": "stopped" }) as const)[state];

function toolRow({ id, name, state, detail, signingIn, helperOnly, left, installLine, installing, setUp }: ToolView): ComponentChild {
  const isUsed = state === "ready" && (view.desk?.tool ?? mainTools()[0]?.id) === id;
  const missing = detail?.startsWith("That did not work") ? detail : setUp ? "AIs that cost nothing. It works with the program of Codex, which is free, and needs no account for that." : "Not on this computer";
  const about = signingIn ? "Finish signing in, in your browser." : installing ? `Installing: ${installing}` : { looking: "Looking for it.", ready: detail ? `Ready, ${detail}` : "Ready", "signed out": setUp ? "AIs that cost nothing: on your own computer, or with your own account" : "Installed, not signed in", "not in this plan": "Signed in, but your plan doesn’t include it", "not installed": missing }[state];
  return h("li", { class: `tool ${state.replaceAll(" ", "-")}`, key: id },
    icon(signingIn || installing ? "working" : setUp && state === "signed out" ? "stopped" : iconOf(state)),
    h("div", null, h("b", null, name), h("p", null, about), left && h("p", null, left.about), isUsed && h("p", null, "Teletraan I runs on this one."), state === "ready" && helperOnly && h("p", null, "Helps Teletraan I, but can’t run it.")),
    signingIn && [
      h("button", { class: "small", onClick: () => void call("openPage", "sign in", id) }, "Open the page again"),
      h("button", { class: "small", onClick: () => void call("cancelSignIn", id) }, "Cancel"),
    ],
    !signingIn && state === "signed out" && (setUp ? h("button", { class: isAnyReady() ? "small" : "go", onClick: showPool }, "Set it up") : h("button", { class: "go", onClick: () => void call("signIn", id) }, "Sign in")),
    setUp && state === "ready" && h("button", { class: "small", onClick: showPool }, "Its AIs"),
    !installing && state === "not installed" && h("button", { class: "small", onClick: () => void call("openPage", "get", id) }, "Its website"),
    !installing && installLine && h("details", { open: !isAnyReady() && !helperOnly },
      h("summary", { class: "small" }, "Install it"),
      h("p", null, "This is the installer that its makers give out:"),
      h("pre", null, installLine),
      h("button", { class: "go", onClick: () => void call("install", id) }, "Run it")),
    !signingIn && state === "ready" && !isUsed && !helperOnly && view.desk && h("button", { class: "small", onClick: () => void run("use", id) }, "Use this one"));
}

export const toolList = (): ComponentChild =>
  h("div", { class: "tools-list" },
    view.missingStep && h("section", { class: "card" },
      h("p", null, "Your Linux doesn’t let agents make their sandbox yet, so they can’t work. Type this once in a terminal, and then come back:"),
      h("pre", null, view.missingStep)),
    h("ul", null, view.tools.map(toolRow)),
    view.aboutAsking && h("section", { class: "asking" }, view.aboutAsking.split("\n").map((line) => h("p", null, line)), view.aboutAsking.includes("WSL") && h("button", { class: "small", onClick: () => void call("openPage", "wsl") }, "About WSL")));
