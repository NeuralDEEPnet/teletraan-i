import { h, type ComponentChild } from "preact";
import type { Note, Scope } from "../../memory.ts";
import { call, change, ui, view } from "./state.ts";

// What Teletraan keeps in mind from one job to the next. The person sees all of it, and has the last word.

const notes = () => view.desk!.memory;
const count = () => notes().here.length + notes().everywhere.length;
const isKept = ({ id }: Note) => [...notes().here, ...notes().everywhere].some((note) => note.id === id);
const button = (label: string, act: () => void) => h("button", { type: "button", class: "small", onClick: act }, label);
const forget = ({ id }: Note) => button("Forget it", () => void call("forgetNote", id));

/** A note where it was made, among what an agent said and did. */
export const noted = (note: Note): ComponentChild =>
  h("div", { class: "notice noted" }, h("p", null, h("b", null, "Keeps in mind: "), note.text), isKept(note) ? forget(note) : h("small", null, "Not any more"));

const from = ({ isOwn, at }: Note) => `${isOwn ? "From you" : "Learned"}, ${new Date(at).toLocaleDateString([], { day: "numeric", month: "long" })}`;

const list = (title: string, scope: Scope) =>
  notes()[scope].length > 0 && [
    h("h3", null, title),
    h("ul", { class: "notes" }, notes()[scope].map((note) =>
      h("li", { key: note.id },
        h("p", null, note.text),
        h("small", null, from(note)),
        scope === "here" ? button("Use in all projects", () => void call("moveNote", note.id, "everywhere")) : button("Only in this project", () => void call("moveNote", note.id, "here")),
        forget(note)))),
  ];

async function add(event: Event): Promise<void> {
  event.preventDefault();
  const box = (event.currentTarget as HTMLFormElement).querySelector("input")!;
  if (box.value.trim() && (await call("remember", box.value))) box.value = "";
}

/** All of it, with what it takes to change it. */
export const memoryPage = (close: () => void): ComponentChild[] => [
  h("h2", { tabIndex: -1, autofocus: true }, "What Teletraan keeps in mind"),
  h("p", null, "Every agent on this computer reads this before it starts, whatever tool it runs on. Teletraan adds what it learns here, and you can add what you like. A note never allows anything."),
  list("In this project", "here"),
  list("In all of your projects", "everywhere"),
  h("form", { onSubmit: add },
    h("label", { for: "note" }, count() > 0 ? "Something else that every agent should know" : "What should every agent know?"),
    h("input", { id: "note", placeholder: "Such as: prices are in cents", autocomplete: "off", spellcheck: false }),
    (notes().problem || ui.note) && h("p", { class: "advice", role: "status" }, notes().problem ?? ui.note),
    h("div", { class: "actions" }, h("button", { class: "go" }, "Keep it in mind"), h("button", { type: "button", onClick: close }, "Close"))),
];

export const showMemory = () => change({ dialog: "memory", note: "" });

/** What Teletraan says about it. A short list is read out, and any list is on the screen. */
export function memoryAloud(): string {
  showMemory();
  const all = [...notes().here, ...notes().everywhere].map(({ text }) => (/[.!?]$/.test(text) ? text : `${text}.`));
  if (all.length === 0) return "Nothing yet. Say, for example: remember that prices are in cents.";
  return all.length > 3 ? `I keep ${all.length} things in mind. Here they are.` : `This is what I keep in mind. ${all.join(" ")}`;
}
