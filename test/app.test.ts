import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { describe, test, type TestContext } from "node:test";
import type { BrowserWindow } from "electron";
import { _electron, type ElectronApplication, type Locator, type Page } from "playwright-core";
import { terminalMark } from "../src/app/terminal.ts";
import { newParts } from "../src/whats-new.ts";
import { FakeGitHub, putOnGitHub } from "./fake-github.ts";
import { fakeAnthropic, fakeChat, fakeOpenAI, type Script } from "./fake-models.ts";
import { putSpeech } from "./fake-speech.ts";
import { cleanEnv, emptyPool, git, putFiles, setup, until } from "./setup.ts";

const isLinux = process.platform === "linux";
const skip = isLinux && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && "It needs a screen. Without one, run: xvfb-run npm test";

/** Drives the real app, with the real Claude Code and Codex behind it. */
describe("app", { concurrency: 2, timeout: 300_000, skip }, () => {
  const open = async (t: TestContext, script: Script) => {
    const apps: ElectronApplication[] = [];
    t.after(() => Promise.all(apps.map((app) => app.close())));
    const { home, repo } = setup(t, { "page.txt": "old\n" });
    const [anthropic, openai] = [await fakeAnthropic(script), await fakeOpenAI(script)];
    t.after(() => [anthropic, openai].forEach((model) => model.close()));
    putFiles(home, {
      ".codex/config.toml": `model = "gpt-6.1-sol"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${openai.url}/v1"\nwire_api = "responses"\n`,
      ".codex/auth.json": JSON.stringify({ OPENAI_API_KEY: "test-only" }),
      ".gitconfig": "[user]\nname = Test\nemail = test@example.com\n",
    });
    const screen = Object.fromEntries(["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"].map((name) => [name, process.env[name]]));
    const env = {
      ...cleanEnv(home), ...(isLinux ? screen : {}), PATH: [join(home, "github"), resolve("node_modules/.bin"), process.env.PATH].join(delimiter), CODEX_HOME: join(home, ".codex"),
      ANTHROPIC_BASE_URL: anthropic.url, ANTHROPIC_API_KEY: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    const start = (...args: string[]) => startWith({ ...env, [terminalMark]: "1" }, ...args);
    const startWith = async (env: NodeJS.ProcessEnv, ...args: string[]) => {
      // Chromium has no sandbox for root.
      const asRoot = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
      const app = await _electron.launch({ args: [...asRoot, `--user-data-dir=${join(home, "app")}`, ".", ...args], env: JSON.parse(JSON.stringify(env)) });
      apps.push(app);
      await answer(app, 0);
      const page = await app.firstWindow();
      // Windows takes long to start a program, and a race starts many.
      if (process.platform === "win32") page.setDefaultTimeout(90_000);
      return { app, page };
    };
    return { start, startWith, env, home, repo, anthropic, openai };
  };
  /** Presses this button when the app asks something in a window of the system, which a test can't reach. */
  const answer = (app: ElectronApplication, button: number) =>
    app.evaluate(({ dialog }, response) => void (dialog.showMessageBox = async () => ({ response, checkboxChecked: false })), button);
  /** What the app kept for somebody who knows all of it. */
  const settings = (own: object) => ({ "app/settings.json": JSON.stringify({ recent: [], seen: newParts.map(({ id }) => id), ...own }) });
  const say = async (page: Page, text: string) => {
    await page.locator("#message").fill(text);
    await page.locator("#message").press("Enter");
  };

  /** Presses a key again and again, for 400 ms from the moment that something appears. As if the person was pressing it already. */
  const pressTooEarly = (page: Page, key: string, selector: string, words: string) =>
    page.evaluate(([key, selector, words]) => {
      const watcher = new MutationObserver(() => {
        if (![...document.querySelectorAll(selector!)].some(({ textContent }) => textContent!.includes(words!))) return;
        watcher.disconnect();
        const end = performance.now() + 400;
        const press = () => {
          if (performance.now() > end) return;
          document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
          requestAnimationFrame(press);
        };
        press();
      });
      watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
    }, [key, selector, words]);

  /** Has the page show each change only after this time, as on a computer that has too much to do. */
  const drawLate = (page: Page, wait: number) =>
    page.evaluate((wait) => {
      const own = window as Window & { inTime?: typeof requestAnimationFrame };
      const inTime = (own.inTime ??= window.requestAnimationFrame.bind(window));
      window.requestAnimationFrame = wait > 0 ? (act) => window.setTimeout(() => inTime(act), wait) : inTime;
    }, wait);

  test("a job from the goal to the merge", async (t) => {
    const { start, repo } = await open(t, { run: "echo new> page.txt; echo {}> package.json", leave: "I <b>need</b> this" });
    const { app, page } = await start(repo);
    await page.getByRole("heading", { name: "What do you want done?" }).waitFor();
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle()), "repo - Teletraan I");
    await say(page, "Renew the <i>page</i>");
    await page.getByText("I <b>need</b> this").waitFor();
    assert.equal(await page.locator("aside i").getByText("page").count(), 0, "a text stays a text");
    await page.getByRole("button", { name: "Approve once" }).click();

    await page.locator(".lead", { hasText: "Teletraan is finished" }).waitFor();
    await page.getByRole("tab", { name: "Changes" }).click();
    await page.getByText("Only in its own copy so far.").waitFor();
    await page.getByText("Look at package.json before you merge.").waitFor();
    await page.locator("summary", { hasText: "page.txt" }).click();
    await page.locator(".diff .added", { hasText: "new" }).waitFor();
    assert.equal(readFileSync(join(repo, "page.txt"), "utf8"), "old\n");
    await page.getByRole("button", { name: "Merge into my branch" }).click();
    await page.getByText("Merged into your branch.").waitFor();
    assert.match(readFileSync(join(repo, "page.txt"), "utf8"), /new/);
    assert.equal(git(repo, "status", "--porcelain"), "");

    await page.keyboard.press("g");
    await page.locator("#search").fill("approved echo");
    await page.locator(".drawer p", { hasText: "Teletraan's request was approved: echo new> page.txt" }).waitFor();
  });

  test("the first start leads through the sign-in to a folder, which can be a plain one", async (t) => {
    const { startWith, env, home } = await open(t, { run: "echo new> page.txt" });
    const folder = join(home, "my things");
    putFiles(folder, { "page.txt": "old\n", ".env": "KEY=1\n" });
    // A computer with Git, and without any of the tools.
    const [git = ""] = execFileSync(process.platform === "win32" ? "where" : "which", ["git"]).toString().split(/\r?\n/);
    const { app, page } = await startWith({ ...env, [terminalMark]: "1", PATH: dirname(git) });
    await page.getByRole("heading", { name: "First, get a tool" }).waitFor();
    await page.getByText("Teletraan I has no account of its own. It runs on Claude Code or Codex, with your own subscription, and one is enough. Gemini and Perplexity can help it then.").waitFor();
    await page.getByRole("heading", { name: "Then, choose a folder" }).waitFor();
    // All of it can be reached in a small window: the title is not above the top, and the last button is not below the end.
    const reach = await page.locator(".start").evaluate((start) => {
      Object.assign((start as HTMLElement).style, { height: "400px", minHeight: "0", alignSelf: "start" });
      const { top, bottom } = start.getBoundingClientRect();
      const first = start.querySelector("h2")!.getBoundingClientRect().top - top;
      start.scrollTop = start.scrollHeight;
      return { first, last: bottom - [...start.querySelectorAll("section:first-child button")].at(-1)!.getBoundingClientRect().bottom };
    });
    assert.ok(reach.first > 0 && reach.last > 0, JSON.stringify(reach));
    await app.close();

    const next = await startWith({ ...env, [terminalMark]: "1" });
    await next.page.getByRole("heading", { name: "Which folder shall we work on?" }).waitFor();
    await next.app.evaluate(({ dialog }, folder) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })), folder);
    await next.page.getByRole("button", { name: "Choose a folder" }).click();
    await say(next.page, "Renew the page");
    await next.page.getByText("No agent gets these files, because they can hold a key or are very big: .env").waitFor();
    const { page: again } = next;
    const isOver = again.locator(".lead", { hasText: "Teletraan is finished" });
    // On an older Windows, every command asks.
    await isOver.or(again.getByRole("button", { name: "Approve once" })).waitFor();
    if (!(await isOver.isVisible())) await again.getByRole("button", { name: "Approve once" }).click();
    await isOver.waitFor();
    await again.getByRole("tab", { name: "Changes" }).click();
    assert.equal(await again.getByRole("button", { name: "Keep on a branch" }).count(), 0);
    await again.getByRole("button", { name: "Put into my folder" }).click();
    await again.getByRole("button", { name: "Take it back" }).waitFor();
    assert.match(readFileSync(join(folder, "page.txt"), "utf8"), /n.?e.?w/);
    await again.getByRole("button", { name: "Take it back" }).click();
    await again.getByRole("button", { name: "Put it back in" }).waitFor();
    assert.equal(readFileSync(join(folder, "page.txt"), "utf8"), "old\n");
  });

  test("what comes next is one key away, and autopilot shows what it is about to do", async (t) => {
    const script: Script = (prompt) => (prompt.startsWith("Renew the page") ? { run: "echo new> page.txt", leave: "To renew it" } : { use: "suggest_next", with: { ideas: ["Renew the page", "Add a title"] } });
    const { start, repo } = await open(t, script);
    const { page } = await start(repo);
    const [steps, lead, text] = [page.locator(".next button"), page.locator(".lead"), () => readFileSync(join(repo, "page.txt"), "utf8")];
    await lead.getByRole("button", { name: "Look around, and suggest what to do" }).waitFor();
    /** Presses the first step's key, once the step has been there for a moment. */
    const pressFirst = async () => (await page.locator(".lead .go:enabled").waitFor(), await page.keyboard.press("1"));
    await pressFirst();
    await steps.getByText("Add a title").waitFor();
    assert.deepEqual(await steps.allInnerTexts(), ["1\nRenew the page", "2\nAdd a title"]);

    await page.keyboard.press("p");
    await lead.getByText(/^Autopilot goes on in \d+ s$/).waitFor();
    assert.match(await lead.innerText(), /Renew the page/);
    await page.keyboard.press("p");
    await lead.getByRole("button", { name: "Renew the page" }).waitFor();

    await pressFirst();
    await page.getByRole("button", { name: "Approve once" }).click();
    await lead.getByRole("button", { name: "See what changed" }).waitFor();
    // Then the same key means something else at once. A second press that comes too fast must not merge.
    await pressTooEarly(page, "1", ".lead .go", "Merge it into");
    await pressFirst();
    await lead.getByRole("button", { name: /^Merge it into/ }).waitFor();
    await page.waitForTimeout(1200);
    assert.equal(text(), "old\n");
    await pressFirst();
    await page.getByText("Merged into your branch.").waitFor();
    assert.match(text(), /new/);
  });

  test("a failed build shows why, and its repair can be pushed after a look at what goes out", async (t) => {
    const { start, home, repo } = await open(t, { run: "echo new> page.txt", leave: "To mend it" });
    putFiles(repo, { ".github/workflows/ci.yml": "on: push\n" });
    const github = new FakeGitHub(home, { isSignedIn: false });
    const bare = putOnGitHub(home, repo);
    const [windows, linux] = [{ name: "test (windows-latest)", on: "windows-latest" }, { name: "test (ubuntu-latest)" }];
    github.show("main", git(repo, "rev-parse", "HEAD"), [{ jobs: [{ ...windows, ends: "failure", log: "fine\nnot ok 1 - <b>it</b> adds" }, { ...linux, ends: "success" }] }]);
    const { app, page } = await start(repo);
    const [lead, board] = [page.locator(".lead"), page.locator(".board")];

    // The person signs in on GitHub's own page.
    await app.evaluate(({ shell }) => void (shell.openExternal = async (page) => void Object.assign(globalThis, { page })));
    await board.getByRole("button", { name: "Sign in to GitHub" }).click();
    await board.getByText("ABCD-1234").waitFor();
    await board.getByRole("button", { name: "Copy it, and open GitHub" }).click();
    await until(async () => (await app.evaluate(() => (globalThis as { page?: string }).page)) === "https://github.com/login/device", "GitHub's page");
    github.signIn();

    await page.locator(".board.failed").waitFor();
    assert.deepEqual(await page.locator(".lamps small").allInnerTexts(), ["", "Windows", "Linux"]);
    assert.deepEqual(await page.locator(".lamps .lamp").evaluateAll((lamps) => lamps.map(({ className }) => className)), ["lamp failed", "lamp passed"]);
    await page.keyboard.press("b");
    await page.locator(".build-list pre", { hasText: "not ok 1 - <b>it</b> adds" }).waitFor();
    await page.getByRole("button", { name: "Fix it" }).click();
    await page.getByRole("button", { name: "Approve once" }).click();
    await lead.getByRole("button", { name: "See what changed" }).waitFor();
    await page.getByRole("tab", { name: "Changes" }).click();
    await page.getByRole("button", { name: "Merge into my branch" }).click();

    // A second press that comes too fast must not push, also if it took a while until there was something to read.
    await drawLate(page, 1000);
    await page.evaluate(() => {
      const watcher = new MutationObserver(() => {
        const button = document.querySelector<HTMLElement>("dialog .go");
        if (button) (watcher.disconnect(), button.click());
      });
      watcher.observe(document.body, { childList: true, subtree: true });
    });
    const there = () => git(repo, "--git-dir", bare, "rev-parse", "main");
    const before = there();
    await lead.getByRole("button", { name: "Push main to GitHub" }).click();
    await page.locator("dialog li", { hasText: "Fix what failed on GitHub: test (windows-latest)" }).waitFor();
    await page.waitForTimeout(1000);
    assert.equal(there(), before);
    // Closed, and asked again before the page has drawn that. The browser says a moment later that it is closed.
    await page.locator("dialog").evaluate((dialog: HTMLDialogElement) => new Promise((resolve) => {
      dialog.addEventListener("close", resolve, { once: true });
      dialog.close();
    }));
    await page.keyboard.press("1");
    await page.waitForTimeout(1500);
    await page.locator("dialog li").waitFor();
    await drawLate(page, 0);
    // Somebody can press Enter before there is something to see.
    await page.keyboard.press("Enter");
    await page.locator("dialog").waitFor({ state: "detached" });
    assert.equal(there(), before);
    await lead.getByRole("button", { name: "Push main to GitHub" }).click();
    await page.locator("dialog .go[aria-disabled=false]").waitFor();
    await page.locator("dialog h2").click();
    await page.keyboard.press("y");
    await board.getByText("GitHub is about to start them.").waitFor();
    const head = git(repo, "rev-parse", "HEAD");
    assert.equal(there(), head);
    github.show("main", head, [{ jobs: [windows, linux].map((job) => ({ ...job, ends: "success" })) }]);
    await page.locator(".board.passed").waitFor();
  });

  test("what looks hard to undo takes two presses, and a no takes a reason along", async (t) => {
    const { start, repo, openai } = await open(t, { run: "git push origin HEAD:preview", leave: "To show it" });
    const { page } = await start(repo);
    const launch = async (task: string) => {
      await page.getByRole("button", { name: "Launch" }).click();
      await page.getByLabel("What should it do?").fill(task);
      await page.getByLabel("Which tool?").selectOption("codex");
      await page.locator("dialog").getByRole("button", { name: "Launch" }).click();
      await page.getByText("goes public").waitFor();
    };
    const pressed = page.getByRole("button", { name: "Press again" });
    await page.getByText("What do you want done?").first().waitFor();
    await pressTooEarly(page, "a", ".ask", "git push");
    await launch("Show the page");
    assert.equal(await pressed.count(), 0, "nobody can have read it that fast");
    const once = page.locator(".ask .go:enabled", { hasText: "Approve once" });
    await once.waitFor();
    await drawLate(page, 1000);
    // The second press comes before the person can see that it takes one.
    await once.evaluate((button: HTMLElement) => {
      button.click();
      setTimeout(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })), 600);
    });
    await pressed.waitFor();
    assert.equal(await page.locator(".event", { hasText: "Approved" }).count(), 0);
    await drawLate(page, 0);
    await page.waitForTimeout(1200);
    await page.keyboard.press("a");
    await page.locator(".ask").waitFor({ state: "detached" });

    await launch("Show it again");
    await page.locator("#why").fill("Not before Monday");
    await page.getByRole("button", { name: "Refuse", exact: true }).first().click();
    await page.locator(".ask").waitFor({ state: "detached" });
    await until(() => openai.requests.some((request) => request.includes("Not before Monday")), "the agent to read why");
  });

  /** Holds the key down and says this. */
  const speak = async (page: Page, { willSay }: ReturnType<typeof putSpeech>, text: string) => {
    willSay(text);
    await page.keyboard.down(" ");
    await page.locator(".captions .heard", { hasText: text }).waitFor();
    await page.keyboard.up(" ");
    await page.locator(".captions .heard", { hasText: text }).waitFor();
    await page.locator(".key.talk", { hasText: "Talk" }).waitFor();
  };

  test("a person talks with it, from the goal to the merge", async (t) => {
    const { start, home, repo, anthropic } = await open(t, { run: "echo new> page.txt", leave: "To renew it" });
    const speech = putSpeech(home);
    putFiles(home, settings({ speaks: true }));
    const { page } = await start(repo, ...speech.flags);
    await page.getByText("What do you want done?").first().waitFor();
    const spoken = (words: string) => until(() => speech.spoken().some((line) => line.includes(words)), `to hear ${words}`);

    await speak(page, speech, "Renew the page.");
    await page.locator(".you", { hasText: "Renew the page." }).getByText("You, out loud").waitFor();
    // Teletraan has a voice of its own, and says what it needs.
    await spoken("6: I need you. I want to run a command.");
    assert.ok(anthropic.requests.some((request) => request.includes("said their last message out loud")));
    await speak(page, speech, "What does it want?");
    await spoken("The reason: To renew it");
    await page.locator(".ask .go:enabled").waitFor();
    await speak(page, speech, "Approve.");
    await spoken("6: Approved.");
    await page.locator(".lead", { hasText: "Teletraan is finished" }).waitFor();
    // The answer to somebody who talks is said, and not only that it is finished.
    await spoken("6: All done.");
    await speak(page, speech, "What changed?");
    await page.getByText("Only in its own copy so far.").waitFor();
    await speak(page, speech, "Merge it.");
    await spoken("It is merged into your branch now.");
    assert.match(readFileSync(join(repo, "page.txt"), "utf8"), /new/);
  });

  test("a voice needs two talks for what can't be undone, and a tap listens until the person is done", async (t) => {
    const { start, home, repo, anthropic } = await open(t, { run: "git push origin HEAD:preview", leave: "To show it" });
    const speech = putSpeech(home);
    putFiles(home, settings({ speaks: true }));
    const { page } = await start(repo, ...speech.flags);
    const [message, key, heard] = [page.locator("#message"), page.locator(".key.talk"), page.locator(".captions .heard")];
    await page.getByText("What do you want done?").first().waitFor();

    // A space in a text stays a space, and an empty box has no use for one.
    await message.fill("Show");
    await message.press("End");
    await page.keyboard.type(" it");
    assert.equal(await message.inputValue(), "Show it");
    await message.fill("");
    speech.willSay("Show the page.");
    await message.press(" ");
    await key.getByText("Listening").waitFor();
    // Somebody thinks better of it.
    await page.keyboard.press("Escape");
    await key.getByText("Talk").waitFor();
    assert.equal(await message.inputValue(), "");
    assert.equal(await page.locator(".you").count(), 0);
    // A pause ends it.
    await key.click();
    await heard.getByText("Show the page.").waitFor();
    await page.locator(".you", { hasText: "Show the page." }).waitFor();

    await page.locator(".ask .go:enabled", { hasText: "Approve once" }).waitFor();
    await speak(page, speech, "Yes.");
    await until(() => speech.spoken().some((line) => line.includes("Look twice: this goes public.")), "the warning");
    assert.equal(await page.locator(".event", { hasText: "Approved" }).count(), 0);
    await speak(page, speech, "No, not before Monday.");
    await page.locator(".ask").waitFor({ state: "detached" });
    await until(() => anthropic.requests.some((request) => request.includes("not before Monday")), "the agent to read why");
    await speak(page, speech, "Show it again.");
    await page.locator(".ask .go:enabled", { hasText: "Approve once" }).waitFor();
    await speak(page, speech, "Approve.");
    await page.getByRole("button", { name: "Press again" }).waitFor();
    await speak(page, speech, "Approve.");
    await page.locator(".ask").waitFor({ state: "detached" });
    await page.locator(".event", { hasText: "Approved" }).first().waitFor();
  });

  test("a yes only counts for what was on the screen when the person began to talk", async (t) => {
    const { start, home, repo } = await open(t, (prompt) => ({ run: `echo ${prompt.includes("first") ? "one" : "two"}> page.txt`, leave: "To try it" }));
    const speech = putSpeech(home);
    putFiles(home, settings({ speaks: true }));
    const { page } = await start(repo, ...speech.flags);
    await page.getByText("What do you want done?").first().waitFor();
    const run = (...words: string[]) => page.evaluate((words) => (window as Window & { teletraan?: any }).teletraan.call("run", words), words);
    await run("launch", "The first");
    await page.locator(".ask", { hasText: "echo one" }).locator(".go:enabled").waitFor();
    await run("launch", "The second");
    await page.locator(".ask", { hasText: "1 more request after this one." }).waitFor();
    speech.willSay("Approve.");
    await page.keyboard.down(" ");
    await page.locator(".captions .heard", { hasText: "Approve." }).waitFor();
    // While the person talks, the first one is answered in another way, and the second one takes its place.
    await run("refuse", "1");
    await page.locator(".ask", { hasText: "echo two" }).locator(".go:enabled").waitFor();
    await page.keyboard.up(" ");
    await until(() => speech.spoken().some((line) => line.startsWith("6: This is another one. Swift wants to run a command.")), "what is asked now");
    assert.equal(await page.locator(".ask", { hasText: "echo two" }).count(), 1);
    assert.equal(readFileSync(join(repo, "page.txt"), "utf8"), "old\n");
  });

  test("what it learns is kept for later jobs, and so is what the person says", async (t) => {
    const { start, home, repo, anthropic } = await open(t, (prompt) =>
      prompt.includes("everything here is in cents") ? { use: "remember", with: { note: "Prices are in cents" } } : { write: "page.txt", content: "new" });
    const speech = putSpeech(home);
    putFiles(home, settings({ speaks: true }));
    const { page } = await start(repo, ...speech.flags);
    await say(page, "No, everything here is in cents");
    const noted = page.locator(".activity .noted", { hasText: "Keeps in mind: Prices are in cents" });
    await noted.getByRole("button", { name: "Forget it" }).waitFor();
    await page.locator(".tile", { hasText: "Finished" }).waitFor();

    // What was heard is said again, and the next job knows it.
    await speak(page, speech, "Remember that the shop is closed on Mondays.");
    await until(() => speech.spoken().includes("6: I keep that in mind: The shop is closed on Mondays."), "Teletraan to repeat it");
    await speak(page, speech, "What do you remember?");
    const notes = page.locator("dialog .notes li");
    await notes.nth(1).waitFor();
    assert.deepEqual(await notes.locator("p").allInnerTexts(), ["Prices are in cents", "The shop is closed on Mondays."]);
    await page.keyboard.press("Escape");
    await say(page, "Renew the page");
    await until(() => anthropic.requests.some((request) => request.includes("Renew the page") && request.includes("- The shop is closed on Mondays. (")), "the agent to read it");

    // The person has the last word about every note.
    await page.getByRole("button", { name: "Memory" }).click();
    await notes.first().getByRole("button", { name: "Use in all projects" }).click();
    await page.getByRole("heading", { name: "In all of your projects" }).waitFor();
    await page.locator("#note").fill("The password is hunter22");
    await page.locator("#note").press("Enter");
    await page.locator("dialog").getByText("password or a key").waitFor();
    await page.locator("#note").fill("Write short sentences");
    await page.locator("#note").press("Enter");
    await notes.nth(2).waitFor();
    assert.equal(await page.locator("#note").inputValue(), "");
    await notes.filter({ hasText: "Mondays" }).getByRole("button", { name: "Forget it" }).click();
    await until(async () => (await notes.count()) === 2, "one note less");
    await page.keyboard.press("Escape");
    await noted.getByRole("button", { name: "Forget it" }).click();
    await noted.getByText("Not any more").waitFor();
  });

  test("pictures of what was built, small, big and side by side", async (t) => {
    const picture = (more: object) => ({ use: "take_picture", isVisual: true, with: { page: "/shop.html", ...more } });
    const { start, repo, anthropic } = await open(t, (prompt) => {
      if (prompt.includes("Make a shop")) return { write: "shop.html", content: "<title>Shop</title><h1>Our shop</h1><button onclick=\"document.body.style.background = 'gold'\">Buy</button>" };
      if (prompt.includes("on a phone")) return picture({ width: 390, height: 844, for_person: "The shop on a phone" });
      return picture({ steps: [{ do: "click", on: "Buy" }], for_person: "The shop after a press on Buy" });
    });
    const { page } = await start(repo);
    await page.getByRole("heading", { name: "What do you want done?" }).waitFor();
    const widthOf = (image: Locator) => image.evaluate((one: HTMLImageElement) => one.naturalWidth);
    const isOver = page.locator(".lead", { hasText: "Teletraan is finished" });
    const have = async (order: string) => {
      await say(page, order);
      await page.locator(".you", { hasText: order }).waitFor();
      // The camera itself may take longer than others wait here.
      await page.locator(".said").nth((await page.locator(".you").count()) - 1).waitFor({ timeout: 90_000 });
      await isOver.waitFor();
    };
    await have("Make a shop");
    await have("Show it to me");
    await have("Now on a phone");
    assert.match(anthropic.requests.at(-1)!, /"media_type":"image\/jpeg"/, "the agent sees it too");

    const small = page.locator(".activity figure");
    assert.deepEqual(await small.locator("figcaption").allInnerTexts(), ["The shop after a press on Buy", "The shop on a phone"]);
    await until(() => widthOf(small.locator("img").first()), "the small picture");
    await small.getByRole("button").first().click();
    const big = page.locator("dialog");
    await big.getByRole("heading", { name: "The shop after a press on Buy" }).waitFor();
    await big.getByText("By Teletraan, 1280 by 800").waitFor();
    await until(() => widthOf(big.locator("img")), "the big picture");
    assert.equal(await widthOf(big.locator("img")), 2560, "sharp enough for every screen");
    await page.keyboard.press("ArrowRight");
    await big.getByRole("heading", { name: "The shop on a phone" }).waitFor();
    await big.getByText("as on a phone").waitFor();
    await page.keyboard.press("Escape");
    await big.waitFor({ state: "detached" });

    await page.getByRole("tab", { name: "Changes" }).click();
    await page.locator(".gallery figure").nth(1).waitFor();
    assert.deepEqual(await page.locator(".gallery figcaption").allInnerTexts(), ["The shop on a phone", "The shop after a press on Buy"]);
    // Nobody gets at any other file this way.
    const found = await page.evaluate(async () => {
      const own = document.querySelector<HTMLImageElement>(".gallery img")!.src;
      const tries = { own, other: own.replace(/\d+\.webp/, "9.webp"), up: own.replace(/\d+\.webp/, "../../index.html"), agent: own.replace(/pictures\/[^/]+/, "pictures/someone") };
      const answers = await Promise.all(Object.entries(tries).map(async ([name, url]) => [name, await new Promise((done) => { const image = new Image(); image.onload = () => done("there"); image.onerror = () => done("not there"); image.src = url; })]));
      return Object.fromEntries(answers);
    });
    assert.deepEqual(found, { own: "there", other: "not there", up: "not there", agent: "not there" });
  });

  test("a race, from the launch to the one that the person takes", async (t) => {
    const fault = { what: "An empty search shows an error.", proof: "I searched for nothing.\nIt said: undefined is not a function." };
    let first: string | undefined;
    const { start, home, repo } = await open(t, (prompt) => {
      const tested = prompt.match(/^Test what (\w+) did/m)?.[1];
      const taken = prompt.match(/^Take what (\w+) did in the race/m)?.[1];
      if (tested) return { use: "report_faults", with: { tried: "I searched for names and numbers.", faults: tested === (first ??= tested) ? [fault] : [] } };
      if (taken) return { use: "name_winner", with: { name: taken, why: "You like it better." } };
      // The one with a fault gets the first word, and the person the last one.
      if (prompt.includes("The race is run.")) return { use: "name_winner", with: { name: prompt.match(/^# (\w+)\n(?:(?!^# )[^])*saw nothing go wrong/m)![1]!, why: "Nothing broke it." } };
      if (prompt.includes("saw this go wrong")) return { write: "mended.txt", content: "mended" };
      if (prompt.includes("Another agent does the same task right now")) return { write: "search.txt", content: "a search box" };
      return { use: "start_race", with: { task: "Add a search box" } };
    });
    const speech = putSpeech(home);
    putFiles(home, settings({ speaks: true }));
    const { page } = await start(repo, ...speech.flags);
    await page.getByText("What do you want done?").first().waitFor();
    await page.keyboard.press("l");
    await page.locator("dialog").getByText("A race", { exact: true }).click();
    await page.getByText("Each result is tested by the other tool").waitFor();
    await page.locator("#task").fill("Add a search box");
    await page.getByRole("button", { name: "Start the race" }).click();
    await page.locator(".you", { hasText: "Add a search box" }).getByText("You, for a race").waitFor();

    const strip = page.locator(".race");
    await strip.locator("p", { hasText: "won. Nothing broke it." }).waitFor();
    const lanes = (await strip.locator("li").all()).length;
    const [winner, other] = [strip.locator("li.won"), strip.locator("li:not(.won)")];
    assert.equal(lanes, 2);
    assert.deepEqual((await strip.locator("small").allInnerTexts()).toSorted(), ["Claude Code", "Codex"]);
    assert.equal(await other.locator(".lamp.failed").innerText(), "1");
    assert.equal(await winner.locator(".lamp.failed").count(), 0);
    const [won, lost] = [await winner.locator("b").first().innerText(), await other.locator("b").first().innerText()];
    assert.equal(lost, first);
    await until(() => speech.spoken().some((line) => line.startsWith(`6: ${won} wins the race.`)), "Teletraan to say who won");

    // Both are side by side, with all that is known. The person has the last word.
    await strip.getByRole("button", { name: "Compare" }).click();
    const [ofWinner, ofOther] = [page.locator("dialog article", { hasText: `Take ${won}’s` }), page.locator("dialog article", { hasText: `Take ${lost}’s` })];
    assert.equal(await ofWinner.count(), 0, "it is taken already");
    await ofOther.getByText(fault.what).click();
    await ofOther.getByText("undefined is not a function").waitFor();
    await page.getByText(/Here so far: .* won 1 of 1 race/).waitFor();
    await ofOther.getByRole("button", { name: `Take ${lost}’s` }).click();
    await strip.locator("p", { hasText: `${lost} won. You like it better.` }).waitFor();
    await speak(page, speech, "Who won?");
    await until(() => speech.spoken().some((line) => line.startsWith(`6: ${lost} won.`)), "the answer to who won");
    await page.getByRole("heading", { name: "The race" }).waitFor();
    await page.keyboard.press("Escape");
    await strip.getByRole("button", { name: "Close" }).click();
    await strip.waitFor({ state: "detached" });
  });

  test("before it can hear somebody, it says what it takes", async (t) => {
    const { start, repo } = await open(t, "hang");
    const { page } = await start(repo);
    await page.getByText("What do you want done?").first().waitFor();
    await page.keyboard.press(" ");
    await page.locator("dialog", { hasText: "Your voice never leaves this computer." }).getByRole("button", { name: "Not now" }).click();
    await page.locator("dialog").waitFor({ state: "detached" });
  });

  test("an AI joins the free pool, and works", async (t) => {
    const { start, home, repo, anthropic } = await open(t, "hang");
    const chat = await fakeChat({ write: "new.txt", content: "from the pool" }, [{ id: "small-1", context_length: 64_000 }, { id: "small-2", context_length: 64_000 }]);
    t.after(() => chat.close());
    putFiles(home, emptyPool);
    const { page } = await start(repo);
    await page.locator(".logins").click();
    await page.locator("dialog li", { hasText: "Free pool" }).getByRole("button", { name: "Set it up" }).click();
    const pool = page.locator("dialog");
    await pool.getByRole("heading", { name: "Nothing is in the pool yet" }).waitFor();
    // What happens to somebody's files stands there before they connect anything.
    await pool.locator("li", { hasText: "OpenRouter" }).getByText("Asks you before an AI that may learn from what you send").waitFor();
    await pool.locator("li", { hasText: "Groq" }).getByRole("button", { name: "Connect" }).click();
    await pool.getByText("It says that it doesn't train on what you send.").waitFor();
    assert.equal(await pool.getByLabel("Your own key for Groq").getAttribute("type"), "password");
    await pool.getByLabel("Your own key for Groq").fill("no");
    await pool.locator("form").getByRole("button", { name: "Connect" }).click();
    await pool.getByText("That doesn't look like a key.").waitFor();
    await pool.getByRole("button", { name: "Cancel" }).click();

    await pool.getByRole("button", { name: "Connect another service" }).click();
    await pool.getByLabel("A short name for it").fill("attic");
    await pool.getByLabel("Its address").fill(`${chat.url}/v1`);
    await pool.locator("form").getByRole("button", { name: "Connect" }).click();
    const attic = pool.locator("ol li", { hasText: "attic" });
    await attic.getByText("Stays in your own network").waitFor();
    await attic.getByRole("combobox").selectOption("small-2");
    await attic.getByText("Ready with small-2, and 1 more.").waitFor();
    await pool.getByRole("button", { name: "Close" }).click();

    await page.keyboard.press("l");
    await page.getByLabel("What should it do?").fill("Write a new page");
    await page.getByLabel("Which tool?").selectOption("pool");
    await page.locator("dialog").getByRole("button", { name: "Launch" }).click();
    const log = () => readFileSync(join(home, ".teletraan", "audit.jsonl"), "utf8");
    await until(() => /"type":"finished"/.test(log()), "the end of the job").catch((error: Error) => assert.fail(`${error.message}\n${log()}`));
    assert.match(log(), /"outcome":"completed"/, log());
    // It is finished, and once its changes are counted, the person should look them over.
    await page.getByRole("button", { name: /Heron.*Look it over/s }).first().click();
    await page.getByRole("tab", { name: "Activity" }).click();
    await page.getByText("Works with small-2 on this computer, in attic.").waitFor();
    assert.equal(JSON.parse(chat.requests[0]!).model, "small-2");
    assert.match(chat.requests[1]!, /Success/);
    assert.equal(anthropic.requests.length, 0);

    // Somebody who types a key where it stays on the screen hears what to do, and it goes nowhere.
    await page.keyboard.press("c");
    const command = page.getByRole("textbox", { name: "Command" });
    for (const [typed, shown] of [["/pool add gsk_typed_0123456789", "/pool add"], ["Pool add sk-0123456789abcdef0123456789abcdef", "/pool add"], ["pool add attic http://127.0.0.1:1/v1 gsk_typed_1", "/pool add attic http://127.0.0.1:1/v1"], ["/pool add groq gsk_typed_0123456789", "/pool add groq"]] as const) {
      await command.fill(typed);
      await command.press("Enter");
      await page.getByText(shown, { exact: true }).first().waitFor();
      await pool.getByRole("button", { name: "Close" }).click();
      await pool.waitFor({ state: "detached" });
    }
    await command.fill("/pool add groq gsk_typed_0123456789");
    await command.press("Enter");
    await page.getByText("A key only belongs in the box for it").waitFor();
    assert.ok(!(await page.content()).includes("gsk_typed"));
    await pool.getByRole("button", { name: "Close" }).click();
    await pool.waitFor({ state: "detached" });
    await command.press("ArrowUp");
    assert.equal(await command.inputValue(), "/pool add groq");
    await command.fill("/login pool");
    await command.press("Enter");
    await pool.locator("ol li", { hasText: "attic" }).getByRole("button", { name: "Take out" }).click();
    await pool.getByRole("heading", { name: "Nothing is in the pool yet" }).waitFor();
    assert.ok(!log().includes("gsk_typed"));
  });

  test("after an update, it shows once what is new", async (t) => {
    const { start, home, repo } = await open(t, "hang");
    // From before the app kept what somebody has seen.
    putFiles(home, { "app/settings.json": JSON.stringify({ recent: [repo], speaks: false }) });
    const { app, page } = await start(repo);
    const news = page.locator("dialog", { hasText: "New since your last update" });
    for (const { title } of newParts) await news.getByText(title, { exact: true }).waitFor();
    await news.locator("li", { hasText: "Say things once" }).getByRole("button", { name: "Open it" }).click();
    await page.locator("dialog", { hasText: "What Teletraan keeps in mind" }).getByRole("button", { name: "Close" }).click();
    await page.locator("dialog").waitFor({ state: "detached" });
    await app.close();

    const { page: later } = await start(repo);
    await later.getByText("What do you want done?").first().waitFor();
    assert.equal(await later.locator("dialog").count(), 0);
  });

  test("from its icon, it finds the person's tools and opens their last project", { skip: process.platform === "win32" && "Windows gives every program the same" }, async (t) => {
    const { startWith, env, home, repo } = await open(t, "hang");
    putFiles(home, { ".bash_profile": `export PATH='${env.PATH}' ANTHROPIC_API_KEY=test-only ANTHROPIC_BASE_URL='${env.ANTHROPIC_BASE_URL}'\n`, ...settings({ recent: [repo] }) });
    // This is all that an icon gives to an app.
    const { page } = await startWith({ ...env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: "/bin/bash", ANTHROPIC_API_KEY: undefined, ANTHROPIC_BASE_URL: undefined });
    await page.locator(".project", { hasText: "repo" }).waitFor();
    await page.locator(".logins .ready", { hasText: "Claude Code" }).waitFor();
    await say(page, "Renew the page");
    await page.locator(".tile", { hasText: "Working" }).waitFor();
  });

  test("the page can only reach the app", async (t) => {
    const { start, repo } = await open(t, "hang");
    const { app, page } = await start(repo);
    await page.getByText("What do you want done?").first().waitFor();
    const reached = await page.evaluate(async () => {
      const attempt = async (what: () => unknown) => {
        try {
          return String(await what());
        } catch {
          return "refused";
        }
      };
      const names = globalThis as unknown as Record<string, any>;
      return {
        node: [typeof names.require, typeof names.process],
        bridge: Object.keys(names.teletraan),
        network: await attempt(() => fetch("https://example.com")),
        files: await attempt(() => fetch("file:///etc/hosts")),
        otherCode: await attempt(() => import("/../main.ts" as string)),
        markup: await attempt(() => (document.body.innerHTML = "<b>hi</b>")),
        // In its own turn, because the test's own code is allowed to do this.
        textAsCode: await new Promise((done) => setTimeout(() => done(attempt(() => (0, eval)("1 + 1"))))),
        otherCall: await attempt(() => names.teletraan.call("constructor")),
        window: String(window.open("https://example.com")),
      };
    });
    assert.deepEqual(reached, {
      node: ["undefined", "undefined"], bridge: ["call", "listen"], network: "refused", files: "refused", otherCode: "refused",
      markup: "refused", textAsCode: "refused", otherCall: "refused", window: "null",
    });
    await page.evaluate(() => void (location.href = "https://example.com"));
    await page.waitForTimeout(300);
    assert.deepEqual(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(({ webContents }) => webContents.getURL())), ["teletraan://window-1/"]);
  });

  test("several agents start in one go, show side by side, and the panes are as wide as the person leaves them", async (t) => {
    const { start, repo } = await open(t, "hang");
    const { app, page } = await start(repo);
    await page.getByText("What do you want done?").first().waitFor();
    await page.getByRole("button", { name: "Launch", exact: false }).first().click();
    await page.locator("dialog b", { hasText: "Several agents" }).click();
    await page.getByLabel("Their tasks, one to a line").fill("Renew the page\n\nAdd a title\n");
    await page.getByRole("button", { name: "Launch them" }).click();
    // With more than one, the board takes the place of the map by itself.
    await page.locator(".member", { hasText: "Add a title" }).waitFor();
    assert.equal(await page.locator(".member").count(), 2);
    await page.getByRole("button", { name: "Map", exact: true }).click();
    await page.locator(".plot").waitFor();
    await page.locator("body").press("o");
    await page.locator(".member").first().waitFor();

    const widthOf = (page: Page) => page.locator("main > .panel").evaluate((panel) => (panel as HTMLElement).offsetWidth);
    const before = await widthOf(page);
    await page.getByRole("separator", { name: "Width of the panel" }).press("ArrowLeft");
    await until(async () => Math.abs((await widthOf(page)) - before - 24) <= 1, "a wider panel");
    await page.locator("body").press("f");
    await page.locator("main.wide-panel").waitFor();
    await page.locator("body").press("f");

    // Smaller and bigger are on the screen, too, and the size says what it is.
    const zoom = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor());
    await page.getByRole("button", { name: "Bigger", exact: true }).click();
    await until(async () => (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor())) !== zoom, "everything to be bigger");
    await answer(app, 0);
    await app.close();
    const again = await start(repo);
    await again.page.getByText("What do you want done?").first().waitFor();
    await until(async () => Math.abs((await widthOf(again.page)) - before - 24) <= 1, "the panel as it was left");
  });

  test("closing it asks while an agent works, and the next start offers to carry on", async (t) => {
    const { start, home, repo } = await open(t, "hang");
    // Without a chosen size, it follows the window, and how big that is depends on the screen of the test.
    putFiles(home, settings({ size: 1 }));
    const { app, page } = await start(repo);
    await page.getByText("What do you want done?").first().waitFor();
    await say(page, "Renew the page");
    await page.locator(".tile", { hasText: "Working" }).waitFor();

    const sizeOf = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor().toFixed(2));
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find(({ label }) => label === "View")!.submenu!.items.find(({ label }) => label === "Smaller")!.click());
    assert.equal(await sizeOf(app), "0.90");
    const placeOf = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setBounds({ x: 30, y: 60, width: 900, height: 600 }));
    const place = await placeOf(app);
    await page.waitForFunction(() => Math.abs(innerWidth - 1000) <= 1);
    const outside = await page.locator("button").evaluateAll((buttons) => buttons.filter((button) => button.getBoundingClientRect().right > innerWidth || button.getBoundingClientRect().bottom > innerHeight).map(({ textContent }) => textContent));
    assert.deepEqual(outside, [], "a small window still shows everything");

    // Windows sometimes never says that a page is ready to be seen. Then it loads once more, and nobody is left without a window.
    await app.evaluate(({ app }) => void app.once("browser-window-created", (_event, window) => {
      const emit = window.emit.bind(window) as (...event: unknown[]) => boolean;
      window.emit = (...event: unknown[]) => (event[0] === "ready-to-show" ? false : emit(...event));
    }));
    const [second] = await Promise.all([
      app.waitForEvent("window"),
      app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find(({ label }) => label === "File")!.submenu!.items[0]!.click()),
    ]);
    const window = await app.browserWindow(second);
    await until(() => window.evaluate((window: BrowserWindow) => window.isVisible()), "the second window");
    await until(() => second.evaluate(() => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).type === "reload").catch(() => false), "its page to load once more");
    await second.locator("h1").first().waitFor();

    // On a Mac, a page can still get ready after its window is gone. An error then would keep the app open, behind a box.
    await window.evaluate(async (second: BrowserWindow) => {
      const page = second.webContents;
      const gone = new Promise<void>((resolve) => second.once("closed", () => resolve()));
      second.close();
      await gone;
      page.emit("dom-ready");
    });

    // On a Mac, an app stays open without a window, so this ends the app itself.
    const quit = () => app.evaluate(({ app }) => app.quit());
    await answer(app, 1);
    await quit();
    await page.waitForTimeout(300);
    assert.equal(await page.locator(".tile", { hasText: "Working" }).count(), 1);
    await answer(app, 0);
    const ended = once(app.process(), "exit");
    await quit();
    assert.deepEqual(await ended, [0, null]);

    const { app: next, page: again } = await start();
    await until(async () => (await sizeOf(next)) === "0.90", "everything to be as big as it was");
    assert.deepEqual(await placeOf(next), place, "the window is as it was");
    await again.locator(".next button", { hasText: "Carry on with: Renew the page" }).click();
    await again.locator(".tile", { hasText: "Stopped" }).waitFor();
    assert.equal(await again.locator(".note").count(), 0);
  });
});
