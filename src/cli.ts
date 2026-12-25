#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { clearLine, createInterface, cursorTo } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, styleText } from "node:util";
import { hasCamera, openCamera } from "./app/camera.ts";
import { github, outcomeOf } from "./builds.ts";
import { clean, describeBuilds, describeSteps, fold, help, readLine, words } from "./console.ts";
import { isBusy } from "./core.ts";
import { isHome, problemWith, projectAt } from "./folder.ts";
import type { Step } from "./next.ts";
import { openApp } from "./open-app.ts";
import { homeOf, isInside } from "./reach.ts";
import { isServiceName } from "./pool/keys.ts";
import { beforeYouConnect } from "./pool/words.ts";
import { canMakeSandbox, folder, openRoom, pool, providers, sandboxStep } from "./room.ts";
import { allDone } from "./store.ts";
import { newParts, newSince } from "./whats-new.ts";
import { commandFor, forgetNewerPowerShell, installWith, lookInNewPlaces } from "./which.ts";
import { mendFolder } from "./workspace.ts";

const usage = `Usage: teletraan [options] ["what you want done" | command]
       teletraan app [folder]
       teletraan update

Opens the control room for the folder that you are in, whatever it is: a project, a whole drive, with Git or without.
Say what you want done, in your own words. Teletraan plans it, runs the agents, checks their work and reports back.
They work on copies. Your own files change only when you say so.
"teletraan app" opens the same in a window. "teletraan update" gets the newest version.

Options
  --folder    the folder to work on, if not this one
  --tool      what Teletraan runs on: claude or codex. If you leave this out, the first one that is ready
  --agents    how many agents may work at once, 4 if you leave this out
  --minutes   how long an agent may work on one message, not counting the time it waits for you. 60 if you leave this out
  --auto      how many steps Teletraan takes on its own after your goal. None if you leave this out

Commands. Leave out the slash when you put one after "teletraan".
${help.replace(/^/gm, "  ")}`;

const args = process.argv.slice(2);
const options = {
  folder: { type: "string" },
  // What it was called at first.
  repo: { type: "string" },
  tool: { type: "string" },
  agents: { type: "string", default: "4" },
  minutes: { type: "string", default: "60" },
  auto: { type: "string", default: "0" },
  help: { type: "boolean", short: "h", default: false },
} as const;

const home = homeOf(process.env);
/** An administrator's terminal starts in a folder of Windows itself, where nobody has a project. */
const placeFor = (given?: string) => (!given && process.env.SystemRoot && isInside(process.env.SystemRoot, resolve()) ? home : resolve(given ?? "."));

/** Our own options come first. Everything from the first plain word on is a command or a goal. */
function readArguments() {
  const { tokens } = parseArgs({ args, options, allowPositionals: true, strict: false, tokens: true });
  const start = tokens.find((token) => token.kind === "positional")?.index ?? args.length;
  const { values } = parseArgs({ args: args.slice(0, start), options });
  const [maxAgents, maxMinutes, steps] = [Number(values.agents), Number(values.minutes), Number(values.auto)];
  if (!(maxAgents >= 1 && maxMinutes > 0)) throw new Error("--agents and --minutes need a number above zero");
  if (!Number.isInteger(steps) || steps < 0) throw new Error("--auto needs a number of steps");
  return { repo: placeFor(values.folder ?? values.repo), tool: values.tool, maxAgents, maxMinutes, steps, command: values.help ? ["help"] : args.slice(start) };
}

let given: ReturnType<typeof readArguments>;
try {
  given = readArguments();
  if (given.command.length === 0 && !process.stdin.isTTY) throw new Error("Say what you want done, or run this in a terminal");
} catch (error) {
  console.error(`${(error as Error).message}\n\n${usage}`);
  process.exit(2);
}

