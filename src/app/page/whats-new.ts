import { h, type ComponentChild } from "preact";
import type { NewPart } from "../../whats-new.ts";
import { showMemory } from "./memory.ts";
import { showPool } from "./pool.ts";
import { call, change, view } from "./state.ts";

// What came with the last update. The person sees it once.

/** What leads to a new part, if there is something to open. */
const ways: Partial<Record<NewPart["id"], [label: string, open: () => void]>> = {
  talk: ["Try it", () => change({ dialog: "talk" })],
  race: ["Start one", () => change({ dialog: "launch", kind: "race" })],
  memory: ["Open it", showMemory],
  pool: ["Open it", showPool],
  team: ["Show it", () => void call("setLayout", { middle: "team" })],
  plans: ["Show them", () => change({ dialog: "tools" })],
};

const row = ({ id, title, text }: NewPart) => {
  const way = view.desk && ways[id];
  const go = () => {
    void call("sawNew");
    way![1]();
  };
  return h("li", { key: id }, h("p", null, h("b", null, title), text), way && h("button", { type: "button", class: "small", onClick: go }, way[0]));
};

export const newPage = (close: () => void): ComponentChild[] => [
  h("h2", { tabIndex: -1, autofocus: true }, "New since your last update"),
  h("ul", { class: "news" }, view.isNew.map(row)),
  h("div", { class: "actions" }, h("button", { class: "go", onClick: close }, "Go on")),
];
