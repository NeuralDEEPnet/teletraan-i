import { z } from "zod";
import { toRead, toTakeOver, type Changes } from "./briefing.ts";
import type { Agent } from "./core.ts";
import type { HostTool, Outcome } from "./types.ts";

// A race: some agents do the same task, each apart from the others. Then someone who did not write it tries to break each
// result, and whoever wrote it gets to mend that. The coordinator chooses last, by what was seen to work. All of this is
// fixed here, so that no model can skip a part.

/** Something that doesn't work, and how somebody saw that. */
export interface Fault {
  what: string;
  proof: string;
}

/** One of those who do the task, and what became of it. */
export interface Lane {
  racer: Agent;
  /** One that is out has nothing that counts. */
  state: "building" | "built" | "in test" | "mending" | "ready" | "out";
  /** Who tests it, or did. */
  tester?: Agent;
  /** What the tester saw. Missing as long as nobody tested it to the end. */
  faults?: Fault[];
  /** What the tester says that it tried. */
  tried?: string;
  /** Why it is out, or what else went wrong. */
  trouble?: string;
  /** What it changed so far, and what it said last. */
  changes?: Changes;
  said?: string;
  /** The tools that had a go at testing it. */
  testedOn: string[];
  /** The coordinator itself stopped it. */
  isCalledOff?: boolean;
}

/** What a race can have the room do. */
export interface Track {
  /** Starts an agent on a task, from what is in that lane. Without a lane, it starts from what the coordinator has. */
  start(task: string, tool: string, lane?: Lane): Agent;
  tell(agent: Agent, text: string): void;
  /** Tells the person how it goes, and in the end what came of it. */
  show(text: string, result?: Result): void;
  /** Wakes the coordinator with all there is to know. */
  report(text: string): void;
}

/** What came of a race, by the tools that ran in it. The log keeps this. */
export interface Result {
  /** A race can have another result later, when the person wants the other one. */
  race: string;
  repo: string;
  tools: string[];
  winner?: string;
}

export interface Rules {
  task: string;
  /** How to see that it is done. */
  check?: string;
  /** What each agent runs on. */
  tools: string[];
}

/** How an agent ended a piece of work. */
export interface End {
  outcome: Outcome;
  message?: string;
  changes?: Changes;
  said?: string;
  isCalledOff?: boolean;
}

const listed = (names: string[]) => new Intl.ListFormat("en").format(names);
const nameOf = ({ racer }: Lane) => racer.name;
const hasResult = ({ state }: Lane) => state !== "out";
const count = (faults: Fault[]) => (faults.length === 0 ? "no fault" : faults.length === 1 ? "1 fault" : `${faults.length} faults`);
const inOneLine = (text: string, most: number) => text.replace(/\s+/g, " ").trim().slice(0, most);

export class Race {
  readonly task: string;
  readonly lanes: Lane[];
  /** Once it doesn't run any more, the coordinator chooses. */
  phase: "running" | "choosing" | "over" = "running";
  winner?: Agent;
  /** What decided it. */
  why?: string;
  readonly #rules: Rules;
  readonly #track: Track;

  constructor(rules: Rules, track: Track) {
    [this.task, this.#rules, this.#track] = [rules.task, rules, track];
    // Whoever comes first in a list is chosen more often, so chance decides about that.
    const tools = rules.tools.map((tool) => ({ tool, place: Math.random() })).toSorted((one, other) => one.place - other.place);
    this.lanes = tools.map(({ tool }) => ({ racer: track.start(forRacer(rules), tool), state: "building", testedOn: [] }));
    track.show(`${listed(this.lanes.map(nameOf))} do the same task, each apart from the other. Then someone else tries to break each result.`);
  }

  #laneOf = (agent: Agent) => this.lanes.find(({ racer, tester }) => racer === agent || tester === agent);

  /** Whether this agent works for the race now, and not for the coordinator. */
  holds = (agent: Agent): boolean => this.phase === "running" && this.#laneOf(agent) !== undefined;

  /** What an agent of the race can do besides its work. */
  toolsOf(agent: Agent): HostTool[] {
    const lane = this.lanes.find(({ tester }) => tester === agent);
    return lane && this.phase === "running" ? [reportTool(lane)] : [];
  }

  /** Has to hear when one of its agents ended a piece of work. */
  ended(agent: Agent, end: End): void {
    const lane = this.#laneOf(agent)!;
    if (agent === lane.racer) this.#built(lane, end);
    else if (lane.state === "in test") this.#tested(lane, end);
    this.#goOn();
  }

  #built(lane: Lane, { outcome, message, changes, said, isCalledOff }: End): void {
    const why = message ?? (outcome === "stopped" ? "The person stopped it." : "It did not say why.");
    Object.assign(lane, { changes: changes ?? lane.changes, said: said ?? lane.said, isCalledOff });
    if (lane.state === "mending") {
      if (outcome !== "completed") lane.trouble = `It did not get to mend all of that. ${why}`;
      lane.state = "ready";
    }
    if (lane.state !== "building") return;
    const hasChanged = lane.changes !== undefined && lane.changes.base !== lane.changes.now;
    lane.state = outcome === "completed" && hasChanged ? "built" : "out";
    if (lane.state === "out") this.#track.show(`${nameOf(lane)} is out of the race. ${(lane.trouble = outcome === "completed" ? "It changed nothing." : why)}`);
  }

