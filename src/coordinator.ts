import { z } from "zod";
import type { HostTool } from "./types.ts";

/** What the coordinator can do with its agents. Each answer is text for the coordinator. */
export interface Team {
  start(task: string, tool?: string): Promise<string>;
  message(name: string, text: string): Promise<string>;
  stop(name: string): Promise<string>;
  /** Has several agents do the same task. */
  race(task: string, check?: string, tools?: string[]): Promise<string>;
  /** Says who won, and why. */
  choose(name: string, why: string): Promise<string>;
  suggest(ideas: string[]): Promise<string>;
}

const name = z.string().describe("The agent's name, such as Heron");

/** Agents can run on any of these tools, but not every tool can race. */
export const teamTools = (team: Team, tools: string[], racers: string[]): HostTool[] => [
  {
    name: "start_agent",
    description: "Starts an agent on a task, in its own copy of the repository as yours is now. Returns its name at once. You are told when it is finished.",
    input: {
      task: z.string().describe("Everything the agent needs to know. It sees nothing else."),
      tool: z.enum(tools).optional().describe("What the agent runs on. The same as you if you leave this out."),
    },
    run: ({ task, tool }) => team.start(task, tool),
  },
  {
    name: "message_agent",
    description: "Sends one of your agents another message. It still knows its task and has its copy. You are told when it is finished again.",
    input: { name, message: z.string() },
    run: ({ name, message }) => team.message(name, message),
  },
  {
    name: "stop_agent",
    description: "Stops one of your agents now. Its copy stays as it is.",
    input: { name },
    run: ({ name }) => team.stop(name),
  },
  {
    name: "start_race",
    description: "Has two agents do the same task, each in its own copy as yours is now, and apart from each other. Other agents then try to break each result, and whoever made it mends that. You are told everything once all of that is over, and choose. It uses several times as much of the person's plans as one agent, so only call it when the person asks for a race.",
    input: {
      task: z.string().describe("Everything they need to know, and what must be true in the end. They see nothing else, and nobody answers questions"),
      check: z.string().optional().describe("How to see that it works, such as a command to run or steps to take"),
      tools: z.array(z.enum(racers)).min(2).max(4).optional().describe("What each of them runs on. Leave this out unless the person named tools, or wants more than two"),
    },
    run: ({ task, check, tools }) => team.race(task, check, tools),
  },
  {
    name: "name_winner",
    description: "Tells the person who won the race, once its result is in your copy and you saw it work.",
    input: { name: z.string().describe('The agent\'s name, or "none" if no result is good enough'), why: z.string().describe("What decided it, in one or two short sentences that the person understands without reading code") },
    run: ({ name, why }) => team.choose(name, why),
  },
  {
    name: "suggest_next",
    description: "Shows the person what they could have you do next. They pick one with a single key, and it comes back to you as a message. Call this last, when you are finished.",
    input: { ideas: z.array(z.string()).min(1).max(3).describe("The best one first. Each is a short order that makes sense by itself, such as: Add a test for discounts over 100") },
    run: ({ ideas }) => team.suggest(ideas),
  },
];

/** What an agent can do in a folder that is too big for a copy. It sees names there, and asks for what it needs. */
export interface Shelf {
  /** The names in one part of the folder. With words to search for, names anywhere below it. */
  look(place: string, search?: string): Promise<string>;
  take(paths: string[], reason: string): Promise<string>;
}

export const shelfTools = (shelf: Shelf): HostTool[] => [
  {
    name: "look_in",
    description: "Shows what is in a part of the person's folder: names, sizes and dates, but not what the files say. With search, finds everything below it that has this in its name.",
    input: {
      place: z.string().describe('Such as "." for the top, or "photos/2024"'),
      search: z.string().optional().describe("Part of a name, such as invoice or .csproj"),
    },
    run: ({ place, search }) => shelf.look(place, search),
  },
  {
    name: "bring_in",
    description: "Asks the person for files or folders of theirs, to have them in your copy, at the same place as in their folder. Ask for everything that the task needs at once, and nothing else. Then end your turn. You are woken when the person has answered.",
    input: {
      paths: z.array(z.string()).min(1).max(20).describe('Such as "projects/shop"'),
      reason: z.string().describe("What you need them for, in one short sentence for the person"),
    },
    run: ({ paths, reason }) => shelf.take(paths, reason),
  },
];
