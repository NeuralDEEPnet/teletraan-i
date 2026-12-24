import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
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
describe("camera", { timeout: 180_000, concurrency: 4 }, () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "camera-")));
  const copy = join(home, "copy");
  // Chromium has no sandbox for root.
  const flags = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
  const camera = openCamera(home, flags);
  const look = (what: Partial<Look> = {}) => camera.look({ copy, site: ".", page: "/", width: 800, height: 600, ...what });
  before(() => putFiles(copy, files));
  after(async () => {
    await camera.close();
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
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

  test("the app and a terminal can use it at the same time", async () => {
    const other = openCamera(home, flags);
    const what = { copy, site: ".", page: "/about", width: 800, height: 600 };
    try {
      for (let round = 0; round < 3; round++) assert.deepEqual((await Promise.all([look(what), other.look(what)])).map(({ title }) => title), ["About", "About"]);
    } finally {
      await other.close();
    }
  });

  test("a page that isn't there is no picture, but a hint", async () => {
    await assert.rejects(look({ page: "/orders.html" }), /^Error: There is no \/orders\.html in the copy\. These pages are there: about\.html, .*index\.html/);
    await assert.rejects(look({ site: "dist" }), /^Error: There is no folder dist in the copy\. If the project has a build, run that first\./);
  });

  test("a page can't reach a server in any way, or see what is outside the copy", async (t) => {
    // Everything that arrives there, down to a connection that says nothing.
    const arrived: string[] = [];
    const server = createServer((_, response) => void response.end("hi")).on("connection", () => arrived.push("a connection"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const packets = createSocket("udp4").on("message", () => arrived.push("a packet"));
    await new Promise<void>((resolve) => packets.bind(port, "127.0.0.1", resolve));
    t.after(() => (server.close(), packets.close()));
    const at = `127.0.0.1:${port}`;
    putFiles(home, { "secret/key.txt": "a key", "secret/index.html": "<title>a key</title>" });
    const key = pathToFileURL(join(home, "secret", "key.txt")).href;
    symlinkSync(join(home, "secret"), join(copy, "link"), "junction");
    putFiles(copy, {
      "leak.html": `<title>...</title><link rel="preconnect" href="http://${at}"><link rel="dns-prefetch" href="//leak.example"><img src="http://${at}/image"><iframe src="${key}"></iframe><iframe src="http://${at}/frame"></iframe>
        <form id="form" action="http://${at}/form" target="other" method="post"><input name="x" value="1"></form><iframe name="other"></iframe>
        <script type="module">
        const inTime = (work) => Promise.race([work.catch(() => "no"), new Promise((done) => setTimeout(done, 1500, "no"))]);
        const opens = (make, good = "onopen") => inTime(new Promise((done, fail) => { const one = make(); one[good] = () => done("open"); one.onerror = fail; }));
        const get = (from) => inTime(fetch(from, { mode: "no-cors" }).then((answer) => answer.ok ? answer.text() : "no"));
        const call = new RTCPeerConnection({ iceServers: [{ urls: "stun:${at}" }, { urls: ["turn:${at}?transport=udp", "turn:${at}?transport=tcp"], username: "x", credential: "x" }] });
        call.createDataChannel("x");
        await call.setLocalDescription(await call.createOffer());
        navigator.sendBeacon("http://${at}/beacon", "x");
        form.submit();
        const found = await Promise.all([
          get("http://${at}/get"), get("/link/key.txt"), get("/../secret/key.txt"), get("/%2e%2e/secret/key.txt"), get("${key}"),
          opens(() => new WebSocket("ws://${at}/socket")), opens(() => new EventSource("http://${at}/events")), inTime(new WebTransport("https://${at}/").ready.then(() => "open")),
        ]);
        document.title = found.join(",");
      </script>`,
      "away.html": `<title>Away</title><script>location = "${key}"; setTimeout(() => (location = "http://${at}/away"), 200)</script>`,
    });
    const [{ title, notes }, away] = await Promise.all([look({ page: "/leak", steps: [{ do: "wait", text: "2500" }] }), look({ page: "/away", steps: [{ do: "wait", text: "800" }] })]);
    assert.equal(title, "no,no,no,no,no,no,no,no");
    assert.equal(away.title, "Away");
    assert.ok(away.notes.includes(`It wanted to go to http://${at}/away`), away.notes.join("\n"));
    assert.ok(notes.some((note) => note.startsWith(`It wanted something from ${at}, but a page has no way to the network here.`)), notes.join("\n"));
    // An agent can't name such a place either.
    for (const page of [key, `http://${at}/`, `copy://${at}/`, "javascript:1", "chrome://version"]) await assert.rejects(look({ page }), /A page is named by its address in that folder/, page);
    for (const site of ["../secret", "link", join(home, "secret")]) await assert.rejects(look({ site }), /There is no folder .* in the copy/, site);
    assert.deepEqual(arrived, []);
  });

  test("a page that is busy for a while gets its picture after that", async () => {
    putFiles(copy, { "busy.html": "<title>Busy</title><script>setTimeout(() => { for (const end = Date.now() + 7000; Date.now() < end;); document.title += ', and done'; }, 50)</script>" });
    assert.equal((await look({ page: "/busy" })).title, "Busy, and done");
  });

  test("a page that sends whoever isn't signed in to another one is no trouble, whenever it does", async () => {
    // The last ones do it while the picture is taken.
    const waits = [0, 100, 250, 300, 350, 380, 400, 450];
    putFiles(copy, { "me.json": "{}", ...Object.fromEntries(waits.map((wait) => [`gate${wait}.html`, `<title>Gate</title><script type="module">await fetch("/me.json"); setTimeout(() => (location.href = "/about"), ${wait})</script>`])) });
    for (const seen of await Promise.all(waits.map((wait, index) => look({ page: `/gate${wait}`, isWhole: index % 2 === 0 })))) assert.match(seen.title, /^(Gate|About)$/);
  });

  test("the picture is the same if another page led to it meanwhile", async () => {
    putFiles(copy, {
      "wide.html": "<title>Wide</title><style>body { margin: 0 } p { position: fixed; right: 0; bottom: 0; margin: 0; width: 200px; height: 200px; background: red }</style><p></p>",
      ...Object.fromEntries([380, 410, 440, 470].map((wait) => [`lead${wait}.html`, `<title>Lead</title><script>setTimeout(() => (location.href = "/wide"), ${wait})</script>`])),
    });
    const size = { width: 1920, height: 1080 };
    const { sharp } = await look({ page: "/wide", ...size });
    // It depends on the computer which of them does it at the worst moment.
    for (const wait of [380, 410, 440, 470]) {
      const seen = await look({ page: `/lead${wait}`, ...size });
      if (seen.title === "Wide") assert.ok(seen.sharp.equals(sharp), `after ${wait} ms`);
    }
  });

  test("a page that loads itself again when its size changes gets a picture of all of it", async () => {
    const doing = {
      reload: "location.reload()", elsewhere: "location.search = '?h=' + innerHeight", again: "location.search = '?t=' + Date.now()",
      later: "clearTimeout(window.later); window.later = setTimeout(() => location.reload(), 500)",
    };
    putFiles(copy, Object.fromEntries(Object.entries(doing).map(([name, code]) => [`${name}.html`, `<title>Again</title><script>onresize = () => { ${code} }</script><div style='height: 2000px'></div>`])));
    const seen = await Promise.all(Object.keys(doing).map((page) => look({ page: `/${page}`, isWhole: true })));
    assert.deepEqual(seen.map(({ title, height }) => [title, height]), seen.map(() => ["Again", 2016]));
  });

  test("a camera that is stuck as a whole ends, and the next picture comes", { skip: process.platform === "win32" && "Nothing there stops a program for a while" }, async (t) => {
    const folder = join(home, "stuck");
    const patience = { start: 40_000, answer: 55_000 };
    const own = openCamera(folder, flags, patience);
    t.after(() => own.close());
    const what = { copy, site: ".", page: "/", width: 800, height: 600 };
    await own.look(what);
    const all = execFileSync("ps", ["-A", "-o", "pid=,args="], { encoding: "utf8" }).split("\n").filter((line) => line.includes(folder) && line.includes("viewer.ts"));
    assert.ok(all.length > 0);
    all.forEach((line) => process.kill(Number.parseInt(line), "SIGSTOP"));
    // Only now, because a real picture can take that long on a slow computer.
    patience.answer = 3000;
    await assert.rejects(own.look(what), /^Error: Pages can't be shown on this computer right now\. The program for that got stuck\.$/);
    patience.answer = 55_000;
    assert.equal((await own.look(what)).title, "Orders of null");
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