const { repo, tool, maxAgents, maxMinutes, steps, command } = given;
if (command[0] === "help") {
  console.log(usage);
  process.exit(0);
}
forgetNewerPowerShell();
if (command[0] === "update") {
  const from = "https://raw.githubusercontent.com/NeuralDEEPnet/teletraan-i/main/install";
  const [program, ...args] = installWith({ posix: `curl -fsSL ${from}.sh | sh`, windows: `irm ${from}.ps1 | iex` }).command;
  const { status } = spawnSync(program, args, { stdio: "inherit" });
  // By now, the new version is where this one was.
  const now = await import(new URL("whats-new.ts?now", import.meta.url).href).catch(() => ({}));
  const news = status === 0 && now.newParts && newSince(newParts, now.newParts);
  if (news) console.log(news);
  process.exit(status ?? 1);
}
lookInNewPlaces();
if (command[0] === "app") {
  // A new terminal starts in the home folder. From there, the app opens the last project, or asks for one.
  const isNowhere = !command[1] && isHome(repo) && (await projectAt(home)).store !== undefined;
  const problem = await openApp(isNowhere ? undefined : resolve(command[1] ?? repo)).catch((error: Error) => error.message);
  if (problem) console.error(problem);
  process.exit(problem ? 1 : 0);
}
const problem = await problemWith(repo);
if (problem) {
  console.error(problem);
  process.exit(1);
}
const waits = setTimeout(() => console.log("Another window is busy with this folder, or a merge that was cut off is put back. One moment."), 2000);
const mended = await mendFolder(repo).catch(({ message }: Error) => message);
clearTimeout(waits);
if (mended) console.log(`${mended}\n`);
/** These print something and are finished, also in a terminal. */
const lookupOnly = ["log", "tools", "clean", "next", "builds"].includes(command[0]!) || (command[0] === "pool" && command[1] !== "add");
// Only a person at a real terminal can approve anything.
const terminal = process.stdin.isTTY && !lookupOnly ? createInterface({ input: process.stdin, output: process.stdout, completer: complete }) : undefined;
/** Whether the terminal's window is closed, or the person pressed Ctrl+D. Then there is nobody to type, and Node takes no more lines. */
let isClosed = false;
terminal?.on("close", () => (isClosed = true));

/** Completes commands, and the name that comes after one. */
function complete(line: string): [string[], string] {
  const [first = "", given, ...more] = line.split(" ");
  if (!first.startsWith("/") || more.length > 0) return [[], line];
  if (given === undefined) return [words.map((word) => `/${word} `).filter((word) => word.startsWith(first)), first];
  const names = ["/use", "/login", "/install"].includes(first) ? [...providers.filter(({ setUp }) => !setUp || first !== "/login").map(({ id }) => id), ...(first === "/login" ? [github.id] : [])] : room.agents.map(({ name }) => name.toLowerCase());
  return [names.filter((name) => name.startsWith(given.toLowerCase())).map((name) => `${name} `), given];
}

/** What agents report while something else has the terminal for itself, to show afterwards. */
let held: string[] | undefined;

/** Prints above whatever the person is typing. */
function print(text: string): void {
  if (held) return void held.push(text);
  if (terminal && !isClosed) {
    cursorTo(process.stdout, 0);
    clearLine(process.stdout, 0);
  }
  if (text !== "") console.log(text);
  if (!terminal || isClosed) return;
  const [asking, working] = [room.pending.length, room.agents.filter(isBusy).length];
  const state = [asking && `${asking} ${asking === 1 ? "needs" : "need"} you`, working && `${working} working`, builds.isRunning && "building", autopilot.isOn && `autopilot, ${autopilot.left} left`].filter(Boolean).join(", ");
  terminal.setPrompt(`${state && styleText("dim", `${state} `)}> `);
  terminal.prompt(true);
}

/** As wide as the window, one less because some terminals go to a new line already when the last place is taken. */
const folded = (text: string) => fold(text, terminal && process.stdout.columns ? process.stdout.columns - 1 : undefined);

/** What the person can pick by its number. */
let offered: Step[] = [];
/** Whether the coordinator ended with a question that has numbered answers. Then a number is for the coordinator. */
let isChoice = false;
/** Changes when a list of next steps gets old, or a newer one is on its way. */
let moment = 0;

