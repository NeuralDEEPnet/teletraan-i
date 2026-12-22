// Several agents of one repo start at the same moment, again and again.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspace } from "../src/workspace.ts";

const end = Date.now() + Number(process.argv[2] ?? 150) * 1000;
const setting = process.argv[3];
let rounds = 0;
let failed = 0;
while (Date.now() < end) {
  rounds++;
  const root = mkdtempSync(join(tmpdir(), "race-"));
  const repo = join(root, "repo");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@e.com", ...args]);
  execFileSync("git", ["init", "-q", repo]);
  if (setting) git("config", ...setting.split("="));
  writeFileSync(join(repo, "a"), "a\n");
  git("add", "-A");
  git("commit", "-qm", "start");
  const results = await Promise.allSettled([1, 2, 3].map((n) => createWorkspace(repo, `heron-${n}`, join(root, "copies"))));
  for (const result of results) if (result.status === "rejected") failed++ < 5 && console.log(`FAILED in round ${rounds}: ${result.reason.message}`);
  rmSync(root, { recursive: true, force: true });
}
console.log(`rounds: ${rounds}, failed: ${failed}`);
