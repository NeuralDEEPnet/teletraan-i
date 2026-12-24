import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { text } from "node:stream/consumers";
import { describe, test, type TestContext } from "node:test";
import { hasCamera } from "../src/app/camera.ts";
import { newParts, newSince } from "../src/whats-new.ts";
import { fakeAnthropic } from "./fake-models.ts";
import { cleanEnv, putFiles, setup } from "./setup.ts";

describe("command line, without a terminal", { concurrency: 4, timeout: 60_000 }, () => {
  const run = async (t: TestContext, args: string[], extra: NodeJS.ProcessEnv = {}) => {
    const { repo, home } = setup(t, { "page.txt": "old\n" });
    const child = spawn(process.execPath, [resolve("src/cli.ts"), "--repo", repo, ...args], { env: { ...cleanEnv(home), ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    const [out, err, code] = await Promise.all([text(child.stdout), text(child.stderr), new Promise((done) => child.on("close", done))]);
    return { out, err, code, home };
  };

  const useModel = (url: string) => ({ ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });

  test("help explains every command", async (t) => {
    for (const args of [["help"], ["--help"]]) {
      const { out, code } = await run(t, args);
      assert.match(out, /^Usage: teletraan[^]*\/approve <number>[^]*\/launch <task>/);
      assert.equal(code, 0);
    }
  });

  test("after an update, it says what is new, and how to use that", () => {
    const [talk, ...later] = newParts;
    assert.equal(newSince(newParts, newParts), "");
    const news = newSince([talk!], newParts);
    assert.ok(!news.includes(talk!.title));
    for (const { title, command } of later) assert.match(news, new RegExp(`  ${title}\\. .*\\n    ${command}`));
  });

  test("a wrong option or no command does nothing and explains", async (t) => {
    for (const args of [["--wrong", "status"], ["--agents", "none", "status"], []]) {
      const { err, code, home } = await run(t, args);
      assert.match(err, /Usage: teletraan/);
      assert.equal(code, 2);
      assert.ok(!existsSync(join(home, ".teletraan")));
    }
  });

  test("an agent works to the end, but nobody can approve anything", async (t) => {
    const model = await fakeAnthropic({ run: "npm publish", leave: "The release needs it" });
    t.after(() => model.close());
    const { out, err, code } = await run(t, ["launch", "Publish it"], useModel(model.url));
    assert.equal(code, 0, out + err);
    assert.match(out, /Heron's request was refused: npm publish/);
    assert.match(out, /Heron \| All done\.\nHeron is finished\./);
    assert.ok(model.requests.at(-1)!.includes("Nobody is here to approve this."));
  });

  test("a goal in plain words goes to the coordinator, which works on until its agents are finished", async (t) => {
    const model = await fakeAnthropic((prompt) => {
      if (prompt.includes("Say hello")) return { use: "start_agent", with: { task: "Write the file" } };
      return prompt.includes("Write the file") ? { run: "echo hello > hello.txt" } : { run: prompt.match(/git diff --binary .*/)![0] };
    });
    t.after(() => model.close());
    const { out, err, code } = await run(t, ["Say hello"], useModel(model.url));
    assert.equal(code, 0, out + err);
    assert.match(out, /Teletraan starts Heron \(claude\): Write the file/);
    if (process.platform !== "win32") assert.match(out, /Teletraan is finished\. It changed 1 file\./);
  });

  test("agents see what they built, and the person gets the picture as a file", { skip: !hasCamera() && "The camera is not here, or it would run as root" }, async (t) => {
    const model = await fakeAnthropic({ use: "take_picture", with: { page: "/page.txt", for_person: "The page" } });
    t.after(() => model.close());
    const { out, err, code } = await run(t, ["launch", "Show me the page"], useModel(model.url));
    assert.equal(code, 0, out + err);
    const [, file] = out.match(/Heron took a picture for you: The page\n {2}(\S+\.webp)/) ?? [];
    assert.equal(readFileSync(file!).subarray(8, 12).toString(), "WEBP", out);
  });

  test("it works in any folder, but not in one that is not there", async (t) => {
    const model = await fakeAnthropic({ write: "", content: "" });
    t.after(() => model.close());
    const { home } = setup(t);
    putFiles(home, { "things/a.txt": "a\n" });
    const { out, code } = await run(t, ["--folder", join(home, "things"), "launch", "Look at it"], useModel(model.url));
    assert.match(out, /Heron is finished\./);
    assert.equal(code, 0, out);
    const { err, code: lost } = await run(t, ["--folder", join(home, "nothing"), "launch", "Look at it"]);
    assert.match(err, /^There is no folder called/);
    assert.equal(lost, 1);
  });

  test("a launch that can't work ends with a failure", async (t) => {
    const { out, code } = await run(t, ["launch", "--tool", "nothing", "Fix it"]);
    assert.match(out, /There is no tool called nothing/);
    assert.equal(code, 1);
  });
});

/** Opens a program in a terminal's window, closes that window once the program greets, and tells how the program ended. */
const inWindow = `
import os, pty, signal, sys
pid, window = pty.fork()
if pid == 0: os.execv(sys.argv[1], sys.argv[1:])
said, waitsFor = b"", "its greeting"
def late(*_):
    os.kill(pid, signal.SIGKILL)
    print("still waited for", waitsFor, said)
    sys.stdout.flush()
    os._exit(1)
signal.signal(signal.SIGALRM, late)
signal.alarm(45)
while b"/help" not in said:
    more = os.read(window, 65536)
    if not more: sys.exit("it ended early: " + repr(said))
    said += more
waitsFor = "its window to close"
os.close(window)
waitsFor = "its end"
print(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))`;
const hasWindows = process.platform !== "win32" && spawnSync("python3", ["-c", "import os; os.waitstatus_to_exitcode"]).status === 0;

test("when its window is closed, it still ends what it writes", { skip: !hasWindows, timeout: 60_000 }, async (t) => {
  const { repo, home } = setup(t, { "page.txt": "old\n" });
  const file = join(home, "written.txt");
  const slow = join(home, "slow.mjs");
  writeFileSync(slow, `
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { inTurn } from ${JSON.stringify(pathToFileURL(resolve("src/store.ts")).href)};
void inTurn("here", async () => {
  await once(process, "SIGHUP");
  await sleep(2000);
  await writeFile(${JSON.stringify(file)}, "all of it");
});`);
  const child = spawn("python3", ["-c", inWindow, process.execPath, "--no-warnings", "--import", pathToFileURL(slow).href, resolve("src/cli.ts"), "--repo", repo], { env: { ...cleanEnv(home), TERM: "xterm" }, stdio: ["ignore", "pipe", "pipe"] });
  const [out, err] = await Promise.all([text(child.stdout), text(child.stderr)]);
  assert.equal(out.trim(), "0", err);
  assert.equal(readFileSync(file, "utf8"), "all of it");
});
