#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { clearLine, createInterface, cursorTo } from "node:readline";
import { parseArgs, styleText } from "node:util";
import { createConsole, help, readLine } from "./console.ts";
import { ControlRoom, type Agent, type Entry } from "./core.ts";
import { openLog } from "./log.ts";
import { claude } from "./providers/claude.ts";
import { codex } from "./providers/codex.ts";
import { gemini } from "./providers/gemini.ts";
import { perplexity } from "./providers/perplexity.ts";
import { outputOf } from "./process.ts";
import { isOpen, markOpen, readRecords, saveRecord, type EarlierRoom } from "./records.ts";
import type { Provider } from "./types.ts";
import { commandFor } from "./which.ts";
import { commonDirOf } from "./workspace.ts";

const usage = `Usage: teletraan [options] ["what you want done" | command]

Opens the control room for the repo in this folder. Say what you want done, in your own words.
Teletraan plans it, runs the agents, checks their work and reports back.

Options
  --repo      the repo to work on, if not this folder
  --tool      what Teletraan runs on: claude or codex. If you leave this out, the first one that is ready
  --agents    how many agents may work at once, 4 if you leave this out
  --minutes   how long an agent may work on one message, not counting the time it waits for you. 60 if you leave this out

Commands. Leave out the slash when you put one after "teletraan".
${help.replace(/^/gm, "  ")}`;

const args = process.argv.slice(2);
const options = {
  repo: { type: "string", default: "." },
  tool: { type: "string" },
  agents: { type: "string", default: "4" },
  minutes: { type: "string", default: "60" },
  help: { type: "boolean", short: "h", default: false },
} as const;

/** Our own options come first. Everything from the first plain word on is a command or a goal. */
function readArguments() {
  const { tokens } = parseArgs({ args, options, allowPositionals: true, strict: false, tokens: true });
  const start = tokens.find((token) => token.kind === "positional")?.index ?? args.length;
  const { values } = parseArgs({ args: args.slice(0, start), options });
  const [maxAgents, maxMinutes] = [Number(values.agents), Number(values.minutes)];
  if (!(maxAgents >= 1 && maxMinutes > 0)) throw new Error("--agents and --minutes need a number above zero");
  return { repo: resolve(values.repo), tool: values.tool, maxAgents, maxMinutes, command: values.help ? ["help"] : args.slice(start) };
}

let given: ReturnType<typeof readArguments>;
try {
  given = readArguments();
  if (given.command.length === 0 && !process.stdin.isTTY) throw new Error("Say what you want done, or run this in a terminal");
} catch (error) {
  console.error(`${(error as Error).message}\n\n${usage}`);
  process.exit(2);
}

const { repo, tool, maxAgents, maxMinutes, command } = given;
if (command[0] === "help") {
  console.log(usage);
  process.exit(0);
}
const folder = join(homedir(), ".teletraan");
const [logFile, worktrees] = [join(folder, "audit.jsonl"), join(folder, "worktrees")];
/** Tells this run apart from earlier ones, and from others that are open now. */
const roomId = randomUUID();
/** These print something and are finished, also in a terminal. */
const lookupOnly = ["log", "tools", "clean"].includes(command[0]!);
// Only a person at a real terminal can approve anything.
const terminal = process.stdin.isTTY && !lookupOnly ? createInterface({ input: process.stdin, output: process.stdout, prompt: "> " }) : undefined;

/** What agents report while the person signs in somewhere, to show afterwards. */
let held: string[] | undefined;

