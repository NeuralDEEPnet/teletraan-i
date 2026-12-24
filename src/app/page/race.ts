import { h, type ComponentChild } from "preact";
import type { LaneView, RaceView } from "../view.ts";
import { open } from "./acts.ts";
import { gallery } from "./gallery.ts";
import { icon, written, type IconName } from "./parts.ts";
import { agents, call, change, plural, toolName, ui, view } from "./state.ts";

// A race: a strip under the main display that shows how far everyone is, and a page that holds the results next to each other.

const agentOf = (id: string | undefined) => agents().find((agent) => agent.id === id);
const nameOf = (id: string | undefined) => agentOf(id)?.name ?? "It";

/** How one of them stands, as a sentence. It can begin with who tested it. */
export const sentence = ({ racer, about }: LaneView) => `${/^\p{Lu}/u.test(about) ? "" : `${nameOf(racer)} `}${about.replace(/\.$/, "")}.`;

type Lamp = { look: "" | "running" | "passed" | "failed"; about: string; count?: number };

/** The three parts of the way: the task, the test, and the repair. */
function lampsOf({ state, faults, tester, racer }: LaneView): Lamp[] {
  const found = faults?.length ?? 0;
  const ahead: Lamp = { look: "", about: "Not yet" };
  if (state === "out") return [{ look: "failed", about: `${nameOf(racer)} is out` }, ahead, ahead];
  if (state === "building") return [{ look: "running", about: `${nameOf(racer)} does the task` }, ahead, ahead];
  const built: Lamp = { look: "passed", about: `${nameOf(racer)} did the task` };
  if (state === "built") return [built, ahead, ahead];
  if (state === "in test") return [built, { look: "running", about: `${nameOf(tester)} tests it` }, ahead];
  const tested: Lamp = found > 0 ? { look: "failed", about: `${nameOf(tester)} found ${plural(found, "fault")}`, count: found } : { look: faults ? "passed" : "", about: faults ? `${nameOf(tester)} found no fault` : "Nobody finished a test" };
  return [built, tested, state === "mending" ? { look: "running", about: `${nameOf(racer)} looks into that` } : { look: "passed", about: found > 0 ? `${nameOf(racer)} looked into that` : "Nothing to mend" }];
}

const icons: Record<Lamp["look"], IconName | undefined> = { "": undefined, running: "working", passed: "finished", failed: "stuck" };
const lamps = (lane: LaneView) =>
  h("span", { class: "way" }, lampsOf(lane).map(({ look, about, count }) => h("span", { class: `lamp ${look}`, title: about }, count ? h("b", null, count) : icons[look] && icon(icons[look]))));

/** What to call the end of it. */
const endOf = ({ phase, winner, why }: RaceView): ComponentChild =>
  phase === "choosing" ? "Teletraan compares them now." : phase === "over" && [h("b", null, winner ? `${nameOf(winner)} won. ` : "Nobody won. "), why];

/** How the race goes, or how it ended. */
export function raceStrip(): ComponentChild {
  const race = view.desk?.race;
  if (!race || ui.closedRace === race.lanes[0]!.racer) return undefined;
  const end = endOf(race);
  return h("section", { class: `race ${race.phase === "over" ? "over" : ""}`, "aria-label": "Race" },
    h("header", null,
      h("h3", null, "Race"), h("span", { title: race.task }, race.task.split("\n")[0]),
      h("button", { class: "small", onClick: () => change({ dialog: "race" }) }, "Compare"),
      race.phase === "over" && h("button", { class: "small", onClick: () => change({ closedRace: race.lanes[0]!.racer }) }, "Close")),
    h("ul", null, race.lanes.map((lane) =>
      h("li", { key: lane.racer, class: lane.racer === race.winner ? "won" : lane.state === "out" ? "out" : "" },
        h("button", { onClick: () => agentOf(lane.racer) && open(agentOf(lane.racer)!) },
          h("b", null, nameOf(lane.racer)), h("small", null, toolName(agentOf(lane.racer)?.provider ?? ""))),
        lamps(lane),
        h("span", { class: "about" }, `${lane.about[0]!.toUpperCase()}${lane.about.slice(1)}`)))),
    end && h("p", { title: race.why }, end));
}

const shut = () => change({ dialog: undefined });

/** Has the coordinator take this one, whatever it chose itself. */
function take(lane: LaneView): void {
  shut();
  const name = nameOf(lane.racer);
  void call("say", `Take what ${name} did in the race. Put your copy back to how it was before the race, take over what ${name} did, run the tests, and call name_winner.`);
}

function column(lane: LaneView, race: RaceView): ComponentChild {
  const agent = agentOf(lane.racer);
  const { faults, tried, said, trouble, state } = lane;
  const [name, tester] = [nameOf(lane.racer), nameOf(lane.tester)];
  const see = () => {
    shut();
    if (agent) change({ selected: agent.id, tab: "changes", armed: undefined });
  };
  return h("article", { class: `card ${lane.racer === race.winner ? "won" : ""}` },
    h("header", null, h("h3", null, name), h("small", null, toolName(agent?.provider ?? "")), lane.racer === race.winner && h("em", null, "Won")),
    h("p", { class: "stands" }, lamps(lane), h("span", null, sentence(lane))),
    agent && gallery(agent),
    agent !== undefined && agent.files > 0 && h("p", null, h("button", { class: "small", onClick: see }, `See its changes: ${plural(agent.files, "file")}`)),
    said && [h("h4", null, `What ${name} says`), h("div", { class: "words" }, written(said))],
    (tried || faults) && [
      h("h4", null, `What ${tester} saw`),
      tried && h("div", { class: "words" }, written(tried)),
      faults?.map(({ what, proof }) => h("details", null, h("summary", null, icon("stuck"), h("span", null, what)), h("pre", null, proof))),
    ],
    trouble && state !== "out" && h("p", { class: "advice" }, trouble),
    race.phase !== "running" && state !== "out" && lane.racer !== race.winner && h("div", { class: "actions" }, h("button", { onClick: () => take(lane) }, `Take ${name}’s`)));
}

/** Everything about each result, next to each other. */
export function racePage(): ComponentChild[] {
  const race = view.desk?.race;
  if (!race) return [];
  const end = endOf(race);
  return [
    h("h2", { tabIndex: -1, autofocus: true }, "The race"),
    h("p", { class: "quiet" }, race.task.split("\n")[0]),
    end && h("p", null, end),
    h("div", { class: "columns" }, race.lanes.map((lane) => column(lane, race))),
    race.scores && h("p", { class: "quiet" }, `Here so far: ${race.scores}.`),
    h("div", { class: "actions" }, h("button", { class: "go", onClick: shut }, "Close")),
  ];
}

/** How it goes, for somebody who doesn't look. */
export function raceAloud(): string {
  const race = view.desk?.race;
  if (!race) return "There is no race. To start one, say race, and then what you want done.";
  if (race.phase === "over") return race.winner ? `${nameOf(race.winner)} won. ${race.why ?? ""}` : "Nobody won the race.";
  if (race.phase === "choosing") return "Everything is tested. I compare the results now.";
  return race.lanes.map(sentence).join(" ");
}
