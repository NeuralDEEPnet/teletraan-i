import { h } from "preact";
import { agents, call, view } from "./state.ts";
import type { Layout } from "../view.ts";

// The gaps between the panes, which the person can drag, and what is in the middle.

/** The least width of each side, and how much the middle keeps. */
const least = { left: 230, right: 320, middle: 260 };

type Side = "left" | "right";
const pane = (side: Side) => document.querySelector<HTMLElement>(side === "left" ? "main > .agents" : "main > .panel");

/** How wide the column of that side is now, which includes the room around it. */
function column(side: Side): number {
  const element = pane(side);
  if (!element) return 0;
  const { marginLeft, marginRight } = getComputedStyle(element);
  return element.offsetWidth + parseFloat(marginLeft) + parseFloat(marginRight);
}

function set(side: Side, width: number): number {
  const main = document.querySelector<HTMLElement>("main")!;
  // The gaps and the edge of the window take room, too.
  const around = 2 * 16 + 2 * parseFloat(getComputedStyle(main).paddingLeft);
  const kept = Math.round(Math.max(least[side], Math.min(width, main.clientWidth - around - column(side === "left" ? "right" : "left") - least.middle)));
  main.style.setProperty(`--${side}`, `${kept}px`);
  return kept;
}

const keep = (side: Side, width: number) => void call("setLayout", { [side]: width });

function reset(side: Side): void {
  document.querySelector<HTMLElement>("main")!.style.removeProperty(`--${side}`);
  keep(side, 0);
}

function drag(side: Side, start: PointerEvent): void {
  start.preventDefault();
  const handle = start.currentTarget as HTMLElement;
  const from = column(side);
  let width = from;
  handle.setPointerCapture(start.pointerId);
  const move = (event: PointerEvent) => (width = set(side, from + (side === "left" ? 1 : -1) * (event.clientX - start.clientX)));
  const end = () => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("lostpointercapture", end);
    if (width !== from) keep(side, width);
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("lostpointercapture", end);
}

function press(side: Side, event: KeyboardEvent): void {
  const by = { ArrowLeft: -24, ArrowRight: 24 }[event.key];
  if (event.key === "Home" || event.key === "Enter") return reset(side);
  if (by === undefined) return;
  event.preventDefault();
  keep(side, set(side, column(side) + (side === "left" ? by : -by)));
}

export const splitter = (side: Side) =>
  h("div", {
    class: `splitter ${side}`, role: "separator", tabIndex: 0, "aria-orientation": "vertical",
    "aria-label": side === "left" ? "Width of the agents" : "Width of the panel",
    title: "Drag to resize, or use the arrow keys. Press twice to put it back.",
    onPointerDown: (event: PointerEvent) => drag(side, event),
    onKeyDown: (event: KeyboardEvent) => press(side, event),
    onDblClick: () => reset(side),
  });

/** The widths that the person chose, as the style of the three panes. */
export const widths = (): string =>
  (["left", "right"] as const).flatMap((side) => (view.look[side] ? `--${side}: ${view.look[side]}px` : [])).join("; ");

/** Unless the person chose, the board takes over as soon as there are agents to hold next to each other. */
export const middleView = (): NonNullable<Layout["middle"]> =>
  view.look.middle ?? (agents().filter(({ coordinates }) => !coordinates).length > 1 ? "team" : "map");

export const switchMiddle = (): void => void call("setLayout", { middle: middleView() === "map" ? "team" : "map" });
