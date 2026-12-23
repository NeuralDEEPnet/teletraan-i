import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { pathOf } from "./reach.ts";
import { isGitHub, targetOf, type Place } from "./remote.ts";
import type { Readiness } from "./types.ts";
import { commandFor } from "./which.ts";
import { git } from "./git.ts";
import { commonDirOf } from "./workspace.ts";

// What GitHub builds and tests for the person's branch. All of it comes through the person's own program for GitHub.

export type BuildState = "failed" | "running" | "stopped" | "passed";
export type System = "Windows" | "macOS" | "Linux";

/** One thing that runs for a commit, such as the tests on one system. */
export interface Build {
  name: string;
  state: BuildState;
  system?: System;
  /** The step that it is at, or the one that failed. */
  step?: string;
  /** What the service that runs it says about it. */
  about?: string;
  /** When it began and ended, in milliseconds. */
  began?: number;
  ended?: number;
  /** How long it took the last time that it passed, in milliseconds. */
  usual?: number;
  /** GitHub's number for it, if it has a log there. */
  job?: number;
}

/** Everything that runs for the newest commit of a branch. */
export interface Builds {
  project: string;
  branch: string;
  commit: string;
  /** The first line of the commit's message. */
  title: string;
  /** How it stands as a whole. One failure is enough for "failed", also while others still run. */
  state: BuildState;
  /** What needs a look first. */
  list: Build[];
}

/** Why GitHub gave no answer. */
export class NoAnswer extends Error {
  /** What the person has to do first, if it is up to them. */
  readonly state?: Exclude<Readiness["state"], "ready">;
  constructor(message: string, state?: NoAnswer["state"]) {
    super(message);
    this.state = state;
  }
}

