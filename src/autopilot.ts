import type { Agent, ControlRoom, Entry } from "./core.ts";
import { timeOf } from "./plan.ts";
import { keepChanges } from "./workspace.ts";

export interface AutopilotOptions {
  /** How long the person has to say no to a step, in seconds. */
  pause?: number;
  /** How long a request waits for the person before the agent goes on without it, in minutes. */
  patience?: number;
  /** Something that comes before the coordinator's own ideas, such as a build that failed. */
  urgent?: () => { title: string; order: () => Promise<string> } | undefined;
  /** Whether something is still under way that could need a hand, such as a build. */
  isAwaiting?: () => boolean;
  /** Called when it plans something, and when it no longer does. */
  onChange?: () => void;
}

/**
 * Goes on for the person: with a build that failed, or the coordinator's first idea when it is finished, and with
 * another tool when a plan is used up. It can say no to a request, and never yes.
 */
export class Autopilot {
  readonly #room: ControlRoom;
  readonly #options: AutopilotOptions;
  isOn = false;
  /** How many steps it still begins. */
  left = 0;
  /** What it does next, and when, in milliseconds. */
  plan?: { title: string; at: number };
  #failures = 0;
  /** Tools with nothing left in the person's plan, and until when, in milliseconds. */
  readonly #empty = new Map<string, number>();
  #clock?: NodeJS.Timeout;
  readonly #waiting = new Map<number, { timer: NodeJS.Timeout; until: number }>();

  constructor(room: ControlRoom, options: AutopilotOptions = {}) {
    this.#room = room;
    this.#options = options;
  }

  start(steps: number): void {
    this.isOn = true;
    this.left = steps;
    this.#failures = 0;
    const lead = this.#room.coordinator;
    if (lead?.state === "stopped") this.#step(lead, "Go on where you stopped.");
    else if (lead?.state === "completed" && !lead.ideas?.length && !this.#options.urgent?.() && !this.#options.isAwaiting?.()) this.#step(lead, "Look at what is done so far, and do what is most worth doing next.");
    else this.look();
  }

  /** Leaves everything to the person again. Requests wait for them as before. */
  stop(why?: string): void {
    this.isOn = false;
    this.left = 0;
    this.#cancel();
    this.#waiting.forEach(({ timer }) => clearTimeout(timer));
    this.#waiting.clear();
    const lead = this.#room.coordinator;
    if (why && lead) this.#room.notice(lead, `Autopilot is off. ${why}`);
    this.#options.onChange?.();
  }

  /** Until when a request waits for the person, in milliseconds. Without autopilot, it waits for ever. */
  patience = (number: number): number | undefined => this.#waiting.get(number)?.until;

  /** Has to hear everything that happens in the room. */
  hear(entry: Entry): void {
    if (!this.isOn) return;
    if (entry.type === "asked") this.#wait(entry.number);
    // The person took over for now.
    if (entry.type === "told" && !entry.by && entry.agent === this.#room.coordinator?.id) this.#cancel();
    // The coordinator hears about its agents just after this, and then it goes on.
    if (entry.type === "finished") setImmediate(() => this.look());
  }

  #wait(number: number): void {
    const reason = "The person is away. Go on without this if you can, and say in your report what you left for them.";
    const time = (this.#options.patience ?? 5) * 60_000;
    const timer = setTimeout(() => {
      this.#waiting.delete(number);
      this.#room.answer(number, { allow: false, reason, isAbsent: true });
    }, time);
    this.#waiting.set(number, { timer, until: Date.now() + time });
  }

  #cancel(): void {
    clearTimeout(this.#clock);
    this.plan = undefined;
  }

  /** Decides what comes next, once the coordinator and its agents are done. Call this too when a build ends. */
  look(): void {
    const lead = this.#room.coordinator;
    if (!this.isOn || this.plan || !lead || this.#room.busyTeam.length > 0) return;
    if (lead.state === "stopped") return this.stop(lead.message);
    if (lead.state === "failed") return void this.#recover(lead);
    if (lead.state !== "completed") return;
    this.#failures = 0;
    const [idea] = lead.ideas ?? [];
    if (this.left === 0) return this.stop("It took all of its steps.");
    const urgent = this.#options.urgent?.();
    const at = Date.now() + (this.#options.pause ?? 10) * 1000;
    if (urgent) return this.#prepare(urgent.title, at, () => void urgent.order().then((order) => this.#step(lead, order, urgent.title), ({ message }: Error) => this.stop(message)));
    if (idea) return this.#prepare(idea, at, () => this.#step(lead, idea, idea));
    if (!this.#options.isAwaiting?.()) this.stop("Teletraan has no next step of its own.");
  }

  #step(lead: Agent, order: string, task?: string): void {
    this.left--;
    const text = `${order}\n\nThe person turned on autopilot and may be away. Decide things yourself, and say what you decided.`;
    const tell = () => this.#room.tell(lead, text, { by: "Autopilot", task });
    // Each step gets a commit of its own, so that the person can go back to any of them.
    if (lead.workspace) void keepChanges(lead.workspace, lead.task).then(tell, tell);
    else tell();
  }

  /** Goes on with another tool, or once there is something left in a plan again. */
  async #recover(lead: Agent): Promise<void> {
    const { usedUp, provider } = lead;
    const ready = (await this.#room.tools()).filter(({ provider, readiness }) => readiness.state === "ready" && !provider.helperOnly).map(({ provider }) => provider);
    if (!this.isOn || lead.state !== "failed" || this.plan) return;
    if (usedUp) this.#empty.set(provider, usedUp.until ? Date.parse(usedUp.until) : Infinity);
    else if (++this.#failures === 1) return this.#prepare("Try again", Date.now() + (this.#options.pause ?? 10) * 1000, () => this.#room.tell(lead, "Try again.", { by: "Autopilot" }));

    // Weaker ones only take over from a used up plan, and only if nobody knows when a better tool is back.
    const isKnown = ready.some(({ id, isLast }) => !isLast && (this.#empty.get(id) ?? 0) > Date.now() && this.#empty.get(id) !== Infinity);
    const usable = ready.filter(({ id, isLast }) => !isLast || id === provider || (usedUp && !isKnown));
    const full = usable.find(({ id }) => id !== provider && (this.#empty.get(id) ?? 0) < Date.now());
    const [next] = full ? [full] : usedUp ? usable.toSorted((a, b) => (this.#empty.get(a.id) ?? 0) - (this.#empty.get(b.id) ?? 0)) : [];
    const at = full ? Date.now() : (this.#empty.get(next?.id ?? "") ?? Infinity) + 60_000;
    if (!next || this.#failures > 2 || at === Infinity) return this.stop("Teletraan is stuck.");
    this.#room.notice(lead, full ? `Autopilot goes on with ${next.name}.` : `Autopilot goes on with ${next.name} at ${timeOf(at)}, when there is something left in that plan.`);
    this.#prepare(`Go on with ${next.name}`, at, () => {
      if (next.id !== provider) this.#room.move(lead, next.id);
      this.#room.tell(lead, "Go on.", { by: "Autopilot" });
    });
  }

  /** Does something at a certain time, unless the person writes or turns this off before. */
  #prepare(title: string, at: number, act: () => void): void {
    this.plan = { title, at };
    this.#options.onChange?.();
    const check = () => {
      const left = at - Date.now();
      // Looks at the clock again and again, because a computer that sleeps would make one long timer late.
      if (left > 0) return void (this.#clock = setTimeout(check, Math.min(left, 30_000)));
      this.#cancel();
      act();
    };
    check();
  }
}
