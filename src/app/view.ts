import type { Build, Builds } from "../builds.ts";
import type { How } from "../console.ts";
import type { Agent, Entry, Pending, Standing } from "../core.ts";
import type { Step } from "../next.ts";
import type { Picture } from "../pictures.ts";
import type { Left } from "../plan.ts";
import type { Note, Notes, Scope } from "../memory.ts";
import type { Lane, Race } from "../race.ts";
import type { Unsent } from "../remote.ts";
import type { ApprovalRequest, Helper, Readiness } from "../types.ts";
import type { SourceView } from "../pool/pool.ts";
import type { placeOf } from "../pool/words.ts";
import type { NewPart } from "../whats-new.ts";
import type { Heard } from "./listener.ts";

// What crosses over between the app and the page in its window. All of it is plain data, and what an agent wrote is cleaned first.

/** Shows which tools can be used. */
export interface ToolsView {
  tools: ToolView[];
  /** What the person still has to type in a terminal before agents can make their sandbox. */
  missingStep?: string;
  /** Set where some agents ask before every command, and says why. */
  aboutAsking?: string;
  /** Set while the person signs in to GitHub. They type the code on GitHub's page. */
  gitHubSignIn?: { code?: string };
  /** Every AI that can be in the free pool. Missing until the person looks at it. */
  pool?: PoolRow[];
  /** What somebody can do who has no AI on their own computer yet. */
  poolAdvice?: string;
}

/** One AI of the free pool, or one that could be in it, in words for a person. */
export interface PoolRow extends Pick<SourceView, "id" | "name" | "kind" | "state" | "isOn" | "isOwn" | "model" | "models" | "needs"> {
  place: ReturnType<typeof placeOf>;
  standing: string;
  privacy: string;
  /** What is free there. */
  gives?: string;
  /** Whether it needs a key. */
  hasKey: boolean;
  hasTerms: boolean;
  /** What to know before they connect it. */
  about: string[];
}

export interface ToolView {
  id: string;
  name: string;
  /** Set when its commands don't run in a sandbox that we can check. */
  commands?: "ask" | "elsewhere";
  /** Set when it can work for Teletraan I, but not run it. */
  helperOnly?: true;
  /** Set when others go first, wherever Teletraan I chooses. */
  isLast?: true;
  /** What opens in place of a sign-in. */
  setUp?: string;
  state: Readiness["state"] | "looking";
  /** What it can use if the person names one of these as the model, although it is not ready for any other job. */
  byName?: string[];
  /** What kind of account it uses, or what went wrong. */
  detail?: string;
  /** Whether its agents ask before every command here. */
  asksFirst?: boolean;
  /** Whether its agents can download packages without asking. If it isn't said, they can. */
  canDownload?: boolean;
  /** What its maker's installer is, as a line for a terminal, if it is not on this computer. */
  installLine?: string;
  /** The last thing that the installer said, while it runs. */
  installing?: string;
  /** What is left of the person's plan, if the tool says. */
  left?: Left;
  /** Whether the provider's program waits for the person to sign in, in the browser. */
  signingIn?: boolean;
}

/** Shows one project. */
export interface DeskView {
  /** A plain one is not kept by Git, so there are no branches to talk about. */
  project: { name: string; path: string; isPlain: boolean };
  /** The coordinator comes first. */
  agents: AgentView[];
  /** Requests waiting for an answer, oldest first. */
  requests: RequestView[];
  /** Commands that run without asking, because the person allowed them every time. */
  everyTime: string[];
  /** Files that more than one agent changed. */
  clashes: { file: string; names: string[] }[];
  /** The last race, if there was one since the project was opened. */
  race?: RaceView;
  /** What the person can do next, the most useful first. */
  next: Step[];
  /** Missing while it is off. */
  autopilot?: { left: number; plan?: { title: string; at: number } };
  /** What the person chose to run agents on. */
  tool?: string;
  /** What keeps the person from seeing the builds of this project. */
  buildsMissing?: "signed out" | "not installed";
  /** What GitHub runs for the branch that the person is on, if it runs something. */
  builds?: BuildsView;
  memory: MemoryView;
}

