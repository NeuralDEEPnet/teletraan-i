import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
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

/** Puts a stand-in for a provider's program in a folder. On Windows, npm puts a small file in front of it. */
function put(folder: string, name: string, script: string): void {
  if (process.platform === "win32") return putFiles(folder, { [`${name}.cmd`]: `"%dp0%\\${name}.js"   %*`, [`${name}.js`]: script });
  putFiles(folder, { [name]: script });
  chmodSync(join(folder, name), 0o755);
}

/** Lets only the programs in this folder be found. */
function usePath(t: TestContext, folder: string): void {
  const { PATH } = process.env;
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = [folder, dirname(process.execPath)].join(delimiter);
}

test("signing in stays between the person and the tool's own program", { timeout: 60_000 }, async (t) => {
  const { home } = setup(t);
  const folder = join(home, "bin");
  put(folder, "claude", program);
  usePath(t, folder);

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
  assert.deepEqual(claude(), { id: "claude", name: "Claude Code", helperOnly: undefined, state: "ready", detail: "test plan", signingIn: false });
  assert.ok(changes > before);
});

test("the page to sign in on is found, whatever the program is called and says first", { timeout: 60_000 }, async (t) => {
  const { home } = setup(t);
  const folder = join(home, "bin");
  put(folder, "agy", `#!/usr/bin/env node
if (process.argv[2] !== "login") process.exit(1);
console.log("Our terms: https://example.com/terms");
console.log("Sign in on https://example.com/sign-in?code=2");
setInterval(() => {}, 1000);
`);
  usePath(t, folder);
  const toolbox = openToolbox(() => {});
  t.after(() => toolbox.close());
  toolbox.calls.signIn("gemini");
  await until(() => toolbox.signInPage("gemini") === "https://example.com/sign-in?code=2", "the link");
});
