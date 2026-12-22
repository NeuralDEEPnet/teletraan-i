import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface Workspace {
  path: string;
  branch: string;
}

/** Gives an agent its own git worktree and branch, outside the user's checkout. */
export async function createWorkspace(
  repo: string,
  agent: string,
  root = join(homedir(), ".teletraan", "worktrees"),
): Promise<Workspace> {
  const top = (await run("git", ["-C", repo, "rev-parse", "--show-toplevel"])).stdout.trim();
  const id = `${agent}-${randomBytes(4).toString("hex")}`;
  const branch = `teletraan/${id}`;
  const path = join(root, basename(top), id);
  await mkdir(join(root, basename(top)), { recursive: true });
  await run("git", ["-C", top, "worktree", "add", "-b", branch, path]);
  return { path, branch };
}
