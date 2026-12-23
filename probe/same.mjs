// Is what the live line installed the same as main?
import { execFileSync } from "node:child_process"; import { existsSync, readFileSync } from "node:fs"; import { homedir } from "node:os"; import { join } from "node:path";
const git = (...a) => execFileSync("git", ["-c", "safe.directory=*", "-C", process.argv[2], ...a], { maxBuffer: 1e8 }).toString();
const program = join(homedir(), ".teletraan", "program"), main = "04a201cab0358bb1b022b9547725a1033b831702"; const files = git("ls-tree", "-r", "--name-only", "-z", main).split("\0").filter(Boolean);
const other = files.filter((f) => !existsSync(join(program, f)) || readFileSync(join(program, f), "latin1") !== Buffer.from(execFileSync("git", ["-c", "safe.directory=*", "-C", process.argv[2], "show", main + ":" + f], { maxBuffer: 1e8 })).toString("latin1"));
console.log(files.length + " files on main, different or missing in what is installed: " + (other.join(", ") || "none")); if (other.length) process.exitCode = 1;
