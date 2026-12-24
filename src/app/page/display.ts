import type { AgentView, ToolView } from "../view.ts";
import { levels } from "./sound.ts";
import { agents, ui, view } from "./state.ts";

// The main display. Teletraan I is in the middle. Every tool has its own part of the circle, with its agents in it, and the
// rim there shows how much is left of the person's plan. The closer an agent is to the middle, the more it needs the person.

const colours = { amber: "#ffb95c", ink: "#eaf7ff", work: "#86d3ff", faint: "rgba(134,211,255,.3)", hot: "#ffffff", red: "#ff9b8c" };
const turn = Math.PI * 2;
const rings = [0.43, 0.69, 0.85];

/** How far from the middle an agent belongs, where 1 is the rim. */
export function distance({ standing, changes }: AgentView): number {
  if (standing === "needs you" || standing === "stuck") return 0.43;
  if (standing === "finished" && changes === "to look over") return 0.56;
  return standing === "working" || standing === "in line" ? 0.69 : 0.85;
}

/** The part of the circle that each tool gets: the angle of its middle, and how wide it is. */
export function sectors(tools: ToolView[], agents: AgentView[]): { tool: ToolView; middle: number; width: number }[] {
  // Nobody misses the free pool before it is set up.
  const isThere = ({ state, setUp }: ToolView) => state !== "not installed" && !(setUp && state === "signed out");
  const shown = tools.filter((tool) => isThere(tool) || agents.some(({ provider }) => provider === tool.id));
  const width = turn / Math.max(1, shown.length);
  // They start at the top and go around to the left.
  return shown.map((tool, index) => ({ tool, middle: -turn / 4 - width * (index + 0.5), width }));
}

/** Where agents stand next to each other in their part of the circle. */
export function spread(count: number, index: number, width: number): number {
  if (width === turn) return (turn / count) * index;
  const room = Math.min(width * 0.72, (count - 1) * 0.6);
  return count > 1 ? (index / (count - 1) - 0.5) * room : 0;
}

interface Dot {
  agent: AgentView;
  /** Where it is, and where it is going. */
  angle: number;
  radius: number;
  toAngle: number;
  toRadius: number;
  x: number;
  y: number;
}

interface Spark {
  dot: Dot;
  /** Whether it goes from the middle to the agent, or back. */
  isOutward: boolean;
  colour: string;
  /** From 0 to 1. */
  way: number;
}

const dots = new Map<string, Dot>();
let sparks: Spark[] = [];
/** A ring that runs outward when everything is told to stop, from 0 to 1. */
let wave = 1;

/** Shows a message or an answer on its way between the middle and an agent. */
export function spark(agent: string, isOutward: boolean, isBad = false): void {
  const dot = dots.get(agent);
  if (dot) sparks.push({ dot, isOutward, colour: isBad ? colours.red : colours.hot, way: 0 });
}
export const sendWave = () => (wave = 0);

/** When the lines start to appear. That happens once per window, after the doors in front of the screen opened. */
let begun: number | undefined;
/** How far something is that starts and ends at these parts of the way. Slower towards its end. */
const partOf = (way: number, start: number, end: number) => 1 - (1 - Math.min(1, Math.max(0, (way - start) / (end - start)))) ** 3;

