import { basename } from "node:path";
import { aboutBuild, outcomeOf } from "../builds.ts";
import { clean, describe, matching, readLine, type How } from "../console.ts";
import { isBusy, type Agent, type Entry } from "../core.ts";
import { nameOf, type Project } from "../folder.ts";
import { lastEntries } from "../log.ts";
import type { Note } from "../memory.ts";
import type { Situation } from "../next.ts";
import type { Camera } from "../pictures.ts";
import { standingOf } from "../race.ts";
import { nameOf as websiteOf, targetOf, unsentOf } from "../remote.ts";
import { logFile, openRoom } from "../room.ts";
import { adviceFor, changeCounts, changesTo, lastMerge, standing } from "../workspace.ts";
import type { AgentView, DeskCalls, DeskView } from "./view.ts";

export interface Desk {
  view(): DeskView;
  calls: DeskCalls;
  /** Everything that happened here, oldest first. */
  trail: Entry[];
  /** How many agents have work to do. */
  busy(): number;
  /** Looks again what the person can do next. */
  refresh(): Promise<void>;
  /** Looks at everything that can be different after the person was elsewhere. They could have pushed something, or merged it. */
  lookAgain(): void;
  /** The page on GitHub that shows the builds. */
  buildsPage(): string | undefined;
  /** Where a picture is that an agent took for the person. */
  pictureFile(agent: string, name: string): string | undefined;
  /** Stops every agent, and lets go of the project. */
  close(): Promise<void>;
}

export interface Listener {
  onEntry(entry: Entry): void;
  /** Something the person should hear about when they are not looking. */
  onCall(title: string, text: string): void;
  /** Something else is different now. "isNewTrail" says whether earlier entries were added. */
  onChange(isNewTrail?: boolean): void;
}

/** More than anyone reads back, and little enough to keep at hand. */
const most = 4000;

/** Cleans every text in here, because the page shows what agents wrote. */
const cleaned = <T>(value: T): T => JSON.parse(JSON.stringify(value), (_, part) => (typeof part === "string" ? clean(part) : part));

