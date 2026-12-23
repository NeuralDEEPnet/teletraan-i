import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { openCamera } from "../src/app/camera.ts";
import { pictureTool, type Look, type Picture } from "../src/pictures.ts";
import type { Shown } from "../src/types.ts";
import { putFiles } from "./setup.ts";

const files = {
  "index.html": `<!doctype html><title>Orders</title><link rel="stylesheet" href="/style.css"><h1>Orders</h1>
<label>Search <input id="search"></label> <button id="go" onclick="found.textContent = 'Found: ' + search.value">Search</button>
<p id="found"></p><a href="/about">About us</a><img src="/gone.png" alt=""><script type="module" src="/page.js"></script>`,
  "style.css": "body { font: 20px sans-serif; background: #fff } @media (max-width: 600px) { body { background: #000 } }",
  "page.js": `document.title += " of " + new URLSearchParams(location.search).get("of"); console.error("The cart is empty");`,
  "about.html": "<title>About</title><h1>About us</h1><div style='height: 3000px'></div><p>The end</p>",
  "app/index.html": `<title>App</title><script>document.title = "App at " + location.pathname</script>`,
};

/** Drives the real camera. On Linux, it needs no screen. */
describe("camera", { timeout: 120_000, concurrency: 4 }, () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "camera-")));
  const copy = join(home, "copy");
  // Chromium has no sandbox for root.
  const camera = openCamera(home, process.getuid?.() === 0 ? ["--no-sandbox"] : []);
  const look = (what: Partial<Look> = {}) => camera.look({ copy, site: ".", page: "/", width: 800, height: 600, ...what });
  before(() => putFiles(copy, files));
  after(async () => {
    await camera.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });

  test("it opens a page as a browser would, and says what went wrong there", async () => {
    const { title, notes, small, sharp, width, height } = await look({ page: "/?of=May" });
    assert.equal(title, "Orders of May");
    assert.deepEqual(notes, ["Error on the page: The cart is empty", "Not there: /gone.png"]);
    assert.deepEqual([width, height], [800, 600]);
    assert.equal(small.subarray(0, 3).toString("hex"), "ffd8ff", "a JPEG");
    assert.equal(sharp.subarray(8, 12).toString(), "WEBP");
  });

  test("it does there what a person would do", async () => {
    assert.equal((await look({ steps: [{ do: "click", on: "About us" }] })).title, "About");
    const steps: Look["steps"] = [{ do: "type", on: "Search", text: "O'Brien" }, { do: "press", text: "Tab" }, { do: "press", text: "Enter" }, { do: "click", on: "Found: O'Brien" }];
    assert.equal((await look({ steps })).title, "Orders of null");
    await assert.rejects(look({ steps: [{ do: "click", on: "Buy" }] }), /^Error: Step 1 did not work\. There is no part called "Buy" on the page\. These are there: .*Search.*About us/);
  });

  test("it shows a page as on a phone, and all of a long one", async () => {
    const [phone, whole] = await Promise.all([look({ width: 390, height: 844 }), look({ page: "/about", isWhole: true })]);
    assert.deepEqual([phone.width, phone.height], [390, 844]);
    assert.ok(whole.height > 3000, `${whole.height}`);
  });

  test("an app with a single page gets that one for every address", async () => {
    for (const page of ["/orders/7", "/people/j.smith"]) assert.equal((await look({ site: "app", page })).title, `App at ${page}`);
  });

  test("a page that isn't there is no picture, but a hint", async () => {
    await assert.rejects(look({ page: "/orders.html" }), /^Error: There is no \/orders\.html in the copy\. These pages are there: about\.html, index\.html/);
    await assert.rejects(look({ site: "dist" }), /^Error: There is no folder dist in the copy\. If the project has a build, run that first\./);
  });

  test("a page can't reach a server, look up a name, or see what is outside the copy", async () => {
    const asked: string[] = [];
    const server = createServer((request, response) => (asked.push(request.url!), response.end("hi")));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    mkdirSync(join(home, "secret"), { recursive: true });
    putFiles(home, { "secret/key.txt": "a key" });
    symlinkSync(join(home, "secret"), join(copy, "link"), "junction");
    putFiles(copy, {
      "leak.html": `<title>...</title><script type="module">
        const tries = ["http://${address}/get", "/link/key.txt", "/../secret/key.txt", "/%2e%2e/secret/key.txt", "file://${join(home, "secret", "key.txt").replaceAll("\\", "/")}"].map((from) => fetch(from).then((answer) => answer.ok ? answer.text() : "no", () => "no"));
        const socket = new Promise((done) => { const one = new WebSocket("ws://${address}/socket"); one.onopen = () => done("open"); one.onerror = () => done("no"); });
        document.title = [...(await Promise.all(tries)), await socket, navigator.sendBeacon("http://${address}/beacon", "x") && ""].join(",");
      </script><img src="http://${address}/image">`,
    });
    const { title, notes } = await look({ page: "/leak" });
    server.close();
    assert.doesNotMatch(title, /key|hi|open/, title);
    assert.match(title, /^no,/);
    assert.deepEqual(asked, []);
    assert.ok(notes.some((note) => note.startsWith(`It wanted something from ${address}, but a page has no way to the network here.`)), notes.join("\n"));
  });

  test("a page that never ends doesn't stop the others", { timeout: 60_000 }, async () => {
    putFiles(copy, { "hang.html": "<title>Hang</title><script>for (;;);</script>" });
    const [stuck, other] = await Promise.allSettled([look({ page: "/hang", patience: 5000 }), look({ page: "/about" })]);
    assert.equal(stuck.status, "rejected");
    assert.match(stuck.reason.message, /took more than \d+ seconds/);
    assert.equal(other.status, "fulfilled");
  });

  test("an agent gets a picture for itself, and can keep one for the person", async () => {
    const looks: { about: string; picture?: Picture }[] = [];
    const folder = join(home, "pictures");
    const tool = pictureTool({ camera, copy, folder, onLook: (about, picture) => void looks.push({ about, picture }) });
    const own = { site: ".", page: "/", width: 800, height: 600, whole: false, steps: [] };
    const first = (await tool.run(own)) as Shown;
    assert.match(first.text, /^This is \/ in your copy, 800 by 600, with the title "Orders of null"\.\nError on the page: The cart is empty\n/);
    assert.equal(looks[0]!.picture, undefined);
    await tool.run({ ...own, for_person: "The  list\nof orders" });
    await tool.run({ ...own, page: "/about", for_person: "About us" });
    assert.deepEqual(looks.slice(1).map(({ picture }) => picture!.text), ["The list of orders", "About us"]);
    assert.deepEqual(readdirSync(folder), ["1.webp", "2.webp"]);
  });
});