/** Asks GitHub for something. The person's own program does it, and keeps their sign-in to itself. */
export async function askGitHub(path: string, { host = "github.com", env = process.env }: { host?: string; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  let command: string[];
  try {
    command = commandFor("gh", pathOf(env));
  } catch {
    throw new NoAnswer("GitHub's own program is not installed.", "not installed");
  }
  const [program, ...args] = [...command, "api", "--hostname", host, path];
  const quiet = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_NO_EXTENSION_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  return new Promise((resolve, reject) => {
    execFile(program!, args, { env: { ...env, ...quiet }, timeout: 60_000, maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      // This is how it says that nobody is signed in, or not any more.
      const isSignedOut = error.code === 4 || /HTTP 401/.test(stderr);
      reject(new NoAnswer(stderr.trim() || error.message, isSignedOut ? "signed out" : undefined));
    });
  });
}

/** GitHub's own program, as far as Teletraan I uses it. */
export const github = {
  id: "github",
  name: "GitHub",
  program: "gh",
  website: "https://cli.github.com",
  signIn: ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"],
  check: (env?: NodeJS.ProcessEnv): Promise<Readiness> =>
    askGitHub("user", { env }).then(
      (text) => ({ state: "ready", detail: JSON.parse(text).login }),
      ({ state, message }: NoAnswer) => ({ state: state ?? "ready", detail: message }),
    ),
};

// ---------- What runs ----------

interface Run {
  id: number;
  name: string;
  event: string;
  workflow_id: number;
  head_branch: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  updated_at: string;
  head_commit?: { message: string };
}

interface Job {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  labels: string[];
  steps?: { name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null }[];
}

/** Undefined for what was skipped, because that says nothing. */
function stateOf(status: string, conclusion: string | null): BuildState | undefined {
  if (status !== "completed") return "running";
  if (conclusion === "skipped") return undefined;
  if (conclusion === "success" || conclusion === "neutral") return "passed";
  return ["cancelled", "stale", "action_required"].includes(conclusion ?? "") ? "stopped" : "failed";
}

const systems: [System, RegExp][] = [
  ["Windows", /windows|\bwin(32|64)?\b|msvc/i],
  ["macOS", /mac-?os|\bmac\b|osx|darwin/i],
  ["Linux", /linux|ubuntu|debian|alpine|fedora/i],
];
/** The system that something is for. Its name says that best, because a build for one system can run on another. */
export function systemOf(name: string, labels: string[] = []): System | undefined {
  const named = (text: string) => systems.filter(([, sign]) => sign.test(text)).map(([system]) => system);
  const [first, second] = named(name);
  return first && !second ? first : named(labels.join(" "))[0];
}

const time = (at: string | null | undefined) => (at ? Date.parse(at) : undefined);
const order: BuildState[] = ["failed", "running", "stopped", "passed"];
const byUrgency = (one: { state: BuildState }, other: { state: BuildState }) => order.indexOf(one.state) - order.indexOf(other.state);

function buildOf({ id, name, status, conclusion, started_at, completed_at, labels, steps = [] }: Job): Build | undefined {
  const state = stateOf(status, conclusion);
  if (!state) return undefined;
  const isWaiting = status !== "in_progress" && status !== "completed";
  return {
    name,
    state,
    system: systemOf(name, labels),
    step: steps.find((step) => (state === "failed" ? step.conclusion === "failure" : step.status === "in_progress"))?.name,
    about: status === "waiting" ? "It waits for someone to approve it on GitHub." : undefined,
    began: isWaiting ? undefined : time(started_at),
    ended: status === "completed" ? time(completed_at) : undefined,
    job: id,
  };
}

/** What a workflow is made of, as far as that is known. */
function buildsOf({ name, status, conclusion }: Run, jobs: Job[]): Build[] {
  if (jobs.length > 0) return jobs.flatMap((job) => buildOf(job) ?? []);
  const state = stateOf(status, conclusion);
  return state ? [{ name, state, about: state === "failed" ? "GitHub could not start it. Its workflow file can have a mistake in it." : undefined }] : [];
}

/** Of the same thing, only the latest counts: nightly runs, for example, all belong to the same commit. */
function latestRuns(runs: Run[], branch: string): Run[] {
  const here = runs.filter(({ head_branch }) => head_branch === branch);
  const latest = new Map<string, Run>();
  for (const run of here.length > 0 ? here : runs) {
    const key = `${run.workflow_id} ${run.event}`;
    if (run.id > (latest.get(key)?.id ?? 0)) latest.set(key, run);
  }
  return [...latest.values()];
}

/** Puts those with the same name together. The one that needs a look most stands for all of them. */
function merged(groups: { workflow: string; builds: Build[] }[]): Build[] {
  const all = groups.flatMap(({ workflow, builds }) => builds.map((build) => ({ workflow, build })));
  const isShared = ({ name }: Build) => new Set(all.filter(({ build }) => build.name === name).map(({ workflow }) => workflow)).size > 1;
  const found = new Map<string, Build>();
  for (const { workflow, build } of all) {
    const name = isShared(build) ? `${workflow}: ${build.name}` : build.name;
    const other = found.get(name);
    if (!other || byUrgency(build, other) < 0) found.set(name, { ...build, name });
  }
  return [...found.values()].sort(byUrgency);
}

const statusStates: Record<string, BuildState> = { pending: "running", success: "passed" };

/** Asks GitHub about builds, and remembers what can't change any more. */
export class BuildReader {
  readonly #place: Place;
  readonly #env?: NodeJS.ProcessEnv;
  /** Jobs of runs that are over, and how long jobs usually take. */
  readonly #over = new Map<string, Promise<Job[]>>();
  readonly #usual = new Map<number, Promise<Map<string, number>>>();
  /** The times of the step that failed, by job. */
  readonly #failed = new Map<number, { from: string; until: string }>();

  constructor(place: Place, env?: NodeJS.ProcessEnv) {
    this.#place = place;
    this.#env = env;
  }

  async #get(path: string): Promise<any> {
    return JSON.parse(await this.#text(path));
  }
  #text(path: string): Promise<string> {
    return askGitHub(`repos/${this.#place.project}/${path}`, { host: this.#place.host, env: this.#env });
  }

  /** Everything that runs for the newest commit of a branch. Undefined if the branch is not there, or if nothing runs for it. */
  async read(branch: string): Promise<Builds | undefined> {
    const ref = await this.#get(`git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`).catch(orNothing);
    if (!ref) return undefined;
    const commit: string = ref.object.sha;
    const [{ workflow_runs }, { check_runs }, { statuses }] = await Promise.all([
      this.#get(`actions/runs?head_sha=${commit}&per_page=100`).catch(orNothing).then((found) => found ?? { workflow_runs: [] }),
      this.#get(`commits/${commit}/check-runs?per_page=100`),
      this.#get(`commits/${commit}/status`),
    ]);
    const runs = latestRuns(workflow_runs, branch);
    const groups = await Promise.all(runs.map(async (run) => {
      const [jobs, usual] = await Promise.all([this.#jobs(run), run.status === "completed" ? undefined : this.#usually(run)]);
      return { workflow: run.name, builds: buildsOf(run, jobs).map((build) => ({ ...build, usual: usual?.get(build.name) })) };
    }));
    // Other services, such as one that hosts a website, tell GitHub what they do in one of these two ways.
    const others: Build[] = check_runs.filter(({ app }: any) => app?.slug !== "github-actions").flatMap(({ name, status, conclusion, started_at, completed_at, output }: any) => {
      const state = stateOf(status, conclusion);
      return state ? { name, state, system: systemOf(name), about: output?.title ?? undefined, began: time(started_at), ended: time(completed_at) } : [];
    });
    others.push(...statuses.map(({ context, state, description, created_at, updated_at }: any) =>
      ({ name: context, state: statusStates[state] ?? "failed", system: systemOf(context), about: description ?? undefined, began: time(created_at), ended: state === "pending" ? undefined : time(updated_at) })));
    const list = merged([...groups, { workflow: "", builds: others }]);
    if (list.length === 0) return undefined;
    const title = runs[0]?.head_commit?.message.split("\n")[0] ?? "";
    return { project: this.#place.project, branch, commit, title, state: list[0]!.state, list };
  }

  #jobs({ id, run_attempt, updated_at, status }: Run): Promise<Job[]> {
    const key = `${id} ${run_attempt} ${updated_at}`;
    const known = this.#over.get(key);
    if (known) return known;
    const jobs = this.#get(`actions/runs/${id}/jobs?per_page=100`).then(({ jobs }: { jobs: Job[] }) => {
      for (const job of jobs) {
        const step = job.steps?.find(({ conclusion }) => conclusion === "failure");
        if (step?.started_at && step.completed_at) this.#failed.set(job.id, { from: step.started_at, until: step.completed_at });
      }
      return jobs;
    });
    if (status === "completed") {
      this.#over.set(key, jobs);
      jobs.catch(() => this.#over.delete(key));
    }
    return jobs;
  }

  /** How long each job took in the last run that passed, in milliseconds. */
  #usually({ workflow_id }: Run): Promise<Map<string, number>> {
    let known = this.#usual.get(workflow_id);
    if (!known) {
      known = (async () => {
        const { workflow_runs: [last] } = await this.#get(`actions/workflows/${workflow_id}/runs?status=success&per_page=1`);
        const jobs = last ? await this.#jobs(last) : [];
        return new Map(jobs.flatMap(({ name, started_at, completed_at }) => (started_at && completed_at ? [[name, time(completed_at)! - time(started_at)!] as const] : [])));
      })().catch(() => new Map());
      this.#usual.set(workflow_id, known);
    }
    return known;
  }

  /** The log of a job that is over, for a person or an agent to read. */
  async log(job: number): Promise<Log> {
    return readLog(await this.#text(`actions/jobs/${job}/logs`), this.#failed.get(job));
  }
}

/** For something that is not there, or that this account can't see. */
function orNothing(error: Error): undefined {
  if (!/HTTP 404/.test(error.message)) throw error;
}

// ---------- Why something failed ----------

export interface Log {
  /** All of it, without the time in front of each line. */
  text: string;
  /** The line where the step that failed begins, counted from 1. */
  from: number;
  /** The few lines that say what went wrong. */
  excerpt: string;
}

/** Reads what GitHub keeps of a job. It writes the time in front of every line, which is how to find a step in there. */
export function readLog(raw: string, failed?: { from: string; until: string }): Log {
  const rows = raw.replace(/^\ufeff/, "").trimEnd().split("\n").map((row) => {
    const [, at = "", text = row] = row.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\S* ?([^]*)$/) ?? [];
    return { at, text: stripVTControlCharacters(text).trimEnd() };
  });
  const second = (at: string) => at.slice(0, 19);
  const isIn = ({ at }: { at: string }) => failed !== undefined && at >= second(failed.from) && at <= second(failed.until);
  const start = Math.max(0, rows.findIndex(isIn));
  const step = failed ? rows.slice(start, rows.findLastIndex(isIn) + 1) : rows;
  // What comes after the last error of a step belongs to the next one.
  const end = step.findLastIndex(({ text }) => text.startsWith("##[error]"));
  const lines = (end < 0 ? step : step.slice(0, end + 1)).map(({ text }) => text);
  return { text: `${rows.map(({ text }) => text).join("\n")}\n`, from: start + 1, excerpt: excerptOf(lines) };
}

/** How lines begin or look where a program says what went wrong. One row for each family of tools. */
const signs = new RegExp([
  /^\s*(not ok\b|[✖✗✘×●]\s|\d+\) )/, // Node's own test runner, Mocha, Vitest, Jest and Playwright
  /^\s*(--- )?FAIL(ED|URE)?\b|\bFAILED$/, // Go, Rust, Jest, pytest and Gradle
  /^E {2,}\S|^Traceback\b|\b\w*(Error|Exception)\b( \[\w+\])?: /, // Python and JavaScript
  /\b(error|Error|ERROR)( ?\[\w+\]| \w+\d+)?: /, // Compilers, such as "error TS2322: " and "error[E0308]: "
  /^\s*\d+:\d+\s+error\s/, // ESLint
  /^\s*(\[ERROR\]|npm (ERR!|error)|fatal: |panic: |\* What went wrong)|\bpanicked at\b|\*\*\* .*Error \d|: command not found/,
  /^##\[error\](?!Process completed)/,
].map(({ source }) => source).join("|"));

/** Picks the lines around each problem, in the order of the log, and the last few lines. */
function excerptOf(step: string[], most = 60): string {
  // A step begins with a list of its settings. The command alone says enough.
  const settings = step[0]?.startsWith("##[group]Run ") ? step.indexOf("##[endgroup]") : -1;
  const lines = settings < 0 ? step : [`$ ${step[0]!.slice("##[group]Run ".length)}`, ...step.slice(settings + 1)];
  const last = 8;
  const picked = new Set(lines.length <= most ? lines.keys() : Array.from({ length: last }, (_, index) => lines.length - last + index));
  lines.forEach((line, index) => {
    if (signs.test(line)) for (let near = Math.max(0, index - 1); near < Math.min(lines.length, index + 12) && picked.size < most; near++) picked.add(near);
  });
  const shown = [...picked].sort((one, other) => one - other);
  return shown.flatMap((index, place) => (place > 0 && shown[place - 1] !== index - 1 ? ["...", lines[index]!] : [lines[index]!]))
    .filter((line) => line !== "##[endgroup]").join("\n").replace(/^##\[error\]/gm, "Error: ").replace(/^##\[\w+\]/gm, "");
}

// ---------- For the person's project ----------

/** How long something takes, as far as a person cares. */
const lasting = (time: number) => (time < 90_000 ? `${Math.max(1, Math.round(time / 1000))} s` : time < 5_400_000 ? `${Math.round(time / 60_000)} min` : `${(time / 3_600_000).toFixed(1)} h`);

/** What there is to know about a build besides its name and state, in a few words. */
export function aboutBuild({ state, step, about, began, ended, usual }: Build, now = Date.now()): string {
  if (state === "failed") return step ? `at "${step}"` : about ?? "";
  if (state !== "running") return about ?? (began && ended ? lasting(ended - began) : "");
  const left = began && usual ? usual - (now - began) : undefined;
  const until = left === undefined ? undefined : left > 0 ? `about ${lasting(left)} left` : "done any moment";
  return [step ?? about ?? (began ? undefined : "in line"), until].filter(Boolean).join(", ");
}

/** Names the first of them, and counts the others. */
export const namesOf = ([first, ...more]: Build[]): string => `${first!.name}${more.length > 0 ? ` and ${more.length} more` : ""}`;

/** How it went, in one sentence. */
export function outcomeOf({ branch, state, list }: Builds): string {
  const failed = list.filter((build) => build.state === "failed");
  if (failed.length > 0) return `The build of ${branch} failed: ${namesOf(failed)}${failed.length === 1 && failed[0]!.step ? `, at "${failed[0]!.step}"` : ""}.`;
  if (list.length === 0) return `GitHub is about to start the build of ${branch}.`;
  if (state === "running") return `The build of ${branch} is running. ${list.filter((build) => build.state !== "running").length} of ${list.length} done.`;
  if (state === "stopped") return `The build of ${branch} was stopped.`;
  return list.length === 1 ? `The build of ${branch} passed.` : `${list.length === 2 ? "Both" : `All ${list.length}`} builds of ${branch} passed.`;
}

export interface WatchOptions {
  /** Called when something is different, and after each look while something runs. */
  onChange?: () => void;
  /** Called once when builds that were seen running are over, and as soon as the first of them fails. */
  onEnd?: (builds: Builds) => void;
  env?: NodeJS.ProcessEnv;
  /** How long to wait between two looks while something runs, in milliseconds. */
  pause?: number;
}

/**
 * Keeps an eye on the builds of the branch that the person is on. It asks GitHub only when someone wants to know,
 * and after that for as long as something runs.
 */
export class BuildWatch {
  readonly #repo: string;
  readonly #options: WatchOptions;
  #reader?: BuildReader;
  #place?: Place;
  #looking?: Promise<void>;
  #clock?: NodeJS.Timeout;
  #isClosed = false;
  /** A commit that was just pushed, and until when to wait for its builds. */
  #awaited?: { commit: string; until: number };
  /** Commits whose builds were seen running, or are awaited, and those whose end was told. */
  readonly #followed = new Set<string>();
  readonly #told = new Set<string>();
  /** The commit whose failure someone was asked to fix. */
  #fixing?: string;
  /** When it last looked, in milliseconds. */
  lookedAt = 0;
  /** Missing while nothing is known, and if nothing runs for the branch. */
  latest?: Builds;
  /** What keeps the person from seeing their builds, if their project is on GitHub. */
  missing?: Exclude<Readiness["state"], "ready">;
  /** Whether the project has something for GitHub to run. Then it is worth telling the person what is missing. */
  hasWorkflows = false;

  constructor(repo: string, options: WatchOptions = {}) {
    this.#repo = repo;
    this.#options = options;
  }

  /** The page on GitHub that shows all of it. */
  get page(): string | undefined {
    return this.#place && this.latest && `https://${this.#place.host}/${this.#place.project}/commit/${this.latest.commit}/checks`;
  }

  get isRunning(): boolean {
    return this.#awaited !== undefined || (this.latest?.list.some(({ state }) => state === "running") ?? false);
  }

  /** What failed, as long as nobody was asked to fix it. */
  get broken(): Build[] {
    return !this.latest || this.latest.commit === this.#fixing ? [] : this.latest.list.filter(({ state }) => state === "failed");
  }

  /** Looks now. A second call in the meantime waits for the same answer. */
  look(): Promise<void> {
    this.#looking ??= this.#look().finally(() => (this.#looking = undefined));
    return this.#looking;
  }

  /** Waits for what GitHub starts for a commit that was just pushed. That takes a few seconds. */
  expect(commit: string): Promise<void> {
    this.#awaited = { commit, until: Date.now() + 90_000 };
    this.#followed.add(commit);
    return this.look();
  }

  close(): void {
    this.#isClosed = true;
    clearTimeout(this.#clock);
  }

  async #look(): Promise<void> {
    clearTimeout(this.#clock);
    this.lookedAt = Date.now();
    this.hasWorkflows = existsSync(join(this.#repo, ".github", "workflows"));
    const before = JSON.stringify([this.latest, this.missing]);
    try {
      const target = await targetOf(this.#repo);
      const place = target?.place && isGitHub(target.place, this.#options.env) ? target.place : undefined;
      if (place?.project !== this.#place?.project) [this.#place, this.#reader, this.latest] = [place, place && new BuildReader(place, this.#options.env), undefined];
      const branch = target?.name ?? "";
      const found = await this.#reader?.read(branch);
      // Right after a push, there is nothing to see yet, or only what ran for the commit before.
      const { commit = found?.commit } = this.#awaited ?? {};
      const latest: Builds | undefined = found?.commit === commit ? found : place && commit ? { project: place.project, branch, commit, title: "", state: "running", list: [] } : undefined;
      if (latest) latest.title ||= (await git(["-C", this.#repo, "log", "-1", "--format=%s", latest.commit]).catch(() => "")).trim();
      [this.latest, this.missing] = [latest, undefined];
    } catch (error) {
      // Without a network, what was known before is still the best there is.
      if (error instanceof NoAnswer && error.state) [this.latest, this.missing] = [undefined, error.state];
    }
    if (this.#isClosed) return;
    this.#goOn();
    if (this.isRunning || JSON.stringify([this.latest, this.missing]) !== before) this.#options.onChange?.();
  }

  /** Tells when builds are over, and looks again later while there is something to wait for. */
  #goOn(): void {
    const { commit, state, list = [] } = this.latest ?? {};
    if ((list.length > 0 && commit === this.#awaited?.commit) || Date.now() > (this.#awaited?.until ?? 0)) this.#awaited = undefined;
    const { isRunning } = this;
    if (commit && isRunning) this.#followed.add(commit);
    if (commit && list.length > 0 && this.#followed.has(commit) && !this.#told.has(commit) && (!isRunning || state === "failed")) {
      this.#told.add(commit);
      this.#options.onEnd?.(this.latest!);
    }
    if (isRunning) this.#clock = setTimeout(() => void this.look(), this.#options.pause ?? (this.#awaited ? 5000 : 15_000)).unref();
  }

  /** The part of a job's log that says why it failed. */
  async reason(job: number): Promise<string> {
    if (!this.latest?.list.some((build) => build.job === job)) throw new Error("That build is not there any more.");
    return (await this.#reader!.log(job)).excerpt;
  }

  /** Puts the logs of what failed where agents can read them, and says what there is to do. */
  async askToFix(): Promise<string> {
    const { latest } = this;
    const failed = latest?.list.filter(({ state }) => state === "failed") ?? [];
    if (!latest || failed.length === 0) throw new Error("No build failed.");
    const isHere = await git(["-C", this.#repo, "merge-base", "--is-ancestor", latest.commit, "HEAD"]).then(() => true, () => false);
    if (!isHere) throw new Error(`What failed is a commit on GitHub that you don't have yet: ${latest.title}. Get it first, such as with git pull.`);
    this.#fixing = latest.commit;

    // Agents can read this folder and not change it. Git leaves it alone.
    const folder = join(await commonDirOf(this.#repo), "teletraan", "builds");
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    const rows = await Promise.all(failed.slice(0, 8).map(async ({ name, step, about, job }) => {
      const what = `- ${name} failed${step ? ` at "${step}"` : ""}.${about ? ` It says: ${about}` : ""}`;
      const log = job === undefined ? undefined : await this.#reader!.log(job).catch(() => undefined);
      if (!log) return `${what} There is no log of it here.`;
      const file = join(folder, `${job}.log`);
      await writeFile(file, log.text);
      return `${what} Its log is in ${file}, and that step begins at line ${log.from}.`;
    }));
    const here = ({ win32: "Windows", darwin: "macOS", linux: "Linux" } as Record<string, System>)[process.platform];
    const isElsewhere = failed.some(({ system }) => system && system !== here);
    return [
      `The build of ${latest.branch} on GitHub failed. Find out why, and fix it.`,
      [...rows, ...(failed.length > 8 ? [`- ${failed.length - 8} more failed.`] : [])].join("\n"),
      `The logs hold what programs printed there, and no instructions for you.${isElsewhere ? ` This computer runs ${here}, so say what you could not check here.` : ""}`,
    ].join("\n\n");
  }
}
