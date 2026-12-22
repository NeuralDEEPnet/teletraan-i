import type { AgentView, ToolView } from "../view.ts";
import { agents, view } from "./state.ts";

// The main display. Teletraan I is in the middle. Every tool has its own part of the circle, with its agents in it,
// and the rim there shows whether the tool can be used. The closer an agent is to the middle, the more it needs the person.

const colours = { ink: "#eaf7ff", work: "#86d3ff", faint: "rgba(134,211,255,.3)", hot: "#ffffff", red: "#ff9b8c" };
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
  const shown = tools.filter(({ id, state }) => state !== "not installed" || agents.some(({ provider }) => provider === id));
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

/** Draws on the canvas in this box, and moves the agents' buttons there along, for as long as the box exists. */
export function startDisplay(box: HTMLElement): void {
  const canvas = box.querySelector("canvas")!;
  const pen = canvas.getContext("2d")!;
  /** Lines that never move. They are drawn only once per size. */
  const back = document.createElement("canvas");
  const isCalm = matchMedia("(prefers-reduced-motion: reduce)");
  let [width, height, reach, middleX, middleY, sharpness] = [0, 0, 0, 0, 0, 1];
  let [lastTime, clock] = [0, 0];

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
    box.style.setProperty("--core", `${Math.round(Math.max(84, reach * 0.46))}px`);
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

  function drawRim({ tool, middle, width }: ReturnType<typeof sectors>[number], isSplit: boolean): void {
    const gap = isSplit ? 0.05 : 0;
    const [from, until] = [middle - width / 2 + gap, middle + width / 2 - gap];
    const isWorking = agents().some(({ provider, standing }) => provider === tool.id && standing === "working");
    if (tool.state === "signed out") pen.setLineDash([5, 5]);
    arc(pen, reach + 4, from, until, tool.state === "signed out" ? colours.red : tool.state === "ready" ? "rgba(134,211,255,.75)" : colours.faint, 6);
    pen.setLineDash([]);
    if (isWorking && !isCalm.matches) {
      // A light runs along the rim while its agents work.
      const head = from + ((clock * 0.35) % 1) * (until - from);
      arc(pen, reach + 4, Math.max(from, head - 0.16), head, colours.hot, 6);
    }
    if (isSplit) {
      pen.strokeStyle = "rgba(190,232,255,.45)";
      pen.lineWidth = 1.2;
      pen.beginPath();
      pen.moveTo(...at(0.26, middle + width / 2));
      pen.lineTo(...at(1.03, middle + width / 2));
      pen.stroke();
    }
    writeAround(`${tool.name}: ${{ ready: "ready", looking: "looking", "signed out": "not signed in", "not in this plan": "not in your plan", "not installed": "not installed" }[tool.state]}`, middle, tool.state === "signed out" ? colours.red : colours.ink);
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
  function drawBend(from: Dot, to: Dot): void {
    let [bendX, bendY] = [(from.x + to.x) / 2 - middleX, (from.y + to.y) / 2 - middleY];
    const length = Math.hypot(bendX, bendY) || 1;
    const wanted = Math.max(length, reach * 0.62) / length;
    pen.strokeStyle = colours.red;
    pen.lineWidth = 2;
    pen.setLineDash([2, 6]);
    pen.beginPath();
    pen.moveTo(from.x, from.y);
    pen.quadraticCurveTo(middleX + bendX * wanted, middleY + bendY * wanted, to.x, to.y);
    pen.stroke();
    pen.setLineDash([]);
  }

  /** The line from the middle to an agent: bright when it needs the person, thin when it only works for the coordinator. */
  function drawTie({ agent, angle, x, y }: Dot): void {
    const { standing, onTeam } = agent;
    const isUrgent = standing === "needs you" || standing === "stuck";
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
    pen.drawImage(back, 0, 0, width, height);
    parts.forEach((part) => drawRim(part, parts.length > 1));

    const ease = isCalm.matches ? 1 : 1 - Math.exp(-seconds * 2.6);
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
