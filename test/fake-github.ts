import { chmodSync } from "node:fs";
import { join } from "node:path";
import { git, putFiles } from "./setup.ts";

/** Stands in for GitHub's own program. What it says is in a file next to it, so a test can change that at any time. */
const program = `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const words = process.argv.slice(2);
const isSignedIn = () => existsSync(__dirname + "/signed-in");
const end = (text, code) => (process.stderr.write(text + "\\n"), process.exit(code));
appendFileSync(__dirname + "/asked.txt", words.join(" ") + "\\n");
if (words[1] === "login") {
  console.error("\\n! First copy your one-time code: ABCD-1234\\nOpen this URL to continue in your web browser: https://github.com/login/device");
  setInterval(() => isSignedIn() && process.exit(), 20);
} else if (!isSignedIn()) {
  end("To get started with GitHub CLI, please run:  gh auth login", 4);
} else if (words[1] === "git-credential") {
  if (words[2] === "get") console.log("username=someone\\npassword=from-gh");
} else {
  const answer = JSON.parse(readFileSync(__dirname + "/answers.json", "utf8"))[words.at(-1).split("?")[0]];
  if (answer === undefined) end("gh: Not Found (HTTP 404)", 1);
  process.stdout.write(typeof answer === "string" ? answer : JSON.stringify(answer));
}
`;

/** One job of a workflow. */
export interface FakeJob {
  name: string;
  /** Without one, it still runs. */
  ends?: "success" | "failure" | "cancelled" | "skipped";
  /** What it runs on. */
  on?: string;
  /** The step that it is at, or that failed. */
  step?: string;
  log?: string;
  /** How long ago it began, and how long it took, in seconds. */
  ago?: number;
  took?: number;
}

export interface FakeRun {
  name?: string;
  jobs: FakeJob[];
  /** Such as "push", or "schedule" for something that runs each night. */
  event?: string;
  /** What GitHub says when it could not even start it. */
  problem?: "startup_failure";
}

/** What GitHub says about one project. */
export class FakeGitHub {
  /** Has to come first on PATH. */
  readonly folder: string;
  readonly #project: string;
  readonly #answers: Record<string, unknown> = {};
  #lastId = 0;

  constructor(home: string, { project = "someone/lantern", isSignedIn = true } = {}) {
    this.folder = join(home, "github");
    this.#project = project;
    // On Windows, npm puts a small file like this in front of a program.
    const files: Record<string, string> = process.platform === "win32" ? { "gh.cmd": '"%dp0%\\gh.js"   %*', "gh.js": program } : { gh: program };
    putFiles(this.folder, files);
    Object.keys(files).forEach((file) => chmodSync(join(this.folder, file), 0o755));
    putFiles(this.folder, { "answers.json": "{}", "asked.txt": "", ...(isSignedIn ? { "signed-in": "" } : {}) });
  }

  #say(path: string, answer: unknown): void {
    this.#answers[`repos/${this.#project}/${path}`] = answer;
  }

  /** Says what runs for the newest commit of a branch, newest first. */
  show(branch: string, commit: string, runs: FakeRun[], { checks = [], statuses = [] }: { checks?: object[]; statuses?: object[] } = {}): void {
    const now = Date.now();
    const at = (time: number) => `${new Date(time).toISOString().slice(0, 19)}Z`;
    const shown = runs.map(({ name = "Tests", jobs, event = "push", problem }) => {
      const id = 1000 - ++this.#lastId;
      const isOver = Boolean(problem) || jobs.every(({ ends }) => ends);
      const conclusion = problem ?? (!isOver ? null : jobs.some(({ ends }) => ends === "failure") ? "failure" : "success");
      this.#say(`actions/runs/${id}/jobs`, {
        jobs: jobs.map(({ name, ends = null, on = "ubuntu-latest", step = "Run npm test", log = "", ago = 60, took = 40 }, index) => {
          const [began, ended] = [now - ago * 1000, now - ago * 1000 + took * 1000];
          const job = id * 100 + index;
          if (ends) this.#say(`actions/jobs/${job}/logs`, log.split("\n").map((line) => `${at(ended - 1000).slice(0, 19)}.1234567Z ${line}`).join("\n"));
          const status = ends ? "completed" : "in_progress";
          return {
            id: job, name, status, conclusion: ends, labels: [on], started_at: at(began), completed_at: ends ? at(ended) : null,
            steps: [
              { name: "Set up job", status: "completed", conclusion: "success", started_at: at(began), completed_at: at(began) },
              { name: step, status, conclusion: ends, started_at: at(began), completed_at: ends ? at(ended) : null },
            ],
          };
        }),
      });
      const workflow = [...name].reduce((sum, letter) => sum * 31 + letter.charCodeAt(0), 7) % 100_000;
      return { id, name, event, workflow_id: workflow, head_branch: branch, status: isOver ? "completed" : "in_progress", conclusion, run_attempt: 1, updated_at: at(now + this.#lastId), head_commit: { message: "Change the lantern\n\nWith more about it" } };
    });
    // The last one that passed tells how long it usually takes.
    for (const run of shown) if (run.conclusion === "success") this.#say(`actions/workflows/${run.workflow_id}/runs`, { workflow_runs: [run] });
    this.#say(`git/ref/heads/${branch}`, { object: { sha: commit } });
    this.#say("actions/runs", { workflow_runs: shown });
    this.#say(`commits/${commit}/check-runs`, { check_runs: [...shown.map(({ name, status, conclusion }) => ({ name, status, conclusion, app: { slug: "github-actions" } })), ...checks] });
    this.#say(`commits/${commit}/status`, { statuses });
    putFiles(this.folder, { "answers.json": JSON.stringify(this.#answers) });
  }

  signIn(): void {
    putFiles(this.folder, { "signed-in": "" });
  }
}

/** Pushes a repo to a place that looks like GitHub. Git goes there over SSH, and a stand-in for that ends up in a bare repo next to it. */
export function putOnGitHub(home: string, repo: string, project = "someone/lantern"): string {
  // Settings from outside can send Git to another address.
  delete process.env.GIT_CONFIG_COUNT;
  const bare = join(home, "remote.git");
  git(repo, "init", "-q", "--bare", "-b", "main", bare);
  const ssh = `const { spawnSync } = require("node:child_process");
const [command] = process.argv.at(-1).split(" ");
process.exit(spawnSync("git", [command.slice("git-".length), ${JSON.stringify(bare)}], { stdio: "inherit" }).status);
`;
  putFiles(home, { "ssh.js": ssh });
  git(repo, "config", "core.sshCommand", [process.execPath, join(home, "ssh.js")].map((word) => `"${word.replaceAll("\\", "/")}"`).join(" "));
  git(repo, "config", "ssh.variant", "simple");
  git(repo, "remote", "add", "origin", `git@github.com:${project}.git`);
  git(repo, "push", "-q", "-u", "origin", "main");
  return bare;
}