/** Shows what the person can do next, if everyone is finished. */
async function showNext(): Promise<void> {
  if (!terminal) return;
  const own = ++moment;
  const steps = await desk.next().catch(() => []);
  if (own !== moment) return;
  offered = isChoice ? [] : steps;
  if (offered.length === 0 || autopilot.plan) return;
  const [title, ...rows] = describeSteps(offered).split("\n");
  const bright = (row: string) => row.replace(/^ {2}\d/, (number) => styleText(["bold", "yellow"], number)).replace(/ {3}\/.*$/, (command) => styleText("dim", command));
  print(["", styleText("bold", title!), ...rows.map(bright)].join("\n"));
}

const exitWhenIdle = () => {
  if (terminal || room.agents.some(isBusy) || autopilot.isOn) return;
  process.exit(lookupOnly || (room.agents.length > 0 && room.agents.every((agent) => agent.state === "completed")) ? 0 : 1);
};

const { room, console: desk, autopilot, builds } = openRoom({
  repo,
  tool,
  attended: terminal !== undefined,
  maxAgents,
  maxMinutes,
  // It ends by itself together with us.
  camera: hasCamera() ? openCamera(folder) : undefined,
  onEvent(entry) {
    // From here on, the list on the screen is an old one, and so is one that is not on it yet.
    if (entry.type === "launched" || entry.type === "told") [offered, moment] = [[], moment + 1];
    const text = desk.headline(entry);
    const needsPerson = entry.type === "asked";
    if (["text", "notice", "finished", "race", "note"].includes(entry.type)) print(folded(text));
    else if (text !== "") print(needsPerson ? styleText("yellow", text) : entry.type === "tool" ? styleText("dim", text) : text);
    const isLead = entry.agent === room.coordinator?.id;
    if (isLead && entry.type === "text") isChoice = /^\s*1[.)]\s/m.test(entry.text) && /\?\s*$/.test(entry.text);
    if (needsPerson) ring();
    if (entry.type !== "finished") return;
    // The coordinator hears about its agents just after this.
    setImmediate(() => {
      const agent = room.agents.find(({ id }) => id === entry.agent)!;
      if (!agent.onTeam && ["finished", "stopped", "stuck"].includes(room.standing(agent))) {
        ring();
        void showNext();
      }
      exitWhenIdle();
    });
  },
  // Later, so that this comes after the answer to what the person typed.
  onPlan: () => setImmediate(() => {
    const { plan } = autopilot;
    if (!plan) return exitWhenIdle();
    const seconds = Math.round((plan.at - Date.now()) / 1000);
    if (seconds < 90) print(`Autopilot goes on in ${seconds} seconds: ${clean(plan.title)}${terminal ? "\nTo have it wait, write something. To turn it off, type /auto off." : ""}`);
  }),
  onBuildsEnd(ended) {
    // The coordinator's own trail says it already.
    if (!room.coordinator) print(clean(outcomeOf(ended)));
    ring();
    if (!room.agents.some(isBusy)) void showNext();
  },
  runInTerminal: terminal && ((about, [program, ...args]) => handTo([{ about, command: [program!, ...args] }])),
});

/** Has the terminal call the person, who can be in another window. */
const ring = () => terminal && process.stdout.write("\x07");

/** Ends what has the terminal for itself, when the person presses Ctrl+C. */
let giveUp = new AbortController();
/** Gives the terminal to one thing alone, such as a sign-in. Whatever agents say meanwhile comes after it. */
async function alone<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (held) throw new Error("Something else needs the terminal for itself just now. When that is done, type this again.");
  held = [];
  giveUp = new AbortController();
  try {
    return await work(giveUp.signal);
  } finally {
    const missed = held.filter(Boolean);
    held = undefined;
    missed.forEach(print);
  }
}

interface ForTerminal {
  about: string;
  command: [program: string, ...args: string[]];
}
/** Hands the terminal to other programs, one after the other. Returns whether all of them did what they should. */
const handTo = (programs: ForTerminal[]): Promise<boolean> => alone(() => runHere(programs));
async function runHere(programs: ForTerminal[]): Promise<boolean> {
  terminal!.pause();
  process.stdin.setRawMode(false);
  const ends: unknown[] = [];
  try {
    for (const { about, command: [program, ...args] } of programs) {
      console.log(`\n${about}\n`);
      ends.push(await new Promise((done) => spawn(program, args, { stdio: "inherit" }).on("close", done).on("error", done)));
    }
    return ends.every((end) => end === 0);
  } finally {
    if (!isClosed) {
      process.stdin.setRawMode(true);
      terminal!.resume();
    }
  }
}

