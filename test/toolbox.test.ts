import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { openToolbox } from "../src/app/toolbox.ts";
import { providers } from "../src/room.ts";
import { forgetNewerPowerShell, installWith } from "../src/which.ts";
import { FakeGitHub } from "./fake-github.ts";
import { installProgram, putFiles, setup, until } from "./setup.ts";

const { PATH } = process.env;
const newerPowerShell = "C:\\Program Files\\PowerShell\\7\\Modules";

/** Stands in for Claude Code: it waits until the person signed in on the website, which here means that a file appears. */
const program = `#!${process.execPath}
const { existsSync } = require("node:fs");
const isSignedIn = () => existsSync(__dirname + "/signed-in");
if (process.argv[3] === "status") {
  console.log(JSON.stringify({ loggedIn: isSignedIn(), subscriptionType: "test" }));
} else {
  console.log("Opening your browser. If it stays closed, visit https://example.com/sign-in?code=1");
  setInterval(() => isSignedIn() && process.exit(), 20);
}
`;

test("a tool that is missing can be installed and signed in to, with its makers' own programs", { timeout: 90_000 }, async (t) => {
  const { home } = setup(t);
  const [folder, script] = [join(home, "bin"), join(home, "install.js")];
  // Not the folder that Node is in, because the real Claude Code can be there too.
  const system = process.platform === "win32" ? ["", "/WindowsPowerShell/v1.0"].map((name) => `${process.env.SystemRoot}/System32${name}`) : ["/usr/bin", "/bin"];
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = [folder, ...system].join(delimiter);
  // On Windows, npm puts a small file like this in front of a program.
  const files = process.platform === "win32" ? { "claude.cmd": '"%dp0%\\claude.js"   %*', "claude.js": program } : { claude: program };
  putFiles(home, { "install.js": `const fs = require("node:fs"); fs.mkdirSync(${JSON.stringify(folder)}); for (const [name, text] of Object.entries(${JSON.stringify(files)})) fs.writeFileSync(${JSON.stringify(folder)} + "/" + name, text, { mode: 0o755 }); console.log("Done");` });

  let changes = 0;
  const toolbox = openToolbox(() => changes++);
  t.after(() => toolbox.close());
  const claude = () => toolbox.view().tools.find(({ id }) => id === "claude")!;
  assert.equal(claude().state, "looking");

  // The app runs only the line that belongs to the plug-in, so this puts another one there.
  const plugin = providers.find(({ id }) => id === "claude")!;
  assert.match(plugin.installer!.posix + plugin.installer!.windows, /^curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash.*https:\/\/claude\.ai\/install\.ps1/);
  const useInstaller = (line: string) => (plugin.installer = { posix: line, windows: line });
  useInstaller("echo 'No network'");
  await toolbox.look();
  assert.equal(claude().state, "not installed");
  assert.equal(claude().installLine, "echo 'No network'");
  toolbox.calls.install("claude");
  assert.ok(claude().installing);
  await until(() => !claude().installing, "the end of the installer");
  assert.equal(claude().detail, "That did not work: No network");

  useInstaller(`${process.platform === "win32" ? "& " : ""}"${process.execPath}" "${script}"`);
  toolbox.calls.install("claude");
  await until(() => !claude().installing, "the end of the installer");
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
  assert.equal(claude().detail, "test plan");
  assert.ok(changes > before);
});

test("an installer also works in a terminal with a newer PowerShell", { skip: !existsSync(newerPowerShell) && "It needs Windows with PowerShell 7", timeout: 60_000 }, (t) => {
  const { PSModulePath } = process.env;
  t.after(() => (PSModulePath === undefined ? forgetNewerPowerShell() : (process.env.PSModulePath = PSModulePath)));
  const install = () => {
    const [program, ...args] = installWith({ posix: "", windows: "Get-Acl . | Out-Null; 'Done'" }).command;
    const { status, stdout, stderr } = spawnSync(program, args, { encoding: "utf8", windowsHide: true });
    return { status, said: stdout.trim(), stderr };
  };
  process.env.PSModulePath = `${newerPowerShell};${PSModulePath}`;
  const { status, said, stderr } = install();
  assert.match(said, /^The 'Get-Acl' command .*$/);
  assert.deepEqual([status, stderr], [1, ""]);
  forgetNewerPowerShell();
  assert.deepEqual(install(), { status: 0, said: "Done", stderr: "" });
});

test("the page to sign in on is found, whatever the program is called and says first", { timeout: 60_000 }, async (t) => {
  const { home } = setup(t);
  process.env.PATH = installProgram(home, "agy", `
if (process.argv[2] !== "login") process.exit(1);
console.log("Our terms: https://example.com/terms");
console.log("Sign in on https://example.com/sign-in?code=2");
setInterval(() => {}, 1000);`);
  const toolbox = openToolbox(() => {});
  t.after(() => toolbox.close());
  toolbox.calls.signIn("gemini");
  await until(() => toolbox.signInPage("gemini") === "https://example.com/sign-in?code=2", "the link");
});

test("GitHub's own program gives a code for its page, and waits there", { timeout: 60_000 }, async (t) => {
  process.env.PATH = PATH;
  const { home } = setup(t);
  const github = new FakeGitHub(home, { isSignedIn: false });
  process.env.PATH = [github.folder, PATH].join(delimiter);
  const toolbox = openToolbox(() => {});
  t.after(() => toolbox.close());
  assert.equal(toolbox.view().gitHubSignIn, undefined);
  toolbox.calls.signIn("github");
  await until(() => toolbox.view().gitHubSignIn?.code === "ABCD-1234", "the code");
  assert.equal(toolbox.signInPage("github"), "https://github.com/login/device");
  github.signIn();
  await until(() => !toolbox.view().gitHubSignIn, "the end of the program");
});
