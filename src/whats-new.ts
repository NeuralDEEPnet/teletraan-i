/** Something that came with an update. */
export interface NewPart {
  id: "talk" | "race" | "pictures" | "memory" | "plans" | "pool" | "team";
  title: string;
  text: string;
  /** What to type to use it from a terminal. */
  command: string;
}

/** What somebody with an earlier version should hear of once. Add to the start what is worth stopping them for, and nothing else. */
export const newParts: NewPart[] = [
  { id: "team", title: "Your agents, side by side", text: "A team board shows what every agent and its helpers are doing and what they changed. Drag the gaps to size the panes, and make everything bigger or smaller at the top.", command: "teletraan app" },
  { id: "pool", title: "Work with free AIs", text: "Models on your own computer and the free allowances that services give out are one pool now. When one is used up, the next goes on.", command: "teletraan pool" },
  { id: "plans", title: "Put your other plans to work", text: "Gemini writes code and Perplexity looks things up for Teletraan, on the plans that you already have. Each asks you more often than the other tools.", command: "teletraan tools" },
  { id: "talk", title: "Talk to it", text: "Hold Space and say what you want done. It answers out loud, and your voice stays on your computer.", command: "teletraan app" },
  { id: "race", title: "Race for the better result", text: "Two agents do the same task, others try to break what they made, and you get the better one.", command: "teletraan race <what you want done>" },
  { id: "pictures", title: "See what they built", text: "Agents open the pages they made, try them like a person would, and show you pictures above their changes.", command: "teletraan app" },
  { id: "memory", title: "Say things once", text: "Tell it, for example, that prices are in cents, and every agent knows it from then on, whatever tool it runs on.", command: "teletraan remember <text>" },
];

/** What somebody reads in a terminal after an update, if it brought something. */
export function newSince(older: NewPart[], newer: NewPart[]): string {
  const parts = newer.filter(({ id }) => !older.some((part) => part.id === id));
  return parts.length > 0 ? ["\nNew since your last update:", ...parts.map(({ title, text, command }) => `  ${title}. ${text}\n    ${command}`)].join("\n") : "";
}