/** Runs one project for one window. Knows nothing about windows. */
export function openDesk({ top: repo, store }: Project, tools: () => Situation["tools"], { onEntry, onCall, onChange }: Listener, camera?: Camera): Desk {
  const { room, console, autopilot, builds, memory, close } = openRoom({
    repo,
    camera,
    attended: true,
    onPlan: () => onChange(),
    onBuilds: () => void refresh(),
    onBuildsEnd: (ended) => onCall(ended.state === "failed" ? "The build failed" : "The build is over", clean(outcomeOf(ended))),
    onEvent(entry) {
      const shown = cleaned(entry);
      trail.push(shown);
      if (trail.length > most) trail.shift();
      onEntry(shown);
      if (shown.type === "asked") onCall(`${shown.name} needs you`, shown.request.detail);
      if (shown.type === "race") void lookAtScores();
      if (shown.type === "note") void lookAtNotes();
      if (shown.type === "launched" || shown.type === "told") void refresh();
      if (shown.type === "finished") {
        void lookAtChanges([shown.agent]);
        // The coordinator hears about its agents just after this, and then goes on.
        setImmediate(() => {
          const agent = room.agents.find(({ id }) => id === shown.agent)!;
          const isOver = !agent.onTeam && shown.outcome !== "stopped" && ["finished", "stuck"].includes(room.standing(agent));
          if (isOver) onCall(describe(shown), agent.task);
        });
      }
    },
  });
  const trail: Entry[] = [];
  const changes = new Map<string, Pick<AgentView, "changes" | "files" | "changed" | "canUndo">>();
  let clashes: DeskView["clashes"] = [];
  let next: DeskView["next"] = [];
  let scores = "";
  let notes: DeskView["memory"] = { here: [], everywhere: [] };

  const viewOf = (agent: Agent): AgentView => {
    const { id, name, provider, task, coordinates, onTeam, asksFirst, message, workspace, pictures = [], helpers = [], now, state } = cleaned(agent);
    const about = changes.get(id) ?? { changes: "none", files: 0, changed: [], canUndo: false };
    return { id, name, provider, task, coordinates, onTeam, asksFirst, message, helpers, now: state === "working" ? now : undefined, standing: room.standing(agent), branch: workspace?.branch, seesNames: room.seesNames(agent), pictures: pictures.map(({ text, width, height, file }) => ({ name: basename(file), text, width, height })), ...about };
  };

  const viewOfBuilds = (): DeskView["builds"] => {
    const { latest, broken } = builds;
    return latest && cleaned({ ...latest, isBeingFixed: latest.state === "failed" && broken.length === 0, list: latest.list.map((build) => ({ ...build, about: aboutBuild(build) })) });
  };

  const viewOfRace = (): DeskView["race"] => {
    const { race } = room;
    const lanes = race?.lanes.map((lane) => {
      const { racer, tester, state, faults, tried, trouble, said } = lane;
      return { racer: racer.id, tester: tester?.id, state, faults, tried, trouble, said, about: standingOf(lane) };
    });
    return race && cleaned({ task: race.task, phase: race.phase, why: race.why, winner: race.winner?.id, lanes: lanes!, scores });
  };

  async function lookAtScores(): Promise<void> {
    scores = await console.scores();
    onChange();
  }

  async function lookAtNotes(): Promise<void> {
    notes = cleaned(await memory.read().catch(({ message }: Error) => ({ here: [], everywhere: [], problem: message })));
    onChange();
  }
  /** Waits until the page can have what is different now. */
  const noted = async (change: Promise<Note>): Promise<Note> => {
    const note = cleaned(await change);
    await lookAtNotes();
    return note;
  };

  const copyOf = (id: string) => {
    const workspace = room.agents.find((agent) => agent.id === id)?.workspace;
    if (!workspace) throw new Error("It has no copy of the project yet.");
    return workspace;
  };

  let lastLook = Promise.resolve();
  /** One look after the other. A slow one could otherwise bring back how things were before a merge. */
  const lookAtChanges = (ids?: string[]): Promise<void> => (lastLook = lastLook.catch(() => {}).then(() => countChanges(ids)));

  async function countChanges(ids = room.agents.map(({ id }) => id)): Promise<void> {
    await Promise.all(room.agents.filter(({ id, workspace }) => workspace && ids.includes(id)).map(async ({ id, workspace, onTeam, repo }) => {
      const found = await changeCounts(workspace!).catch(() => []);
      const [files, changed] = [found.length, found.slice(0, 12).map(({ file }) => clean(file))];
      // The coordinator takes over what its agents did.
      const where = onTeam ? "no changes" : await standing(workspace!, repo).catch(() => "no changes" as const);
      const canUndo = where === "merged" && (await lastMerge(repo).catch(() => undefined))?.branch === workspace!.branch;
      changes.set(id, { files, changed, changes: ({ "no changes": "none", "only here": "to look over", "on its branch": "kept", elsewhere: "elsewhere", merged: "merged", "taken back": "taken back" } as const)[where], canUndo });
    }));
    clashes = cleaned(await room.clashes());
    await refresh();
  }

  let [begun, shown] = [0, 0];
  async function refresh(): Promise<void> {
    const look = ++begun;
    const steps = cleaned(await console.next(tools()));
    // A later look can be the first to end, and it knows more.
    if (look < shown) return;
    [next, shown] = [steps, look];
    onChange();
  }

  async function run(words: string[]): Promise<string> {
    const text = clean(await console.run(words));
    if (words[0] === "resume" && room.agents.length > 0) {
      const ids = new Set(room.agents.map(({ id }) => id));
      trail.splice(0, trail.length, ...cleaned(await lastEntries(logFile, ({ agent }) => ids.has(agent), most)));
      onChange(true);
    }
    if (["memory", "remember"].includes(words[0]!)) await lookAtNotes();
    else if (["resume", "keep", "merge", "undo"].includes(words[0]!)) await lookAtChanges();
    else await refresh();
    return text;
  }

  async function say(message: string, how?: How): Promise<string> {
    const text = clean(await console.say(message, how));
    onChange();
    return text;
  }

  void refresh();
  void lookAtNotes();

  return {
    view: () => ({
      project: { name: nameOf(repo), path: repo, isPlain: store !== undefined },
      agents: room.agents.toSorted((a, b) => Number(b.coordinates) - Number(a.coordinates)).map(viewOf),
      requests: room.pending.map(({ number, risks, isRepeat, asksFirst, agent, request }) => ({ number, risks, isRepeat, asksFirst, agent: agent.id, until: autopilot.patience(number), ...cleaned(request) })),
      everyTime: cleaned([...room.everyTime]),
      clashes,
      race: viewOfRace(),
      next,
      autopilot: autopilot.isOn ? cleaned({ left: autopilot.left, plan: autopilot.plan }) : undefined,
      tool: console.tool,
      buildsMissing: builds.hasWorkflows ? builds.missing : undefined,
      builds: viewOfBuilds(),
      memory: notes,
    }),
    calls: {
      say,
      run,
      async type(line) {
        const typed = readLine(line);
        return "message" in typed ? typed.message && say(typed.message) : run(typed.command);
      },
      async changes(id) {
        const workspace = copyOf(id);
        console.look(room.agents.find((agent) => agent.id === id)!);
        void refresh();
        const files = await changeCounts(workspace);
        return cleaned({ branch: workspace.branch, files, advice: await adviceFor(workspace, files.map(({ file }) => file)) });
      },
      async diff(id, file) {
        const workspace = copyOf(id);
        // The page knows its cleaned name.
        const found = (await changeCounts(workspace)).find((change) => clean(change.file) === file);
        return found ? clean(await changesTo(workspace, found.file)) : "";
      },
      remember: (text) => noted(memory.add(text, { isOwn: true })),
      forgetNote: (id) => noted(memory.forget(id)),
      moveNote: (id, to) => noted(memory.move(id, to)),
      reason: async (job) => clean(await builds.reason(job)),
      async unsent() {
        const target = await targetOf(repo);
        const unsent = target && (await unsentOf(repo, target));
        return unsent && unsent.count > 0 ? cleaned({ ...unsent, website: websiteOf(target), branch: target.name, project: target.place?.project }) : undefined;
      },
      searchLog: async (words) =>
        (await lastEntries(logFile, matching(words.split(/\s+/).filter(Boolean)), 300)).map((entry) => ({ at: entry.at, text: describe(entry) })),
    },
    buildsPage: () => builds.page,
    pictureFile: (id, name) => room.agents.find((agent) => agent.id === id)?.pictures?.find(({ file }) => basename(file) === name)?.file,
    trail,
    busy: () => room.agents.filter(isBusy).length,
    refresh,
    lookAgain() {
      if (Date.now() - builds.lookedAt > 3000) void builds.look();
      // Another window can have merged something, or taken it back, or learned something.
      void lookAtChanges();
      void lookAtNotes();
    },
    async close() {
      autopilot.stop();
      await room.close();
      close();
    },
  };
}
