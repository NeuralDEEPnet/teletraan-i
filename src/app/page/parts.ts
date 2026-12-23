import { h, type ComponentChild } from "preact";
import type { AgentView } from "../view.ts";

// Small pieces that several screens use.

const line = { fill: "none", stroke: "currentColor" };
const icons = {
  "working": [h("circle", { cx: 8, cy: 8, r: 6.2, ...line, "stroke-width": 1.6, "stroke-dasharray": "26 13" }), h("circle", { cx: 8, cy: 8, r: 3, fill: "currentColor" })],
  "needs you": h("path", { d: "M8 .8 15.2 8 8 15.2.8 8Z", fill: "currentColor" }),
  "stuck": h("path", { d: "M3 3l10 10M13 3 3 13", ...line, "stroke-width": 3.2 }),
  "stopped": h("path", { d: "M3 3h10v10H3Z", ...line, "stroke-width": 2.4 }),
  "in line": h("path", { d: "M4.500 3v10M11.500 3v10", ...line, "stroke-width": 3 }),
  "finished": h("path", { d: "m2 8.600 4 4L14 4", ...line, "stroke-width": 2.6 }),
  "goes public": [h("circle", { cx: 8, cy: 8, r: 6.4, ...line, "stroke-width": 1.6 }), h("path", { d: "M1.600 8h12.800M8 1.600c4 4 4 8.800 0 12.800M8 1.600c-4 4-4 8.800 0 12.800", ...line, "stroke-width": 1.4 })],
  "deletes data": h("path", { d: "M2 4h12M6 4V2h4v2M3.500 4l.8 10h7.400l.8-10M6.500 7v4.500M9.500 7v4.500", ...line, "stroke-width": 1.6 }),
  "may cost money": [h("circle", { cx: 8, cy: 8, r: 6.4, ...line, "stroke-width": 1.6 }), h("path", { d: "M10.400 5.600C9 4.400 5.900 4.600 5.900 6.400c0 2.100 4.400 1.200 4.400 3.300 0 1.900-3.300 2-4.700.6M8 3.300v9.400", ...line, "stroke-width": 1.4 })],
  "can hold sign-ins": [h("circle", { cx: 5.2, cy: 8, r: 3.4, ...line, "stroke-width": 1.8 }), h("path", { d: "M8.600 8h6M12 8v3M14.600 8v2.400", ...line, "stroke-width": 1.8 })],
  "mixes letters that look alike": h("path", { d: "M8 1.600 15 14H1ZM8 6v4.200M8 11.600v1.400", ...line, "stroke-width": 1.7 }),
};
export type IconName = keyof typeof icons;
export const icon = (name: IconName) => h("svg", { class: "icon", viewBox: "0 0 16 16", "aria-hidden": true }, icons[name]);

/** Our own mark: three arcs around a core. The arcs turn while Teletraan I works. */
export const mark = (isTurning = false) =>
  h("svg", { class: "mark", viewBox: "0 0 48 48", "aria-hidden": true },
    h("g", { class: isTurning ? "turning" : "", ...line, "stroke-width": 5 },
      h("path", { d: "M10.500 32.100a16 16 0 0 1 11.200-23.900" }), h("path", { d: "M26.300 8.200a16 16 0 0 1 11.200 23.900" }), h("path", { d: "M34.800 35.800a16 16 0 0 1-21.600 0" })),
    h("circle", { cx: 24, cy: 24, r: 5.5, fill: "currentColor" }));

type Look = AgentView["standing"] | "to look over";
const words: Record<Look, string> = {
  "needs you": "Needs you", "leading": "Leading", "working": "Working", "in line": "In line", "finished": "Finished", "stopped": "Stopped", "stuck": "Stuck", "to look over": "Look it over",
};
/** How an agent looks to the person. Finished work that they have not looked at yet is not over. */
export const lookOf = ({ standing, changes }: AgentView): Look => (standing === "finished" && changes === "to look over" ? "to look over" : standing);
export const wordFor = (agent: AgentView) => words[lookOf(agent)];
export const iconFor = (agent: AgentView) => {
  const look = lookOf(agent);
  return icon(look === "leading" ? "working" : look === "to look over" ? "needs you" : look);
};
/** The look as a class name. */
export const styleOf = (agent: AgentView) => lookOf(agent).replaceAll(" ", "-");

export const pill = (agent: AgentView) => h("span", { class: `standing ${styleOf(agent)}` }, iconFor(agent), wordFor(agent));