/** Prints above whatever the person is typing. */
function print(text: string): void {
  if (held) return void held.push(text);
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

// The first one that is ready runs the coordinator, so the ones that can't do that come last.
const providers: Provider[] = [claude, codex, gemini, perplexity];
const write = openLog(logFile);
const room = new ControlRoom({
  providers,
  attended: terminal !== undefined,
  maxAgents,
  maxMinutes,
  worktrees,
  save: (saved) => saveRecord(roomId, saved),
  record(entry: Entry) {
    write(entry);
    const text = desk.headline(entry);
    if (text !== "") print(entry.type === "asked" ? styleText("yellow", text) : text);
    // The coordinator hears about its agents just after this.
    if (entry.type === "finished") setImmediate(exitWhenIdle);
  },
});
/** What earlier runs left behind here. Leaves out this one, and those that are still open in another window. */
async function earlier(): Promise<EarlierRoom[]> {
  const rooms = readRecords(worktrees, await commonDirOf(repo));
  const inUse = await Promise.all(rooms.map(({ id }) => id === roomId || isOpen(folder, id)));
  return rooms.filter((_, index) => !inUse[index]);
}
const desk = createConsole(room, { repo, tool, logFile, earlier });
if (!lookupOnly) markOpen(folder, roomId);

/**
 * Signs in to one tool, or to each one that needs it. This hands the terminal to the provider's own program,
 * so that the sign-in stays between that program and the person.
 */
async function login(name: string | undefined): Promise<string> {
  const tools = await room.tools();
  const wanted = tools.filter(({ provider, readiness }) => (name ? provider.id === name : readiness.state === "signed out"));
  if (name && wanted.length === 0) return `Name a tool: ${providers.map(({ id }) => id).join(" or ")}`;
  held = [];
  terminal!.pause();
  process.stdin.setRawMode(false);
  try {
    for (const { provider, readiness } of wanted) {
      if (readiness.state === "not installed") continue;
      console.log(`\nSigning in to ${provider.id}. This is its own program. Teletraan I doesn't see what you type here.\n`);
      const [program, ...args] = commandFor(provider.program ?? provider.id);
      await new Promise((done) => spawn(program, [...args, ...provider.signIn], { stdio: "inherit" }).on("close", done).on("error", done));
    }
  } finally {
    process.stdin.setRawMode(true);
    terminal!.resume();
    const missed = held.filter(Boolean);
    held = undefined;
    missed.forEach(print);
  }
  return desk.run(["tools"]);
}

const act = (words: string[]) => (words[0] === "login" && terminal ? login(words[1]) : desk.run(words));

let warned = false;
async function leave(sure: boolean): Promise<void> {
  const busy = room.agents.filter(isBusy).length;
  if (busy > 0 && !sure) {
    warned = true;
    return print(`${busy === 1 ? "An agent is" : `${busy} agents are`} still busy. To stop and leave, press Ctrl+C again or type: /quit --yes`);
  }
  await room.stopAll("Teletraan I was closed.");
  process.exit(0);
}

for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => void leave(true));
// While the person signs in, Ctrl+C is meant for the provider's program.
process.on("SIGINT", () => held ?? void leave(true));
terminal?.on("SIGINT", () => void leave(warned));
terminal?.on("close", () => void leave(true));
terminal?.on("line", async (line) => {
  warned = false;
  const typed = readLine(line);
  if ("message" in typed) return print(typed.message && (await desk.say(typed.message)));
  if (typed.command[0] === "quit") return leave(typed.command.includes("--yes"));
  print(await act(typed.command));
});

/** Linux needs two packages, and Ubuntu a setting as well, before a program can make a sandbox. */
async function canMakeSandbox(): Promise<boolean> {
  if (process.platform !== "linux") return true;
  const tries = [["bwrap", "--unshare-all", "--ro-bind", "/", "/", "true"], ["socat", "-V"]].map((command) => outputOf(command, process.env));
  return (await Promise.all(tries)).every(({ ok }) => ok);
}

if (terminal) {
  void canMakeSandbox().then((can) => can || print("This computer doesn't let agents make their sandbox yet. The step that is missing: https://github.com/NeuralDEEPnet/teletraan-i#start"));
  print(`Teletraan I works on copies of ${repo}.\nSay what you want done, or type /help.`);
  void desk.welcome().then(print, () => print(`${repo} is not a Git repository. Teletraan I needs one to work on.`));
}
// A goal is one argument with spaces in it. A single word that isn't a command is more likely a typing mistake.
if (command.length > 0) print(await (command.length === 1 && /\s/.test(command[0]!) ? desk.say(command[0]!) : act(command)));
exitWhenIdle();