/** Signs in to one tool, or to each one that needs it. The sign-in stays between the provider's own program and the person. */
async function login(name: string | undefined): Promise<string> {
  if (name === github.id) return loginToGitHub();
  const setUp = providers.find(({ id }) => id === name)?.setUp;
  if (setUp) return desk.run([setUp]);
  const tools = (await room.tools()).filter(({ provider }) => !provider.setUp);
  const wanted = tools.filter(({ provider, readiness }) => (name ? provider.id === name : readiness.state === "signed out"));
  if (name && wanted.length === 0) return `Name a tool: ${tools.map(({ provider }) => provider.id).join(" or ")}`;
  await handTo(wanted.filter(({ readiness }) => readiness.state !== "not installed").map(({ provider: { id, name, program = id, signIn } }) => ({
    about: `Signing in to ${name}. This is its own program. Teletraan I doesn't see what you type here.`,
    command: [...commandFor(program), ...signIn],
  })));
  return desk.run(["tools"]);
}

async function loginToGitHub(): Promise<string> {
  const { state, detail } = await github.check();
  if (state === "ready") return `You are signed in to GitHub already, as ${clean(detail ?? "")}.`;
  if (state === "signed out") await handTo([{ about: "Signing in to GitHub. This is its own program. Teletraan I doesn't see what you type here.", command: [...commandFor(github.program), ...github.signIn] }]);
  await builds.look();
  return describeBuilds(builds);
}

/** Runs the maker's own installer for a tool, once the person has seen what that is. */
async function install(given: string | undefined): Promise<string> {
  const missing = (await room.tools()).filter(({ provider, readiness }) => readiness.state === "not installed" && provider.installer);
  const [tool] = given ? missing.filter(({ provider }) => provider.id === given) : missing;
  if (!tool) return desk.run(["tools"]);
  const { program, installer } = tool.provider;
  const name = providers.find(({ id }) => id === program)?.name ?? tool.provider.name;
  const { line, command } = installWith(installer!);
  return alone(async (signal) => {
    console.log(`This is the installer that the makers of ${name} give out:\n  ${line}`);
    const sure = await new Promise<string>((done) => {
      signal.addEventListener("abort", () => (console.log(), done("")), { once: true });
      terminal!.question("Run it? [y/N] ", { signal }, done);
    });
    if (!/^\s*y/i.test(sure)) return "Nothing was installed.";
    await runHere([{ about: `Installing ${name}.`, command }]);
    return desk.run(["tools"]);
  });
}

/**
 * Reads one line away from the one that the person usually types into. A hidden one shows nowhere, and no history has it.
 * Undefined if the person thinks better of it.
 */
function readAlone(question: string, isHidden = false): Promise<string | undefined> {
  // What was pasted too early may not wait there for the next Enter.
  terminal!.write(null, { ctrl: true, name: "e" });
  terminal!.write(null, { ctrl: true, name: "u" });
  cursorTo(process.stdout, 0);
  clearLine(process.stdout, 0);
  process.stdout.write(question);
  let typed: string | undefined = "";
  let isOver = false;
  let end: NodeJS.Timeout | undefined;
  const usual = process.stdin.listeners("keypress") as ((...args: any[]) => void)[];
  return new Promise((done) => {
    const finish = () => {
      process.stdin.off("keypress", hear);
      usual.forEach((listener) => process.stdin.on("keypress", listener));
      process.stdout.write("\n");
      done(typed?.trim());
    };
    const hear = (text: string | undefined, { name, ctrl }: { name?: string; ctrl?: boolean }) => {
      clearTimeout(end);
      if (!isOver) {
        const isEnter = name === "return" || name === "enter";
        if (ctrl && (name === "c" || name === "d")) typed = undefined;
        else if (name === "backspace") typed = typed!.slice(0, -1);
        else if (!ctrl && !isEnter && text) typed += text;
        isOver = typed === undefined || (isEnter && typed.trim() !== "");
        if (!isHidden && !isEnter) {
          cursorTo(process.stdout, 0);
          clearLine(process.stdout, 0);
          process.stdout.write(clean(`${question}${typed ?? ""}`));
        }
        if (!isOver && !isEnter) return;
      }
      // Somebody who pastes a key can have more on the clipboard: an empty line before it, or something else after it. All
      // of that comes at once, and none of it may end up where the person types to the agents.
      end = setTimeout(finish, 100);
    };
    usual.forEach((listener) => process.stdin.off("keypress", listener));
    process.stdin.on("keypress", hear);
  });
}

