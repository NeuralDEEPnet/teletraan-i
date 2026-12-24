import { h } from "preact";
import { showPool } from "./pool.ts";
import { call, change, ui, view } from "./state.ts";

// What comes up above the desk: the log, or the command line.

let found: { at: string; text: string }[] = [];
/** Finds what fits the words in the box, which can be none. */
export async function search(words = document.querySelector<HTMLInputElement>("#search")?.value ?? ""): Promise<void> {
  found = (await call("searchLog", words)) ?? [];
  change();
}

const typedBefore: string[] = [];
let back = 0;
async function type(event: Event): Promise<void> {
  event.preventDefault();
  const box = (event.currentTarget as HTMLFormElement).querySelector("input")!;
  const line = box.value.trim();
  if (!line) return;
  box.value = "";
  // A key has no place in a line that stays on the screen.
  const isConnecting = /^(?:\/pool\s+add(?=\s|$)|pool\s+add(?:\s+\S+){0,3}$)/i.test(line);
  const [name = "", address = "", ...rest] = isConnecting ? line.split(/\s+/).slice(2) : [];
  const [isName, isAddress] = [/^(?!.*[a-z0-9]{20})[a-z][a-z0-9-]{0,40}$/.test(name), /^https?:/i.test(address)];
  const isKey = (name !== "" && !isName) || (address !== "" && !isAddress) || rest.length > 0;
  const shown = isKey ? ["/pool add", isName && name, isAddress && address].filter(Boolean).join(" ") : line;
  typedBefore.push(shown);
  back = 0;
  change({ lines: [...ui.lines, { typed: true, text: shown }] });
  if (isConnecting || /^\/?pool$/.test(line)) {
    showPool();
    if (isKey) change({ note: "A key only belongs in the box for it, which opens with Connect. If you just typed one, delete it in your account there, and make a new one." });
    return;
  }
  const login = line.match(/^\/?login\b\s*(\S*)/);
  if (login) {
    if (view.tools.some(({ id, setUp }) => id === login[1] && setUp)) return showPool();
    const isGitHub = login[1] === "github";
    if (isGitHub) void call("signIn", "github");
    else view.tools.filter(({ id, state, setUp }) => (login[1] ? id === login[1] : state === "signed out" && !setUp)).forEach(({ id }) => void call("signIn", id));
    return change({ lines: [...ui.lines, { typed: false, text: isGitHub ? "The code for GitHub is on the screen called Builds." : "Finish signing in, in your browser." }] });
  }
  const text = (await call("type", line)) ?? "";
  change({ lines: [...ui.lines, ...(text ? [{ typed: false, text }] : [])] });
}
/** Brings back what was typed before, with the arrow keys. */
function recall(event: KeyboardEvent): void {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  back = Math.max(0, Math.min(typedBefore.length, back + (event.key === "ArrowUp" ? 1 : -1)));
  (event.currentTarget as HTMLInputElement).value = back > 0 ? typedBefore.at(-back)! : "";
}

export const drawer = () =>
  h("section", { class: "screen drawer", key: ui.drawer, "aria-label": ui.drawer === "log" ? "Log" : "Command line" },
    h("header", null,
      h("h2", null, ui.drawer === "log" ? "Log" : "Command line"),
      ui.drawer === "log" && h("input", { id: "search", placeholder: "Search everything that ever happened", "aria-label": "Search the log", spellcheck: false, onInput: () => void search() }),
      h("button", { class: "small", onClick: () => change({ drawer: undefined }) }, "Close")),
    ui.drawer === "log"
      ? h("div", { class: "lines", "data-follow": true }, found.map(({ at, text }) => h("p", null, h("time", null, new Date(at).toLocaleString()), text)), found.length === 0 && h("p", null, "Nothing in the log matches that."))
      : [
          h("div", { class: "lines", "data-follow": true }, ui.lines.length === 0 && h("p", null, "Everything the app can do works here too, with the same commands as in your terminal. Type /help to see them."), ui.lines.map(({ typed, text }) => h("p", { class: typed ? "typed" : "" }, text))),
          h("form", { onSubmit: type }, h("span", null, "teletraan"), h("input", { id: "command", "aria-label": "Command", spellcheck: false, autocomplete: "off", onKeyDown: recall })),
        ]);

export function toggleDrawer(which: "log" | "command"): void {
  change({ drawer: ui.drawer === which ? undefined : which });
  if (ui.drawer === "log") void search();
  requestAnimationFrame(() => document.querySelector<HTMLElement>(".drawer input")?.focus());
}
