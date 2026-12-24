import { h, type ComponentChild } from "preact";
import type { PoolRow } from "../view.ts";
import { icon } from "./parts.ts";
import { call, change, ui, view } from "./state.ts";

// The free pool: every AI that the person can use for nothing, in one place, and what happens there to what they send.

/** The one that the person is about to connect. "new" is one that isn't on the list. */
let opened: string | undefined;
let isTrying = false;

const button = (label: string, act: () => void, look = "small") => h("button", { type: "button", class: look, disabled: isTrying, onClick: act }, label);
const open = (id: string | undefined) => {
  opened = id;
  change({ note: "" });
};
/** Does something that can take a moment, and shows that. */
async function busy(act: () => Promise<unknown>): Promise<void> {
  isTrying = true;
  change({ note: "" });
  await act();
  isTrying = false;
  change();
}

const look = ({ state }: PoolRow) => icon(({ ready: "finished", resting: "stopped", off: "stopped", silent: "stopped", "key refused": "needs you", empty: "needs you" } as const)[state]);

function connect(event: Event): void {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const { id = opened!, key, account, url } = Object.fromEntries(new FormData(form)) as Record<string, string>;
  void busy(async () => {
    await call("connectToPool", id, { key, account, url });
    // Without a problem, the key is where it belongs, and has no place on the screen any more.
    if (ui.note) return;
    form.reset();
    opened = undefined;
  });
}

const field = (name: string, label: string, more: object = {}) => [h("label", { for: `pool-${name}` }, label), h("input", { id: `pool-${name}`, name, required: true, autocomplete: "off", spellcheck: false, disabled: isTrying, ...more })];
const problem = () => ui.note && h("p", { class: "advice", role: "alert" }, ui.note);
const ends = (label: string) => h("div", { class: "actions" }, h("button", { class: "go", disabled: isTrying }, isTrying ? "One moment" : label), h("button", { type: "button", onClick: () => open(undefined) }, "Cancel"));

/** What the person reads and fills in before a service gets anything from them. */
const connecting = ({ id, name, about, hasTerms, needs, hasKey, isOwn }: PoolRow) =>
  h("form", { class: "connect", onSubmit: connect },
    about.map((line) => h("p", null, line)),
    h("div", { class: "links" }, hasKey && button("Get a key", () => void call("openPage", "key", id)), hasTerms && button("Read its terms", () => void call("openPage", "terms", id))),
    needs && [...field("account", `Your ${needs.name}`), h("p", null, needs.where)],
    field("key", isOwn ? "Your key, if it needs one" : `Your own key for ${name}`, { type: "password", required: !isOwn, autofocus: true }),
    h("p", null, "It goes into this computer’s keychain. No agent can read it there."),
    problem(),
    ends("Connect"));

function row(one: PoolRow, { isFirst = false, isUrgent = false } = {}): ComponentChild {
  const { id, name, kind, state, standing, privacy, gives, isOn, isOwn, model, models, hasKey } = one;
  const take = (what: "remove" | "first") => () => void busy(() => call("changePool", what, id));
  const join = hasKey || isOwn ? () => open(id) : () => void busy(() => call("connectToPool", id));
  return h("li", { class: `tool ${isOn ? "" : "not-installed"}`, key: id },
    look(one),
    h("div", null, h("b", null, name), h("p", null, state === "off" && gives ? gives : standing), h("p", { class: "privacy" }, privacy)),
    isOn && models.length > 1 && h("select", { "aria-label": `Which model of ${name} goes first`, disabled: isTrying, onChange: (event: Event) => void busy(() => call("changePool", "model", id, (event.currentTarget as HTMLSelectElement).value)) },
      models.map((other) => h("option", { value: other, selected: other === model }, other))),
    isOn && state === "ready" && !isFirst && kind !== "named" && button("Put first", take("first")),
    opened !== id && (state === "key refused" ? button("New key", join, "go") : !isOn && button(hasKey ? "Connect" : "Use it", join, isUrgent ? "go" : "small")),
    isOn && button("Take out", take("remove")),
    opened === id && connecting(one));
}

/** Any other service, by its address. */
const another = () => opened !== "new" ? h("div", { class: "links" }, button("Connect another service", () => open("new"))) :
  h("form", { class: "connect", onSubmit: connect },
    h("p", null, "Most services and programs for AI speak the language of OpenAI. With its address, any of them can join. One on the internet can cost money, so it only gets a job if you name it."),
    field("id", "A short name for it", { placeholder: "my-server", pattern: "[a-z][a-z0-9\\-]*", title: "Small letters, digits and hyphens", autofocus: true }),
    field("url", "Its address", { placeholder: "https://api.example.com/v1" }),
    field("key", "Your key, if it needs one", { type: "password", required: false }),
    problem(),
    ends("Connect"));

export function poolPage(close: () => void): ComponentChild[] {
  const those = (wanted: PoolRow["place"]) => (view.pool ?? []).filter(({ place }) => place === wanted);
  const [inPool, canJoin, missing, named] = [those("in the pool"), those("can join"), those("missing"), those("named")];
  return [
    h("h2", { tabIndex: -1, autofocus: true }, "Free pool"),
    h("p", null, "AIs that cost nothing, in one place. A job goes to the first one that can take it, and on to the next when that one is used up. Most are slower and make more mistakes than Claude Code or Codex, so give them small, clear jobs."),
    !view.pool && h("p", { class: "quiet" }, "Looking for them."),
    view.pool && [
      h("h3", null, inPool.length > 0 ? "In the pool, in this order" : "Nothing is in the pool yet"),
      inPool.length > 0 && h("ol", null, inPool.map((one, index) => row(one, { isFirst: index === 0 }))),
      canJoin.length > 0 && [h("h3", null, "Can join"), h("ul", null, canJoin.map((one) => row(one, { isUrgent: inPool.length === 0 })))],
      missing.length > 0 && [h("h3", null, "On your own computer"), h("p", { class: "quiet" }, `Not found: ${new Intl.ListFormat("en").format(missing.map(({ name }) => name))}. Start one of these programs, and it joins by itself.`), view.poolAdvice && h("p", { class: "quiet" }, view.poolAdvice)],
      h("details", { open: named.some(({ isOn }) => isOn) || undefined }, h("summary", null, "Others, which cost money or are only for a trial"),
        h("p", { class: "quiet" }, "One of these gets a job only if you name it as the model when you launch an agent."), h("ul", null, named.map((one) => row(one)))),
    ],
    another(),
    !opened && problem(),
    h("div", { class: "actions" }, h("button", { type: "button", class: "go", onClick: close }, "Close")),
  ];
}

/** Opens it, and looks again who is there. */
export function showPool(): void {
  opened = undefined;
  change({ dialog: "pool", note: "" });
  void call("lookAtPool");
}