/** What is kept in mind from one job to the next. */
export interface MemoryView extends Notes {
  /** Why the notes can't be read. */
  problem?: string;
}

/** Agents that do the same task, and those who test what came of it. All of them are named by their ids. */
export interface RaceView extends Pick<Race, "task" | "phase" | "why"> {
  lanes: LaneView[];
  winner?: string;
  /** How often each tool won here so far, in words. */
  scores: string;
}

export interface LaneView extends Pick<Lane, "state" | "faults" | "tried" | "trouble" | "said"> {
  racer: string;
  tester?: string;
  /** How it stands, in words. */
  about: string;
}

export interface BuildsView extends Omit<Builds, "list"> {
  /** What needs a look first. "about" is all there is to say about a build, in words. */
  list: (Build & { about: string })[];
  /** Whether Teletraan I was asked to fix what failed. */
  isBeingFixed: boolean;
}

/** What a push would send, and where to. */
export interface UnsentView extends Unsent {
  /** Such as "GitHub". */
  website: string;
  branch: string;
  project?: string;
}

export interface AgentView extends Pick<Agent, "id" | "name" | "provider" | "task" | "coordinates" | "onTeam" | "asksFirst" | "message"> {
  standing: Standing;
  /** Where its changes are now. Always "none" for the coordinator's agents, because it takes over what they did. */
  changes: "none" | "to look over" | "kept" | "elsewhere" | "merged" | "taken back";
  /** Whether its merge is the last one, which the person can take back. */
  canUndo: boolean;
  /** How many files it changed. */
  files: number;
  /** The first of those files. */
  changed: string[];
  /** Its subagents since it last began to work. */
  helpers: Helper[];
  /** The last thing that it or a helper of it did, while it works. */
  now?: string;
  branch?: string;
  /** Whether it can see the names of everything in the person's folder, because that is too big for a copy. */
  seesNames: boolean;
  /** What it took for the person to see, the newest one last. */
  pictures: PictureView[];
}

/** A picture of a page that an agent made. The page gets it at /pictures/, then the agent's id, then its name. */
export interface PictureView extends Pick<Picture, "text" | "width" | "height"> {
  name: string;
}

export interface RequestView extends ApprovalRequest, Pick<Pending, "number" | "risks" | "isRepeat" | "asksFirst"> {
  /** The id of the agent that asks. */
  agent: string;
  /** When autopilot refuses it, in milliseconds. */
  until?: number;
}

export interface ChangeView {
  branch: string;
  files: { file: string; added?: number; removed?: number }[];
  /** What to look at before a merge. */
  advice?: string;
}

/** What a window shows. */
export interface View extends ToolsView {
  /** Missing in a window that waits for the person to choose a project. */
  desk?: DeskView;
  /** The path of the project that it is about to show. */
  opening?: string;
  /** Paths of projects that were open before, newest first. */
  recent: string[];
  /** Whether it says out loud when an agent needs the person. */
  speaks: boolean;
  look: Look;
  speech: SpeechView;
  /** What came with an update, and what the person has not seen yet. */
  isNew: NewPart[];
}

/** How the person set up what they see. It is the same in every window. */
export interface Look extends Layout {
  /** How big everything is in this window now, where 1 is normal. */
  zoom: number;
  /** Whether that follows the size of the window, and not a choice of the person. */
  isAutomatic: boolean;
}

/** What the person dragged or switched. What is missing is as it comes. */
export interface Layout {
  /** How wide the agents on the left are, in pixels of the page. */
  left?: number;
  /** How wide the panel on the right is. */
  right?: number;
  /** What is in the middle. */
  middle?: "map" | "team";
}

/** What it takes to talk with Teletraan I: a program and what it learned, on this computer. */
export interface SpeechView {
  state: "missing" | "getting" | "ready";
  /** How many bytes it is, and how many of them are here. */
  bytes: number;
  here: number;
  /** Why it is not here, or why it doesn't run. */
  problem?: string;
}