  #tested(lane: Lane, { outcome, message, said }: End): void {
    const { racer, tester, faults } = lane;
    // A test counts only if the one who did it came to an end.
    if (!faults && outcome === "failed" && this.#test(lane)) return;
    lane.state = "ready";
    if (!faults) {
      // Some only write it down.
      if (outcome === "completed") lane.tried = said;
      else lane.trouble = `Nobody could test it. ${message ?? `The person stopped ${tester!.name}.`}`;
      return this.#track.show(outcome === "completed" ? `${tester!.name} tested what ${racer.name} did.` : `What ${racer.name} did could not be tested.`);
    }
    this.#track.show(`${tester!.name} found ${count(faults)} in what ${racer.name} did.${faults.length > 0 ? ` ${racer.name} looks into that now.` : ""}`);
    if (faults.length === 0) return;
    lane.state = "mending";
    this.#track.tell(racer, forMending(tester!, faults));
  }

  /** Has someone test it, on another tool than the one it was made with if there is one. Returns whether anyone is left who could. */
  #test(lane: Lane): boolean {
    const others = this.lanes.filter((other) => other !== lane && hasResult(other));
    const tools = [...others.map(({ racer }) => racer.provider), ...this.#rules.tools].filter((tool) => tool !== lane.racer.provider);
    const tool = [...tools, lane.racer.provider].find((tool) => !lane.testedOn.includes(tool));
    if (!tool) return false;
    lane.testedOn.push(tool);
    lane.state = "in test";
    lane.tester = this.#track.start(forTester(this.#rules, lane, others), tool, lane);
    return true;
  }

  /** Does what comes next, once nobody has to be waited for. */
  #goOn(): void {
    const { lanes } = this;
    if (this.phase !== "running" || lanes.some(({ state }) => state === "building")) return;
    const built = lanes.filter(({ state }) => state === "built");
    built.forEach((lane) => this.#test(lane));
    if (built.length > 0) this.#track.show(`${listed(built.map(({ racer, tester }) => `${tester!.name} tests what ${racer.name} did`))}.`);
    if (lanes.some(({ state }) => state === "in test" || state === "mending")) return;
    this.phase = lanes.some(hasResult) ? "choosing" : "over";
    if (lanes.every(({ isCalledOff }) => isCalledOff)) this.#track.show("The race was called off.");
    else this.#track.report(forJudge(lanes));
  }

  /** What the coordinator says about who won. It can think again when the person wants the other one. */
  choose(name: string, why: string): string {
    if (this.phase === "running") throw new Error("The race is still running. You get everything when it is over.");
    const lane = this.lanes.find((lane) => nameOf(lane).toLowerCase() === name.trim().toLowerCase());
    if (!lane && name.trim().toLowerCase() !== "none") throw new Error(`There is no ${name} in this race.`);
    if (lane?.state === "out") throw new Error(`${nameOf(lane)} is out of the race, so it can't win. If nobody won, say "none".`);
    [this.phase, this.winner, this.why] = ["over", lane?.racer, inOneLine(why, 400)];
    const [{ racer }] = this.lanes as [Lane];
    const result = { race: racer.id, repo: racer.repo, tools: this.lanes.map(({ racer }) => racer.provider), winner: lane?.racer.provider };
    this.#track.show(`${lane ? `${nameOf(lane)} wins the race.` : "Nobody wins the race."} ${this.why}`, result);
    return "The person sees that.";
  }

  /** Nobody says who won any more. */
  close(): void {
    this.phase = "over";
  }
}

/** How one of them stands, in a few words. */
export function standingOf({ racer, state, tester, faults, trouble }: Lane): string {
  const found = faults && `${tester!.name} found ${count(faults)}`;
  switch (state) {
    case "building": return "does the task";
    case "built": return "is done, and waits for the test";
    case "in test": return `is tested by ${tester!.name}`;
    case "mending": return `${found}, and ${racer.name} looks into that`;
    case "ready": return !found ? (trouble ? "could not be tested" : `was tested by ${tester!.name}`) : faults.length > 0 ? `${found}, and ${racer.name} looked into that` : found;
    case "out": return `is out: ${trouble}`;
  }
}

/** How often each tool won, the best one first. Takes the results in the order in which they came. */
export function scores(results: Result[]): { tool: string; won: number; ran: number }[] {
  const last = [...new Map(results.map((result) => [result.race, result])).values()];
  // One that races against itself can't lose.
  const real = last.filter(({ tools }) => new Set(tools).size > 1);
  const count = (tool: string) => ({ tool, won: real.filter(({ winner }) => winner === tool).length, ran: real.filter(({ tools }) => tools.includes(tool)).length });
  return [...new Set(real.flatMap(({ tools }) => tools))].map(count).toSorted((one, other) => other.won - one.won);
}

