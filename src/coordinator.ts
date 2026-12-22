import { z } from "zod";
import type { HostTool } from "./types.ts";

/** What the coordinator can do with its agents. Each answer is text for the coordinator. */
export interface Team {
  start(task: string, tool?: string): Promise<string>;
  message(name: string, text: string): Promise<string>;
  stop(name: string): Promise<string>;
  suggest(ideas: string[]): Promise<string>;
}

const name = z.string().describe("The agent's name, such as Heron");

export const teamTools = (team: Team, tools: string[]): HostTool[] => [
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
    name: "suggest_next",
    description: "Shows the person what they could have you do next. They pick one with a single key, and it comes back to you as a message. Call this last, when you are finished.",
    input: { ideas: z.array(z.string()).min(1).max(3).describe("The best one first. Each is a short order that makes sense by itself, such as: Add a test for discounts over 100") },
    run: ({ ideas }) => team.suggest(ideas),
  },
];
