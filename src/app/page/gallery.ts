import { h, type ComponentChild } from "preact";
import type { AgentView, PictureView } from "../view.ts";
import { agents, change, ui, view } from "./state.ts";

// Pictures of what agents built, so that the person can judge the result without reading any code.

const image = (agent: string, { name, text, width, height }: PictureView) => h("img", { src: `/pictures/${agent}/${name}`, alt: text, width, height });

/** Shows a picture as big as the window can hold. */
export const show = (agent: string, name: string) => change({ dialog: "picture", picture: { agent, name, from: ui.dialog === "race" ? "race" : undefined } });

/** A small one, with room for it from the start. Of a very long page, only the top. A press makes it big. */
export const thumb = (agent: string, picture: PictureView): ComponentChild =>
  h("figure", { key: picture.name, style: { "--ratio": Math.max(0.46, picture.width / picture.height) } },
    h("button", { title: "See it big", onClick: () => show(agent, picture.name) }, image(agent, picture)),
    h("figcaption", null, picture.text));

/** What an agent took for the person, the newest one first. */
export const gallery = ({ id, pictures }: AgentView): ComponentChild => pictures.length > 0 && h("div", { class: "gallery" }, pictures.toReversed().map((picture) => thumb(id, picture)));

/** The pictures that belong together, in the order in which the person sees them: those of an agent, or of everyone in its race. */
function row(agent: string): { agent: AgentView; picture: PictureView }[] {
  const racers = view.desk?.race?.lanes.map(({ racer }) => racer) ?? [];
  const wanted = racers.includes(agent) ? racers : [agent];
  return wanted.flatMap((id) => agents().find((one) => one.id === id) ?? []).flatMap((one) => one.pictures.toReversed().map((picture) => ({ agent: one, picture })));
}

const place = () => {
  const all = row(ui.picture!.agent);
  return { all, at: all.findIndex(({ agent, picture }) => agent.id === ui.picture!.agent && picture.name === ui.picture!.name) };
};

/** Goes to the next picture, or back to the one before. */
export function turn(by: 1 | -1): void {
  const { all, at } = place();
  const next = all[(at + by + all.length) % all.length];
  if (next) change({ picture: { ...ui.picture!, agent: next.agent.id, name: next.picture.name } });
}

/** One picture, big enough to judge. */
export function picturePage(close: () => void): ComponentChild[] {
  const { all, at } = place();
  const now = all[at];
  if (!now) return [h("p", null, "This picture is not there any more."), h("div", { class: "actions" }, h("button", { class: "go", onClick: close }, "Close"))];
  const { agent, picture } = now;
  const { width, height } = picture;
  return [
    h("h2", { tabIndex: -1, autofocus: true }, picture.text),
    h("p", { class: "quiet" }, `By ${agent.name}, ${width} by ${height}${width < 600 ? ", as on a phone" : ""}`),
    // One that is much higher than wide would be too small to see anything, so that one scrolls.
    h("div", { class: `big ${height > 1.6 * width && height > 1000 ? "tall" : ""}`, key: picture.name + agent.id }, image(agent.id, picture)),
    h("div", { class: "actions" },
      h("button", { class: "go", onClick: close }, "Close"),
      all.length > 1 && [h("button", { onClick: () => turn(-1) }, "Previous"), h("button", { onClick: () => turn(1) }, "Next"), h("span", { class: "quiet" }, `${at + 1} of ${all.length}`)]),
  ];
}

/** Shows the newest picture, and says what it is. */
export function showNewest(agent: AgentView | undefined): string {
  const newest = agent?.pictures.at(-1);
  if (!newest) return agent ? `${agent.name} has taken no picture yet.` : "There is no picture yet.";
  show(agent!.id, newest.name);
  return `${newest.text}.`;
}