// ---------- What agents hear ----------

const checked = ({ check }: Rules) => (check ? [`How it is checked: ${check}`] : []);

const forRacer = (rules: Rules) => [
  rules.task,
  ...checked(rules),
  "Another agent does the same task right now, apart from you, and only the better result counts. Then somebody else tests yours, and tries to break it. So see to it that it works in real use, also when something goes wrong, and add tests that show that. Change nothing that the task doesn't need.",
].join("\n\n");

const forTester = (rules: Rules, { racer: { name }, changes }: Lane, others: Lane[]) => [
  `Test what ${name} did, and try to break it: ${inOneLine(rules.task, 100)}`,
  `Your copy holds what ${name} did. This was the whole task:\n${rules.task}`,
  ...checked(rules),
  `To see what ${name} changed: ${toRead(changes!)}`,
  ...others.map((other) => `${nameOf(other)} did the same task in another way. To see that: ${toRead(other.changes!)}\nIf there are tests that also fit here, put them into your copy and run them. One that only fails because something has another name or place is no fault.`),
  "Use it as a person would, and not only through its own tests. Do what the task says first, then try empty, wrong, odd and very big input, and what worked before.",
  "Don't mend anything. Your copy is thrown away, and only your report counts. A fault is something that you saw go wrong and can show again, and never a matter of taste. When you are done, call report_faults once, also if you found nothing.",
].join("\n\n");

const inList = (faults: Fault[]) => faults.map(({ what, proof }, index) => `${index + 1}. ${what}\n   Seen like this: ${proof.replaceAll("\n", "\n   ")}`).join("\n");

const forMending = ({ name }: Agent, faults: Fault[]) => [
  `${name} tested what you did, and saw this go wrong:`,
  inList(faults),
  "Look into each of these yourself. Mend what is right, and add a test for it. If something is not a fault, leave it as it is and say why. Then run all tests again, and end with a short report.",
].join("\n\n");

function about(lane: Lane): string {
  const { racer: { name }, state, tester, faults, tried, trouble, said, changes } = lane;
  const isOut = state === "out";
  return [
    `# ${name}`,
    isOut && `It is out: ${trouble}`,
    said && `What it said last:\n${said}`,
    changes && changes.base !== changes.now && [`What it changed:\n${changes.summary.trimEnd()}`, `To read that: ${toRead(changes)}`, `To take it into your copy: ${toTakeOver(changes)}`].join("\n"),
    faults && `${tester!.name} tested it, and saw ${faults.length > 0 ? `this go wrong before ${name} looked into it:\n${inList(faults)}` : "nothing go wrong."}`,
    tried && `What ${tester!.name} says about the test:\n${tried}`,
    !isOut && trouble,
  ].filter(Boolean).join("\n\n");
}

const howToChoose = `# What to do now
- Read each result yourself before you decide. What an agent says about its own work is no proof, and neither is a long report.
- If you have take_picture and the results can be seen in a browser, take the same pictures of each with "agent", and compare what a person would see.
- What does the task best comes first. Then come faults that are still there, then how well it fits this project. Of two that are equal, take the smaller one.
- Take the winner into your copy. From another one, take over only what the winner lacks and what is clearly better, such as a test.
- Run the tests, and see for yourself that the faults are gone. If something is still wrong, mend it, or have the winner do it.
- Then call name_winner, and tell the person in a few words what decided it.`;

/** Everything there is to know about each result. It leaves out the tools, because a model likes what a model of its own kind made. */
const forJudge = (lanes: Lane[]) => [
  "The race is run. Each of these did the task apart from the others.",
  ...lanes.map(about),
  lanes.some(hasResult) ? howToChoose : "Nobody has a result that counts. Tell the person why, and what you would do now. Don't start this again unless they ask for it.",
].join("\n\n");

/** The commands in there, word for word. */
export const commandsOf = (lanes: Lane[]): string[] => lanes.flatMap(({ changes }) => (changes ? [toRead(changes), toTakeOver(changes)] : []));

const reportTool = (lane: Lane): HostTool => ({
  name: "report_faults",
  description: "Hands in what you found. Call it once, when you are done, also if you found nothing.",
  input: {
    tried: z.string().describe("What you tried, and what worked, in two or three short sentences"),
    faults: z.array(z.object({
      what: z.string().describe("What goes wrong, and for whom, in one sentence"),
      proof: z.string().describe("The exact steps or command, what came out, and what should have come out"),
    })).max(10).describe("The worst one first. Empty if you found nothing"),
  },
  async run({ tried, faults }: { tried: string; faults: Fault[] }) {
    Object.assign(lane, { tried: tried.trim().slice(0, 2000), faults: faults.map(({ what, proof }) => ({ what: inOneLine(what, 400), proof: proof.trim().slice(0, 2000) })) });
    return "Thank you. End your turn now.";
  },
});