/** Connects a service to the free pool. The person reads what it does with their files first, and then gives it their own key. */
async function connect([id, more, ...rest]: string[]): Promise<string> {
  if (!id) return desk.run(["pool"]);
  const url = more && /^https?:/i.test(more) ? more : undefined;
  const noKeyHere = (line: string) => `Only type: ${line}\nA key has no place in that line, because the line stays on the screen. If you just typed one, delete it in your account there, and make a new one.`;
  // This takes the terminal before anything else, because the next line can be here already, and it can be a key.
  return alone(async (signal) => {
    if (!isServiceName(id)) return noKeyHere("/pool add, and then a name from the list that /pool shows");
    const source = url ? undefined : await pool.about(id);
    if (rest.length > 0 || (more && source && !source.needs?.looks.test(more))) return noKeyHere(`/pool add ${id}${url ? ` ${url}` : ""}`);
    const name = source?.name ?? id;
    if (source) console.log(["", styleText("bold", name), ...beforeYouConnect(source)].join("\n"));
    let [account, key]: (string | undefined)[] = [url ? undefined : more, ""];
    if (!source || source.keyPage || source.isOwn) {
      if (source?.keyPage) console.log(`\nGet a key there, with an account of your own: ${source.keyPage}`);
      if (source?.needs && !account) {
        console.log(`Your ${source.needs.name}. ${source.needs.where}`);
        account = await readAlone("> ");
        if (!account) return "Nothing was connected.";
      }
      console.log(`${source?.keyPage ? "Paste the key" : "If it needs a key, paste it"}. You won't see it, and it goes into this computer's keychain. Then press Enter.`);
      key = await readAlone("Key: ", true);
    }
    if (key === undefined || (source?.keyPage && !key)) return "Nothing was connected.";
    console.log("One moment. This asks whether the key works.");
    await pool.add(id, { ...(key && { key }), account, url, signal });
    return `${name} is connected.\n\n${await desk.run(["pool"])}`;
  }).catch(({ name, message }: Error) => (name === "AbortError" ? "Nothing was connected." : clean(message)));
}

/** These need the terminal for themselves. */
const inTerminal: Record<string, (words: string[]) => Promise<string>> = {
  login: ([name]) => login(name),
  install: ([name]) => install(name),
  pool: ([what, ...words]) => (what === "add" ? connect(words) : desk.run(["pool", ...(what ? [what, ...words] : [])])),
};
const act = ([command = "", ...words]: string[]) => (terminal && Object.hasOwn(inTerminal, command) ? inTerminal[command]!(words) : desk.run([command, ...words]));

/** After these, the person can be at a loss for what to do. */
const leadsOn = ["changes", "keep", "merge", "push", "builds", "resume", "undo", "use", "install", "login", "pool", "stop", "auto", "clean"];

/** Does what a person typed. */
async function answer(line: string): Promise<void> {
  const number = offered.length > 0 && /^\s*\d\s*$/.test(line) ? Number(line) : undefined;
  const typed = number === undefined ? readLine(line) : offered[number - 1]?.does;
  if (!typed) return print(`The list goes from 1 to ${offered.length}.`);
  if ("message" in typed) {
    if (!typed.message) return print("");
    print(await desk.say(typed.message));
    // It could not start, such as without a sign-in.
    return room.agents.some(isBusy) ? undefined : showNext();
  }
  const [command = ""] = typed.command;
  if (command === "quit") return leave(typed.command.includes("--yes"));
  if (command === "next") return showNext();
  const said = await act(typed.command);
  print(["changes", "log", "show", "status"].includes(command) ? said : folded(said));
  if (leadsOn.includes(command) && !room.agents.some(isBusy)) await showNext();
}

