import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { request } from "node:https";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { TLSSocket } from "node:tls";
import { puppet, setup, until, useOwnHome } from "./setup.ts";

// The real project, the real desk and the real server, with a stand-in for the agent.
useOwnHome();
const { providers } = await import("../src/room.ts");
const { openDesk } = await import("../src/app/desk.ts");
const { projectAt } = await import("../src/folder.ts");
const { isPrivate, openPhone } = await import("../src/phone/server.ts");

const vault = { lock: (text: string) => `locked:${Buffer.from(text).toString("base64")}`, unlock: (text: string) => Buffer.from(text.slice(7), "base64").toString() };

const open = async (t: TestContext) => {
  const { provider, runs } = puppet();
  providers.splice(0, providers.length, provider);
  const { repo, home } = setup(t, { "page.txt": "old\n" });
  const desk = openDesk(await projectAt(repo), () => [], { onEntry() {}, onCall() {}, onChange() {} });
  const folder = join(home, "phone");
  mkdirSync(folder, { recursive: true });
  const phone = await openPhone({ folder, vault, desks: () => [desk], port: 0, addresses: () => ["127.0.0.1"] });
  t.after(async () => (await phone.close(), await desk.close()));
  return { phone, desk, runs, folder };
};

/** Asks as a phone does. */
function ask(pairing: string, name: string, body: object = {}, token?: string): Promise<{ status: number; body: any }> {
  const { port, print } = JSON.parse(pairing);
  return new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port, path: `/${name}`, method: "POST", rejectUnauthorized: false, agent: false, headers: token ? { authorization: `Bearer ${token}` } : {} }, async (response) => {
      let text = "";
      for await (const chunk of response) text += chunk;
      resolve({ status: response.statusCode!, body: JSON.parse(text) });
    });
    sent.on("socket", (socket) => socket.once("secureConnect", () => assert.equal(createHash("sha256").update((socket as TLSSocket).getPeerCertificate().raw).digest("hex"), print)));
    sent.on("error", reject).end(JSON.stringify(body));
  });
}

test("only addresses of one's own networks get an answer", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "192.168.1.20", "172.31.0.9", "100.101.102.103", "::ffff:192.168.0.2"]) assert.ok(isPrivate(address), address);
  for (const address of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "193.168.1.1", ""]) assert.ok(!isPrivate(address), address);
});

test("a phone pairs once, and then sees, answers and stops", { timeout: 60_000 }, async (t) => {
  const { phone, desk, runs, folder } = await open(t);
  const code = phone.pairing();
  const { code: secret } = JSON.parse(code);

  assert.equal((await ask(code, "state")).status, 401);
  assert.equal((await ask(code, "state", {}, "x".repeat(43))).status, 401);
  assert.equal((await ask(code, "pair", { code: "wrong" })).status, 401);
  const { body: { token } } = await ask(code, "pair", { code: secret, name: "My phone" });
  assert.equal((await ask(code, "pair", { code: secret })).status, 401, "a code works once");
  assert.equal(phone.paired(), 1);
  assert.ok(!readFileSync(join(folder, "phones.json"), "utf8").includes(token), "only a hash is kept");
  assert.ok(!readFileSync(join(folder, "phones.json"), "utf8").includes("PRIVATE KEY"), "the key is locked");

  await desk.calls.run(["launch", "Fix the page"]);
  await until(() => runs.length === 1);
  const answered = runs[0]!.ask("npm install", "I need the packages");
  const look = async () => (await ask(code, "state", {}, token)).body.projects[0];
  const project = await look();
  assert.equal(project.requests[0].detail, "npm install");
  assert.equal(project.agents[0].standing, "needs you");

  assert.equal((await ask(code, "answer", { project: project.id, key: "0000", allow: true }, token)).status, 409);
  await ask(code, "answer", { project: project.id, key: project.requests[0].key, allow: true }, token);
  assert.deepEqual(await answered, { allow: true });

  const pushes = runs[0]!.ask("git push --force", "To share it");
  const [risky] = (await look()).requests;
  const first = await ask(code, "answer", { project: project.id, key: risky.key, allow: true }, token);
  assert.match(first.body.sure, /Allow it anyway/);
  assert.equal((await look()).requests.length, 1, "nothing is allowed by the first yes");
  await ask(code, "answer", { project: project.id, key: risky.key, allow: false }, token);
  assert.equal((await pushes).allow, false);

  await ask(code, "say", { project: project.id, agent: project.agents[0].id, text: "/stop all" }, token);
  assert.equal((await look()).agents[0].standing, "working", "what a phone says is never a command");
  await ask(code, "stopEverything", {}, token);
  await until(async () => (await look()).agents[0].standing === "stopped");
  assert.ok(existsSync(join(folder, "phone.jsonl")));

  phone.forgetAll();
  assert.equal((await ask(code, "state", {}, token)).status, 401);
});
