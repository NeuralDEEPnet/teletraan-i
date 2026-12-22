#!/usr/bin/env node
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { clearLine, createInterface, cursorTo } from "node:readline";
import { parseArgs, styleText } from "node:util";
import { createConsole, describe, help, needsYou, splitWords } from "./console.ts";
import { ControlRoom, type Agent, type Entry } from "./core.ts";
import { openLog } from "./log.ts";
import { claude } from "./providers/claude.ts";
import { codex } from "./providers/codex.ts";

const usage = `Usage: teletraan [--repo path] [--agents 4] [--minutes 60] [command]

Opens the control room, and runs the command first if you give one.
  --repo      the repo to work on, if not this folder
  --agents    how many agents may work at once
  --minutes   how long an agent may work on one message, not counting the time it waits for you

Commands
${help.replace(/^/gm, "  ")}`;

const args = process.argv.slice(2);
const options = {
  repo: { type: "string", default: "." },
  agents: { type: "string", default: "4" },
  minutes: { type: "string", default: "60" },
  help: { type: "boolean", short: "h", default: false },
} as const;

/** Our own options come first. Everything from the first plain word on is a command. */
function readArguments() {
  const { tokens } = parseArgs({ args, options, allowPositionals: true, strict: false, tokens: true });
  const start = tokens.find((token) => token.kind === "positional")?.index ?? args.length;
  const { values } = parseArgs({ args: args.slice(0, start), options });
  const [maxAgents, maxMinutes] = [Number(values.agents), Number(values.minutes)];
  if (!(maxAgents >= 1 && maxMinutes > 0)) throw new Error("--agents and --minutes need a number above zero");
  return { repo: resolve(values.repo), maxAgents, maxMinutes, command: values.help ? ["help"] : args.slice(start) };
}

let given: ReturnType<typeof readArguments>;
try {
  given = readArguments();
  if (given.command.length === 0 && !process.stdin.isTTY) throw new Error("Give a command, or run this in a terminal");
} catch (error) {
  console.error(`${(error as Error).message}\n\n${usage}`);
  process.exit(2);
}

const { repo, maxAgents, maxMinutes, command } = given;
if (command[0] === "help") {
  console.log(usage);
  process.exit(0);
}
const logFile = join(homedir(), ".teletraan", "audit.jsonl");
const lookupOnly = command[0] === "log";
// Only a person at a real terminal can approve anything.
const terminal = process.stdin.isTTY && !lookupOnly ? createInterface({ input: process.stdin, output: process.stdout, prompt: "> " }) : undefined;

/** Prints above whatever the person is typing. */
function print(text: string): void {
  if (terminal) {
    cursorTo(process.stdout, 0);
    clearLine(process.stdout, 0);
  }
  if (text !== "") console.log(text);
  terminal?.prompt(true);
}

const isBusy = (agent: Agent) => agent.state === "waiting" || agent.state === "working";
const exitWhenIdle = () => {
  if (terminal || room.agents.some(isBusy)) return;
  process.exit(lookupOnly || (room.agents.length > 0 && room.agents.every((agent) => agent.state === "completed")) ? 0 : 1);
};

const write = openLog(logFile);
const room = new ControlRoom({
  providers: { claude, codex },
  attended: terminal !== undefined,
  maxAgents,
  maxMinutes,
  record(entry: Entry) {
    write(entry);
    if (entry.type === "asked") print(styleText("yellow", `\n${needsYou(entry, entry.name)}`));
    else if (entry.type !== "started") print(describe(entry));
    if (entry.type === "finished") exitWhenIdle();
  },
});
const run = createConsole(room, { repo, logFile });

let warned = false;
async function leave(sure: boolean): Promise<void> {
  const busy = room.agents.filter(isBusy).length;
  if (busy > 0 && !sure) {
    warned = true;
    return print(`${busy === 1 ? "An agent is" : `${busy} agents are`} still busy. To stop and leave, press Ctrl+C again or type: quit --yes`);
  }
  await room.stopAll();
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void leave(true));
terminal?.on("SIGINT", () => void leave(warned));
terminal?.on("close", () => void leave(true));
terminal?.on("line", async (line) => {
  warned = false;
  const words = splitWords(line);
  if (words[0] === "quit" || words[0] === "exit") return leave(words.includes("--yes"));
  print(await run(words));
});

if (terminal) print(`Teletraan I. Agents work on copies of ${repo}. Type help to see the commands.`);
if (command.length > 0) print(await run(command));
exitWhenIdle();