/** The first line, for places with room for only one. */
export const firstLine = (text: string): string => text.trim().split("\n")[0]!;

/** Marks `code` and **bold** in one line. */
const inline = (text: string): ComponentChild[] =>
  text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part) => {
    if (/^`[^`]+`$/.test(part)) return h("code", null, part.slice(1, -1));
    return /^\*\*[^*]+\*\*$/.test(part) ? h("b", null, part.slice(2, -2)) : part;
  });

/** Shows what an agent wrote with its headings, lists and code. Everything else stays plain text, links too: an agent could send the person anywhere. */
export function written(text: string): ComponentChild[] {
  const blocks: ComponentChild[] = [];
  const lines = text.trim().split("\n");
  /** Takes the lines from here on that match. */
  const take = (matches: RegExp) => {
    const taken: string[] = [];
    while (lines.length > 0 && matches.test(lines[0]!)) taken.push(lines.shift()!);
    return taken;
  };
  while (lines.length > 0) {
    if (/^\s*```/.test(lines[0]!)) {
      lines.shift();
      const code = take(/^(?!\s*```)/);
      lines.shift();
      blocks.push(h("pre", null, code.join("\n")));
    } else if (/^#{1,6}\s/.test(lines[0]!)) {
      blocks.push(h("h4", null, inline(lines.shift()!.replace(/^#+\s+/, ""))));
    } else if (/^\s*([-*]|\d+[.)])\s/.test(lines[0]!)) {
      const items = take(/^(\s*([-*]|\d+[.)])\s|\s+\S)/);
      blocks.push(h("ul", null, items.map((item) => {
        const [, indent = "", sign = "", rest = ""] = item.match(/^(\s*)([-*]|\d+[.)])?\s*(.*)/)!;
        return h("li", { class: indent.length > 1 ? "deeper" : "" }, h("i", null, /\d/.test(sign) ? sign : sign && "•"), h("span", null, inline(rest)));
      })));
    } else if (/^\s*\|/.test(lines[0]!)) {
      blocks.push(h("pre", null, take(/^\s*\|/).join("\n")));
    } else if (lines[0]!.trim() === "") {
      lines.shift();
    } else {
      blocks.push(h("p", null, inline([lines.shift()!, ...take(/^(?!\s*(```|#{1,6}\s|[-*]\s|\d+[.)]\s|\||$))/)].join("\n"))));
    }
  }
  return blocks;
}

/** A line that moves each time an agent does something, knocks while it waits for the person, and lies flat when it stops. */
const pulses = new Map<string, { points: number[]; kick: number }>();
const length = 44;
export function kick(agent: string): void {
  const pulse = pulses.get(agent);
  if (pulse) pulse.kick = 1.2;
}

let beat = 0;
/** Moves all of those lines one step on. */
export function drawPulses(agents: AgentView[]): void {
  beat++;
  for (const { id, standing } of agents) {
    const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-pulse="${id}"]`);
    if (!canvas?.clientWidth) continue;
    const pulse = pulses.get(id) ?? { points: Array(length).fill(0), kick: 0 };
    pulses.set(id, pulse);
    pulse.kick *= 0.72;
    const isBusy = standing === "working" || standing === "leading";
    const next = standing === "needs you" ? [0, 0.95, -0.5][beat % 11] ?? 0 : isBusy ? (Math.random() - 0.5) * 0.35 + pulse.kick * (beat % 2 ? 1 : -1) : 0;
    pulse.points = [...pulse.points.slice(1), next];
    const [width, height, sharpness] = [canvas.clientWidth, canvas.clientHeight, Math.min(2, devicePixelRatio)];
    if (canvas.width !== Math.round(width * sharpness)) [canvas.width, canvas.height] = [Math.round(width * sharpness), Math.round(height * sharpness)];
    const pen = canvas.getContext("2d")!;
    pen.setTransform(sharpness, 0, 0, sharpness, 0, 0);
    pen.clearRect(0, 0, width, height);
    pen.strokeStyle = getComputedStyle(canvas).color;
    pen.lineWidth = 1.6;
    pen.lineJoin = "round";
    pen.beginPath();
    pulse.points.forEach((point, index) => pen.lineTo((index / (length - 1)) * width, height / 2 - Math.max(-1, Math.min(1, point)) * (height / 2 - 2)));
    pen.stroke();
  }
}
