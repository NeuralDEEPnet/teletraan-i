import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { openToolbox } from "../src/app/toolbox.ts";
import { putFiles, setup, until } from "./setup.ts";

/** Stands in for Claude Code: it waits until the person signed in on the website, which here means that a file appears. */
const program = `#!/usr/bin/env node
const { existsSync } = require("node:fs");
const isSignedIn = () => existsSync(__dirname + "/signed-in");
if (process.argv[3] === "status") {
  console.log(JSON.stringify({ loggedIn: isSignedIn(), subscriptionType: "test" }));
} else {
  console.log("Opening your browser. If it stays closed, visit https://example.com/sign-in?code=1");
  setInterval(() => isSignedIn() && process.exit(), 20);
}
`;

test("signing in stays between the person and the tool's own program", { timeout: 60_000 }, async (t) => {
  const { home } = setup(t);
  const folder = join(home, "bin");
  // On Windows, npm puts a small file like this in front of a program.
  if (process.platform === "win32") putFiles(folder, { "claude.cmd": '"%dp0%\\claude.js"   %*', "claude.js": program });
  else putFiles(folder, { claude: program });
  if (process.platform !== "win32") chmodSync(join(folder, "claude"), 0o755);
  process.env.PATH = [folder, dirname(process.execPath)].join(delimiter);

  let changes = 0;
  const toolbox = openToolbox(() => changes++);
  t.after(() => toolbox.close());
  const claude = () => toolbox.view().tools.find(({ id }) => id === "claude")!;
  assert.equal(claude().state, "looking");
  await toolbox.look();
  assert.equal(claude().state, "signed out");

  toolbox.calls.signIn("claude");
  await until(() => toolbox.signInPage("claude") === "https://example.com/sign-in?code=1", "the link");
  assert.equal(claude().signingIn, true);
  toolbox.calls.cancelSignIn("claude");
  await until(() => !claude().signingIn, "the end of the program");
  assert.equal(toolbox.signInPage("claude"), undefined);

  toolbox.calls.signIn("claude");
  await until(() => toolbox.signInPage("claude"), "the link");
  const before = changes;
  putFiles(folder, { "signed-in": "" });
  await until(() => claude().state === "ready" && !claude().signingIn, "it to look again");
  assert.deepEqual(claude(), { id: "claude", name: "Claude Code", state: "ready", detail: "test plan", signingIn: false });
  assert.ok(changes > before);
});