/** Draws on the canvas in this box, and moves the agents' buttons there along, for as long as the box exists. */
export function startDisplay(box: HTMLElement): void {
  const canvas = box.querySelector("canvas")!;
  const pen = canvas.getContext("2d")!;
  /** Lines that never move. They are drawn only once per size. */
  const back = document.createElement("canvas");
  const isCalm = matchMedia("(prefers-reduced-motion: reduce)");
  let [width, height, reach, middleX, middleY, sharpness] = [0, 0, 0, 0, 0, 1];
  let [lastTime, clock, core] = [0, 0, 0];
  /** What each tool's rim shows now, from 0 to 1. */
  const rims = new Map<string, number>();
  /** How long each of the bars around the middle is, from 0 to 1. */
  const bars = new Array<number>(28).fill(0);

  const at = (radius: number, angle: number): [number, number] => [middleX + reach * radius * Math.cos(angle), middleY + reach * radius * Math.sin(angle)];
  const arc = (to: CanvasRenderingContext2D, radius: number, from: number, until: number, colour: string, thickness: number) => {
    to.strokeStyle = colour;
    to.lineWidth = thickness;
    to.beginPath();
    to.arc(middleX, middleY, radius, from, until);
    to.stroke();
  };

  function fit(): void {
    [width, height, sharpness] = [box.clientWidth, box.clientHeight, Math.min(2, devicePixelRatio)];
    [reach, middleX, middleY] = [Math.min(width, height) / 2 - 34, width / 2, height / 2];
    for (const sheet of [canvas, back]) [sheet.width, sheet.height] = [width * sharpness, height * sharpness];
    core = Math.round(Math.max(84, reach * 0.46));
    box.style.setProperty("--core", `${core}px`);
    box.classList.toggle("tight", reach < 190);
    drawBack();
  }

  function drawBack(): void {
    const pen = back.getContext("2d")!;
    pen.setTransform(sharpness, 0, 0, sharpness, 0, 0);
    pen.fillStyle = "rgba(4,24,48,.42)";
    pen.beginPath();
    pen.arc(middleX, middleY, Math.max(0, reach), 0, turn);
    pen.fill();
    rings.forEach((ring, index) => arc(pen, reach * ring, 0, turn, `rgba(170,224,255,${0.5 - index * 0.14})`, 1.2));
    for (let mark = 0; mark < 180; mark++) {
      const [isBig, angle] = [mark % 5 === 0, (mark / 180) * turn];
      pen.strokeStyle = `rgba(190,232,255,${isBig ? 0.6 : 0.3})`;
      pen.lineWidth = 1;
      pen.beginPath();
      pen.moveTo(...at(isBig ? 0.945 : 0.965, angle));
      pen.lineTo(...at(0.985, angle));
      pen.stroke();
    }
  }

  /** Writes along the rim. In the lower half the letters stand the other way up, so that they can be read. */
  function writeAround(text: string, angle: number, colour: string): void {
    const isLow = Math.sin(angle) > 0.5;
    const direction = isLow ? -1 : 1;
    const radius = reach + 21;
    pen.font = "14px B612, sans-serif";
    pen.fillStyle = colour;
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    const widths = [...text].map((letter) => pen.measureText(letter).width + 0.4);
    let spot = angle - (direction * widths.reduce((sum, width) => sum + width, 0)) / radius / 2;
    [...text].forEach((letter, index) => {
      const half = (direction * widths[index]!) / radius / 2;
      spot += half;
      pen.save();
      pen.translate(middleX + radius * Math.cos(spot), middleY + radius * Math.sin(spot));
      pen.rotate(spot + (isLow ? -turn / 4 : turn / 4));
      pen.fillText(letter, 0, 0);
      pen.restore();
      spot += half;
    });
  }

  /** The rim of one tool. It is bright from the bottom up, as far as there is something left of the person's plan. */
  function drawRim({ tool, middle, width }: ReturnType<typeof sectors>[number], isSplit: boolean, rise: number, ease: number): void {
    const gap = isSplit ? 0.05 : 0;
    const [from, until] = [middle - width / 2 + gap, middle + width / 2 - gap];
    const isWorking = agents().some(({ provider, standing }) => provider === tool.id && standing === "working");
    const { percent } = tool.left ?? { percent: 100 };
    const share = percent / 100;
    const level = rims.get(tool.id) ?? share;
    rims.set(tool.id, level + (share - level) * ease);
    const [length, isFromStart] = [(until - from) * level * rise, Math.sin(from) > Math.sin(until)];
    const start = isFromStart ? from : until - length;
    const top = isFromStart ? from + length : start;
    if (tool.state === "ready") {
      arc(pen, reach + 4, from, until, "rgba(134,211,255,.2)", 6);
      arc(pen, reach + 4, start, start + length, percent < 10 ? colours.red : "rgba(134,211,255,.75)", 6);
      if (percent < 100) arc(pen, reach + 4, top - 0.008, top + 0.008, colours.hot, 14);
    } else {
      if (tool.state === "signed out") pen.setLineDash([5, 5]);
      arc(pen, reach + 4, from, until, tool.state === "signed out" ? colours.red : colours.faint, 6);
      pen.setLineDash([]);
    }
    if (isWorking && !isCalm.matches) {
      // A light runs along the rim while its agents work.
      const way = (clock * 0.35) % 1;
      const head = isFromStart ? start + way * length : start + length - way * length;
      arc(pen, reach + 4, Math.max(start, head - 0.08), Math.min(start + length, head + 0.08), colours.hot, 6);
    }
    if (isSplit) {
      pen.strokeStyle = "rgba(190,232,255,.45)";
      pen.lineWidth = 1.2;
      pen.beginPath();
      pen.moveTo(...at(0.26, middle + width / 2));
      pen.lineTo(...at(1.03, middle + width / 2));
      pen.stroke();
    }
    const ready = !tool.left ? "ready" : percent > 0 ? `${percent}% left` : "used up";
    pen.globalAlpha = rise;
    writeAround(`${tool.name}: ${{ ready, looking: "looking", "signed out": "not signed in", "not in this plan": "not in your plan", "not installed": "not installed" }[tool.state]}`, middle, tool.state === "signed out" || percent < 10 ? colours.red : colours.ink);
    pen.globalAlpha = 1;
  }

  /** Around the middle: the time until autopilot goes on, and a dot for each step that it still takes. */
  function drawAutopilot(): void {
    const { left = 0, plan } = view.desk?.autopilot ?? {};
    const [radius, count] = [core / 2 + 8, Math.min(left, 12)];
    pen.fillStyle = colours.hot;
    for (let step = 0; step < count; step++) {
      const angle = -turn / 4 + ((step - (count - 1) / 2) * 13) / (radius + 12);
      pen.beginPath();
      pen.arc(middleX + (radius + 12) * Math.cos(angle), middleY + (radius + 12) * Math.sin(angle), 3, 0, turn);
      pen.fill();
    }
    if (!plan) return;
    // The last ten seconds run down.
    const rest = Math.min(1, Math.max(0, (plan.at - Date.now()) / 10_000));
    arc(pen, radius, 0, turn, colours.faint, 5);
    arc(pen, radius, -turn / 4, -turn / 4 + turn * rest, colours.hot, 5);
  }

  /** Around the middle: bars that move with whoever talks. White is the person, and amber is a voice of ours. */
  function drawVoice(seconds: number): boolean {
    const { levels: heard, isPerson } = levels(bars.length) ?? {};
    // They jump up at once, and sink slowly.
    bars.forEach((bar, index) => (bars[index] = Math.max(heard?.[index] ?? 0, bar - seconds * 3)));
    const radius = core / 2 + 9;
    if (ui.talk === "starting" || ui.talk === "understanding") {
      const from = isCalm.matches ? 0 : clock * 5;
      arc(pen, radius, 0, turn, colours.faint, 5);
      arc(pen, radius, from, from + 1.9, colours.hot, 5);
      return true;
    }
    if (!ui.talk && !heard && bars.every((bar) => bar === 0)) return false;
    pen.strokeStyle = isPerson ?? ui.talk ? colours.hot : colours.amber;
    pen.lineWidth = Math.max(2.5, (radius * turn) / bars.length / 2 / 2.1);
    pen.lineCap = "round";
    pen.beginPath();
    bars.forEach((bar, index) => {
      // The same on both sides, with the deepest sounds at the bottom.
      for (const side of [-1, 1]) {
        const angle = turn / 4 + (side * (index + 0.5) * turn) / 2 / bars.length;
        const length = 1 + bar * reach * 0.17;
        pen.moveTo(middleX + radius * Math.cos(angle), middleY + radius * Math.sin(angle));
        pen.lineTo(middleX + (radius + length) * Math.cos(angle), middleY + (radius + length) * Math.sin(angle));
      }
    });
    pen.stroke();
    pen.lineCap = "butt";
    return true;
  }

  /** Gives every agent its place. A new one flies out from the middle. */
  function place(): ReturnType<typeof sectors> {
    const team = agents().filter(({ coordinates }) => !coordinates);
    const parts = sectors(view.tools, team);
    for (const { tool, middle, width } of parts) {
      const here = team.filter(({ provider }) => provider === tool.id);
      here.forEach((agent, index) => {
        const goal = { agent, toAngle: middle + spread(here.length, index, width), toRadius: distance(agent) };
        const dot = dots.get(agent.id);
        if (dot) Object.assign(dot, goal);
        else dots.set(agent.id, { ...goal, angle: goal.toAngle, radius: 0.24, x: 0, y: 0 });
      });
    }
    for (const id of dots.keys()) if (!team.some((agent) => agent.id === id)) dots.delete(id);
    return parts;
  }

  /** A line between two agents, bent around the middle so that it doesn't cross what is written there. */
  function drawBend(from: Dot, to: Dot, colour = colours.red, move = 0): void {
    let [bendX, bendY] = [(from.x + to.x) / 2 - middleX, (from.y + to.y) / 2 - middleY];
    const length = Math.hypot(bendX, bendY) || 1;
    const wanted = Math.max(length, reach * 0.62) / length;
    pen.strokeStyle = colour;
    pen.lineWidth = 2;
    pen.setLineDash([2, 6]);
    pen.lineDashOffset = isCalm.matches ? 0 : clock * move;
    pen.beginPath();
    pen.moveTo(from.x, from.y);
    pen.quadraticCurveTo(middleX + bendX * wanted, middleY + bendY * wanted, to.x, to.y);
    pen.stroke();
    pen.setLineDash([]);
  }

  /** The line from the middle to an agent: bright when it needs the person, thin when it only works for the coordinator. */
  function drawTie(dot: Dot): void {
    const { agent: { standing, onTeam }, angle, x, y } = dot;
    const isUrgent = standing === "needs you" || standing === "stuck";
    // In a race, a line leads from someone who tests to what they test.
    const tested = standing === "working" && dots.get(view.desk?.race?.lanes.find(({ tester }) => tester === dot.agent.id)?.racer ?? "");
    if (tested) return drawBend(dot, tested, colours.hot, -20);
    if (!isUrgent && !(onTeam && standing === "working")) return;
    pen.strokeStyle = standing === "needs you" ? colours.hot : standing === "stuck" ? colours.red : colours.faint;
    pen.lineWidth = isUrgent ? 3 : 1.5;
    pen.setLineDash(isUrgent ? [9, 6] : [3, 5]);
    pen.lineDashOffset = isCalm.matches ? 0 : clock * (standing === "needs you" ? -26 : -12);
    pen.beginPath();
    pen.moveTo(x, y);
    pen.lineTo(...at(0.23, angle));
    pen.stroke();
    pen.setLineDash([]);
  }

  function drawDot({ agent: { standing }, x, y }: Dot): void {
    if (standing !== "needs you" && standing !== "working") return;
    const isUrgent = standing === "needs you";
    const size = isUrgent ? 40 + (isCalm.matches ? 0 : Math.sin(clock * 2.4) * 6) : 24;
    const glow = pen.createRadialGradient(x, y, 0, x, y, size);
    glow.addColorStop(0, isUrgent ? "rgba(255,255,255,.55)" : "rgba(134,211,255,.4)");
    glow.addColorStop(1, "rgba(134,211,255,0)");
    pen.fillStyle = glow;
    pen.beginPath();
    pen.arc(x, y, size, 0, turn);
    pen.fill();
    if (isUrgent) return;
    pen.lineWidth = 3;
    for (const [from, length, colour] of [[0, turn, colours.faint], [clock * 1.6, 1.7, colours.hot]] as const) {
      pen.strokeStyle = colour;
      pen.beginPath();
      pen.arc(x, y, 14, from, from + length);
      pen.stroke();
    }
  }

  /** Moves the agent's button to its dot. Its name goes to the side that leads away from the middle, if it stays inside the circle there. */
  function moveButton({ agent, x, y, toAngle }: Dot): void {
    const button = box.querySelector<HTMLElement>(`[data-agent="${agent.id}"]`);
    if (!button) return;
    const label = button.querySelector("span")!;
    const [fromX, fromY, isUpper] = [x - middleX, y - middleY, y < middleY];
    const fits = (sideways: number, down: number, limit: number) => Math.hypot(Math.abs(fromX) + sideways, fromY + down) < reach * limit;
    // Better a name across the rim than two names across each other.
    const away = fits(0, isUpper ? -58 : 58, 1.12) ? isUpper : !isUpper;
    button.dataset.side = Math.abs(Math.cos(toAngle)) < 0.3 || !fits(24 + label.offsetWidth, 0, 0.96) ? (away ? "up" : "down") : fromX < 0 ? "left" : "right";
    button.style.transform = `translate(${(x - 22).toFixed(1)}px, ${(y - 22).toFixed(1)}px)`;
  }

  function frame(now: number): void {
    if (!box.isConnected) return;
    requestAnimationFrame(frame);
    // Often enough to look smooth. More would only use up the battery.
    const [passed, pause] = [now - lastTime, isCalm.matches ? 400 : 33];
    if (passed < pause - 4 || reach < 40) return;
    lastTime = now;
    const seconds = Math.min(0.1, passed / 1000);
    clock += seconds;

    const parts = place();
    pen.setTransform(sharpness, 0, 0, sharpness, 0, 0);
    pen.clearRect(0, 0, width, height);
    const ease = isCalm.matches ? 1 : 1 - Math.exp(-seconds * 2.6);
    begun ??= now + 450;
    const awake = isCalm.matches ? 1 : Math.min(1, Math.max(0, (now - begun) / 1900));
    pen.save();
    if (awake < 1) {
      // At first, the lines spread from the middle.
      const front = reach * 1.05 * partOf(awake, 0, 0.6);
      arc(pen, front, 0, turn, `rgba(234,247,255,${0.9 * (1 - partOf(awake, 0, 0.7))})`, 5);
      pen.beginPath();
      pen.arc(middleX, middleY, front, 0, turn);
      pen.clip();
    }
    pen.drawImage(back, 0, 0, width, height);
    pen.restore();
    parts.forEach((part) => drawRim(part, parts.length > 1, partOf(awake, 0.3, 1), ease));
    if (!drawVoice(seconds)) drawAutopilot();

    for (const dot of dots.values()) {
      dot.radius += (dot.toRadius - dot.radius) * ease;
      dot.angle += (dot.toAngle - dot.angle) * ease;
      [dot.x, dot.y] = at(dot.radius, dot.angle);
    }
    for (const { names } of view.desk?.clashes ?? []) {
      const [first, second] = names.map((name) => [...dots.values()].find(({ agent }) => agent.name === name));
      if (first && second) drawBend(first, second);
    }
    dots.forEach(drawTie);
    dots.forEach(drawDot);
    dots.forEach(moveButton);

    sparks = isCalm.matches ? [] : sparks.filter((spark) => (spark.way += seconds * 1.3) < 1);
    for (const { dot, isOutward, colour, way } of sparks) {
      const spot = (part: number) => at(0.24 + (dot.radius - 0.24) * (isOutward ? part : 1 - part), dot.angle);
      pen.globalAlpha = 1 - way * 0.5;
      pen.strokeStyle = colour;
      pen.lineWidth = 4;
      pen.lineCap = "round";
      pen.beginPath();
      pen.moveTo(...spot(Math.max(0, way - 0.2)));
      pen.lineTo(...spot(way));
      pen.stroke();
      pen.lineCap = "butt";
      pen.globalAlpha = 1;
    }
    if (wave >= 1 || isCalm.matches) return;
    wave += seconds * 1.1;
    pen.globalAlpha = Math.max(0, 1 - wave);
    arc(pen, reach * (0.2 + 0.8 * wave), 0, turn, colours.red, 7);
    pen.globalAlpha = 1;
  }

  new ResizeObserver(fit).observe(box);
  requestAnimationFrame(frame);
}