let warned = false;
async function leave(sure: boolean): Promise<void> {
  const busy = room.agents.filter(isBusy).length;
  if (busy > 0 && !sure) {
    warned = true;
    const say = held ? console.log : print;
    return say(`${busy === 1 ? "An agent is" : `${busy} agents are`} still busy. To stop and leave, press Ctrl+C again or type: /quit --yes`);
  }
  await room.close();
  // A merge writes the files itself, and must not stop halfway.
  const waiting = setTimeout(() => print("This closes once your files are complete."), 1000);
  await allDone();
  clearTimeout(waiting);
  process.exit(0);
}

// If somebody closes the terminal's window, nothing can be read or shown any more. That is no reason to stop halfway through a merge.
for (const stream of [process.stdin, process.stdout, process.stderr, terminal]) stream?.on("error", () => {});
for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => void leave(true));
// While the person signs in, Ctrl+C is meant for the provider's program.
process.on("SIGINT", () => held ?? void leave(true));
terminal?.on("SIGINT", () => (held && !giveUp.signal.aborted ? giveUp.abort() : void leave(warned)));
terminal?.on("close", () => void leave(true));
// A key that was pasted too early doesn't come back with the arrow keys either.
terminal?.on("history", (lines: string[]) => void (held && lines.shift()));
terminal?.on("line", (line) => {
  warned = false;
  // It can be the rest of something that was pasted, such as a key.
  if (held && !line.trim().startsWith("/")) return print("What you typed meanwhile went nowhere. Type it again.");
  answer(line).catch(({ message }: Error) => print(clean(message)));
});

if (terminal) {
  void canMakeSandbox().then((can) => can || print(`This computer doesn't let agents make their sandbox yet. Set that up once, in another terminal:\n  ${sandboxStep}`));
  const { top, store } = await projectAt(repo);
  print(isHome(repo) && store
    ? "This is your home folder, so agents see only names in here, and ask you for what they need. To work on one project instead, go to its folder first, or type: teletraan --folder path/to/it\nSay what you want done, or type /help."
    : `Teletraan I works on copies of ${top}. Say what you want done, or type /help.`);
}
/** Shows what there is to work with, and what the person could start with. */
async function begin(): Promise<void> {
  // The list also depends on the builds, but it doesn't wait long for GitHub.
  const looked = Promise.race([builds.look(), sleep(4000)]);
  const states = (await room.tools()).flatMap(({ provider, readiness }) => (provider.helperOnly ? [] : readiness.state));
  const first = states.includes("signed out") ? "First, sign in once." : "First, get a tool, and sign in to it once.";
  const named = (type: "conjunction" | "disjunction", areHelpers: boolean) => new Intl.ListFormat("en", { type }).format(providers.filter(({ helperOnly = false, setUp }) => helperOnly === areHelpers && !setUp).map(({ name }) => name));
  if (!states.includes("ready")) print(folded(`\n${first} Teletraan I has no account of its own. It runs on ${named("disjunction", false)}, with your own subscription, and one is enough. ${named("conjunction", true)} can help it then. Each signs in with its own program, in your browser. Without a subscription, it can work with free AIs: /pool\n`).replace(first, styleText("bold", first)));
  print(folded(await desk.run(["tools"])));
  await looked;
  if (builds.latest && builds.latest.state !== "passed") print(clean(outcomeOf(builds.latest)));
  await showNext();
}
if (terminal && command.length === 0) void begin();
// A goal is one argument with spaces in it. A single word that isn't a command is more likely a typing mistake.
const isGoal = command.length === 1 && /\s/.test(command[0]!);
if (isGoal && steps > 0) autopilot.start(steps);
if (command.length > 0) print(await (isGoal ? desk.say(command[0]!) : act(command)));
exitWhenIdle();
