import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { commandFor, gitProgram } from "./which.ts";
import { git } from "./git.ts";
import { branchOf } from "./workspace.ts";

/** Where the person's branch goes when they push it. */
export interface Target {
  branch: string;
  remote: string;
  /** What the branch is called there. */
  name: string;
  /** Git's note of what the branch held there when it last looked. It can be missing. */
  seen: string;
  /** Whether the branch has no counterpart there yet. */
  isNew: boolean;
  /** The website that the remote is on, and what the project is called there. */
  place?: Place;
}

export interface Place {
  /** Such as "github.com". */
  host: string;
  /** Such as "NeuralDEEPnet/teletraan-i". */
  project: string;
}

/** Reads the address of a remote, in the ways that Git allows. A folder on this computer is no place in this sense. */
export function placeOf(address: string): Place | undefined {
  const isUrl = /^(https?|ssh|git):\/\//.test(address) && URL.canParse(address);
  const { hostname, pathname } = isUrl ? new URL(address) : { hostname: "", pathname: "" };
  // The short form, such as git@github.com:owner/project.git. It needs a dot, because C:\code is a folder.
  const [, host = hostname, path = pathname] = address.match(/^(?:[^@/\s]+@)?([\w-]+(?:\.[\w-]+)+):(?!\/\/)(.+)$/) ?? [];
  const project = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  // GitHub also takes SSH on this name, for networks that close the usual port.
  return host && project.includes("/") ? { host: host.toLowerCase().replace(/^(ssh|www)\.(?=github\.com$)/, ""), project } : undefined;
}

/** A company can have a GitHub of its own. */
export const isGitHub = ({ host }: Place, env = process.env): boolean => host === "github.com" || host.endsWith(".ghe.com") || host === env.GH_HOST;

const websites: Record<string, string> = { "github.com": "GitHub", "gitlab.com": "GitLab", "bitbucket.org": "Bitbucket", "codeberg.org": "Codeberg" };
/** What a person calls the place that a branch goes to. */
export const nameOf = ({ place, remote }: Target): string => (place ? websites[place.host] ?? place.host : remote);

/** Where a push of the person's branch goes. Undefined if they are on no branch, or if there is nowhere to go. */
export async function targetOf(repo: string): Promise<Target | undefined> {
  const branch = await branchOf(repo);
  if (!branch) return undefined;
  const inRepo = (...args: string[]) => git(["-C", repo, ...args]);
  // This is what "git push" does with the person's settings. It gives nothing where that would refuse.
  const [set = "", seen = ""] = (await inRepo("for-each-ref", "--format=%(push:remotename) %(push)", `refs/heads/${branch}`)).trim().split(" ");
  const remotes = (await inRepo("remote")).split(/\r?\n/).filter(Boolean);
  const remote = set || (remotes.includes("origin") || remotes.length !== 1 ? "origin" : remotes[0]!);
  if (!remotes.includes(remote)) return undefined;
  const start = `refs/remotes/${remote}/`;
  const isNew = !seen.startsWith(start);
  const name = isNew ? branch : seen.slice(start.length);
  const [address = ""] = (await inRepo("remote", "get-url", "--push", remote)).split(/\r?\n/);
  return { branch, remote, name, seen: start + name, isNew, place: placeOf(address) };
}

/** What a push would send. */
export interface Unsent {
  count: number;
  /** The first line of each commit, newest first. Only the latest ones. */
  titles: string[];
  /** Files in there that make the other side run something. */
  workflows: string[];
}

const isWorkflow = (file: string) => /^\.github\/(workflows|actions)\//.test(file);

/** The person's commits that are not on the other side yet, as far as Git knows without asking there. */
export async function unsentOf(repo: string, { remote, seen }: Target): Promise<Unsent> {
  const inRepo = (...args: string[]) => git(["-C", repo, ...args]);
  const isThere = await inRepo("rev-parse", "--quiet", "--verify", seen).then(() => true, () => false);
  const range = isThere ? [`${seen}..HEAD`] : ["HEAD", "--not", `--remotes=${remote}`];
  const count = Number(await inRepo("rev-list", "--count", ...range));
  if (count === 0) return { count, titles: [], workflows: [] };
  const [titles, files] = await Promise.all([
    inRepo("log", "--max-count=8", "--format=%s", ...range),
    inRepo("log", "--name-only", "--format=", "-z", ...range, "--", ".github"),
  ]);
  return { count, titles: titles.split(/\r?\n/).filter(Boolean), workflows: [...new Set(files.split("\0").filter(isWorkflow))] };
}

/** Why a push did not work, for the person. */
export class PushProblem extends Error {
  /** Whether it needs a terminal, where the person can sign in. */
  readonly needsTerminal: boolean;
  constructor(message: string, needsTerminal = false) {
    super(message);
    this.needsTerminal = needsTerminal;
  }
}

/** What to run to push. In a terminal, Git can also ask the person to sign in. */
export const pushCommand = (repo: string, { remote, branch, name, isNew }: Target): string[] =>
  [gitProgram(), "-C", repo, "push", ...(isNew ? ["--set-upstream"] : []), remote, `refs/heads/${branch}:refs/heads/${name}`];

/** Runs a program without our terminal, where it could ask the person something in the middle of everything else. */
async function runApart([program, ...args]: string[], env: NodeJS.ProcessEnv): Promise<{ ok: boolean; text: string }> {
  const child = spawn(program!, args, { env, stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32", windowsHide: true });
  let text = "";
  child.stderr.on("data", (chunk) => (text += chunk));
  const closed = new Promise((resolve) => child.once("close", resolve));
  const code = await new Promise<number | null>((resolve, reject) => child.once("exit", resolve).once("error", reject));
  // Something that keeps the person's sign-in can live on, and hold the other end open.
  await Promise.race([closed, sleep(500)]);
  return { ok: code === 0, text: text.trim() };
}

/** Lets GitHub's own program sign Git in, for this one command. The login goes from one to the other, and not through here. */
function withGitHubSignIn([program, ...args]: string[]): string[] | undefined {
  try {
    const helper = commandFor("gh").map((word) => `'${word.replaceAll("\\", "/").replaceAll("'", "'\\''")}'`);
    return [program!, "-c", "credential.helper=", "-c", `credential.helper=!${helper.join(" ")} auth git-credential`, ...args];
  } catch {
    return undefined;
  }
}

/** Sends the person's branch out, as if they had typed "git push": with their own sign-in and their own hooks. */
export async function push(repo: string, target: Target): Promise<void> {
  const command = pushCommand(repo, target);
  const send = (command: string[]) => runApart(command, { ...process.env, GIT_TERMINAL_PROMPT: "0" });
  let { ok, text } = await send(command);
  // Git often has no login of its own where the person signed in to GitHub's program only.
  const other = /could not read (Username|Password)|Authentication failed/.test(text) && target.place && isGitHub(target.place) ? withGitHubSignIn(command) : undefined;
  if (!ok && other) ({ ok, text } = await send(other));
  if (ok) return;
  if (/could not read (Username|Password)|Authentication failed|Permission denied \(|Host key verification failed/.test(text)) {
    throw new PushProblem(`Git could not sign in to ${nameOf(target)} from here. Push once from a terminal, where it can ask you: git push`, true);
  }
  if (/\((fetch first|non-fast-forward)\)/.test(text)) {
    throw new PushProblem(`${nameOf(target)} has commits on ${target.name} that you don't have yet. Get them first, such as with git pull, and then try again.`);
  }
  throw new PushProblem(text || "Git did not say why it could not push.");
}