/** How it stands with the person's phone. */
export interface PhoneView {
  isOn: boolean;
  /** How many phones are paired. */
  paired: number;
  /** A code to read with the phone, as a picture and as the text in it. It works once. */
  code?: { picture: string; text: string };
  /** Why it can't be used. */
  problem?: string;
}

/** What the page hears. */
export interface News {
  view: View;
  entries: Entry[];
  /** Whether these are all entries there are, and not only the new ones. */
  isAll: boolean;
}

// What the page can ask for. Text that comes back is for the person to read. It is empty when there is nothing to say.

export interface DeskCalls {
  /** Passes a message on to the coordinator, or to another agent. */
  say(message: string, how?: How): Promise<string>;
  /** Does what a command says, exactly as in the command line. */
  run(words: string[]): Promise<string>;
  /** Reads a line as if it was typed into the command line. */
  type(line: string): Promise<string>;
  changes(agent: string): Promise<ChangeView>;
  /** What an agent changed in one file. */
  diff(agent: string, file: string): Promise<string>;
  searchLog(words: string): Promise<{ at: string; text: string }[]>;
  /** Keeps something in mind that the person wrote or said. */
  remember(text: string): Promise<Note>;
  forgetNote(id: string): Promise<Note>;
  /** Has a note count for all projects, or for this one alone. */
  moveNote(id: string, to: Scope): Promise<Note>;
  /** The part of a build's log that says why it failed. */
  reason(job: number): Promise<string>;
  /** Looks at what a push would send. Undefined if there is nothing. */
  unsent(): Promise<UnsentView | undefined>;
}

export interface ToolCalls {
  signIn(tool: string): void;
  cancelSignIn(tool: string): void;
  /** Runs the installer that belongs to a tool. */
  install(tool: string): void;
  /** Looks again at what is in the free pool. */
  lookAtPool(): Promise<void>;
  /** Connects an AI to it. A key goes into this computer's keychain, and nowhere else. Fails if the key doesn't work. */
  connectToPool(id: string, how?: { key?: string; account?: string; url?: string }): Promise<void>;
  /** Takes one out of it, has every job begin there, or chooses its first model. */
  changePool(what: "remove" | "first" | "model", id: string, model?: string): Promise<void>;
}

export interface WindowCalls {
  /** Has everything there is to show sent again. */
  start(): void;
  /** Opens a project. Without a path, the person chooses a folder. */
  openProject(path?: string): Promise<string>;
  /** Turns the voice on or off, in every window and from now on. */
  setVoice(speaks: boolean): void;
  /** Keeps what the person dragged or switched. A width of 0 puts it back to how it came. */
  setLayout(layout: Layout): void;
  /** Makes everything bigger or smaller, or lets it follow the window again. */
  setSize(step: "bigger" | "smaller" | "automatic"): void;
  /** Turns on or off that a phone can reach this computer, makes a new code to pair one, or forgets all of them. */
  phone(what?: "on" | "off" | "pair" | "forget"): Promise<PhoneView>;
  /** The person has seen what is new. */
  sawNew(): void;
  /** Shows a page in the person's own browser: where to get a tool, where to sign in to it, the builds on GitHub, or a service of the free pool. */
  openPage(about: "get" | "sign in" | "builds" | "wsl" | "key" | "terms", tool?: string): void;
  /** Shows where the system keeps who may use the microphone. */
  openMicrophoneSettings(): void;
}

export interface SpeechCalls {
  /** Gets what it takes to talk, once for all windows. */
  getSpeech(): void;
  /** Stops getting it. What is here stays, so that it can go on from there. */
  stopSpeech(): void;
  /** Starts to listen, and forgets what was said before. Returns true once it does. */
  listen(): Promise<boolean>;
  /** Takes what the microphone heard since the last time: one channel with 16,000 numbers a second. */
  hear(sound: Int16Array): Promise<Heard>;
  /** The person is done. Returns every word. */
  understand(): Promise<string>;
  /** The person thought better of it. */
  forget(): Promise<void>;
  /** Makes speech out of a text, with one of ten voices. */
  speak(text: string, speaker: number): Promise<{ sound: Int16Array; rate: number }>;
}

export type Calls = DeskCalls & ToolCalls & WindowCalls & SpeechCalls;
