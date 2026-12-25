import { createHash, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { Socket } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Desk } from "../app/desk.ts";
import { certify } from "../certificate.ts";
import { describe } from "../console.ts";

// Lets the person's phone watch the agents and answer them. It is off until they turn it on, answers only addresses of
// their own networks, and only to a phone that read the code on this screen. The phone can't send commands: it can
// look, say something, approve or refuse one request, and stop agents.

/** Keeps a secret with the help of the system's keychain. */
export interface Vault {
  lock(text: string): string | undefined;
  unlock(locked: string): string;
}

export interface PhoneOptions {
  /** Where it keeps who is paired, and what phones did. */
  folder: string;
  vault: Vault;
  /** The projects that are open. */
  desks(): Desk[];
  port?: number;
  /** The addresses that go into the code. By default, those of this computer in private networks. */
  addresses?(): string[];
}

export interface Phone {
  /** What the QR code holds. It pairs one phone, and then it is used up. */
  pairing(): string;
  addresses(): string[];
  paired(): number;
  forgetAll(): void;
  close(): Promise<void>;
}

/** Home and office networks, this computer itself, and the range that Tailscale uses. */
export const isPrivate = (address: string): boolean =>
  /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(address.replace(/^::ffff:/, ""));

const ownAddresses = (): string[] =>
  Object.entries(networkInterfaces())
    // These lead to containers and virtual machines on this computer, where no phone is.
    .filter(([name]) => !/^(docker|br-|veth|virbr|vmnet|vboxnet|vEthernet)/i.test(name))
    .flatMap(([, list = []]) => list.filter(({ family, internal, address }) => family === "IPv4" && !internal && isPrivate(address)).map(({ address }) => address));

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
const short = (text: string) => hash(text).slice(0, 16);

/** How long a code on the screen can be used. */
const codeLasts = 5 * 60_000;

interface Kept {
  key: string;
  certificate: string;
  /** Only hashes of what the phones hold, so reading this file lets nobody in. */
  phones: { token: string; name: string; since: number }[];
}

export async function openPhone({ folder, vault, desks, port = 47815, addresses = ownAddresses }: PhoneOptions): Promise<Phone> {
  const file = join(folder, "phones.json");
  let kept: Kept;
  try {
    const stored = JSON.parse(readFileSync(file, "utf8"));
    kept = { ...stored, key: vault.unlock(stored.key) };
  } catch {
    const { key, certificate } = certify(["teletraan-phone"]);
    kept = { key, certificate, phones: [] };
  }
  const keep = () => {
    const key = vault.lock(kept.key);
    // Without a keychain, nothing is written down, and phones pair again after a restart.
    if (key !== undefined) writeFileSync(file, JSON.stringify({ ...kept, key }), { mode: 0o600 });
  };
  keep();
  const note = (what: object) => appendFileSync(join(folder, "phone.jsonl"), `${JSON.stringify({ at: Date.now(), ...what })}\n`, { mode: 0o600 });

  const fingerprint = new X509Certificate(kept.certificate).fingerprint256.replaceAll(":", "").toLowerCase();
  /** Numbers of requests start again with the app. So an old screen on a phone must not fit a new request. */
  const run = randomBytes(16).toString("hex");
  let code: { text: string; until: number } | undefined;

  const projectId = (desk: Desk) => short(desk.view().project.path);
  const keyOf = (project: string, { number, agent, detail, cwd }: { number: number; agent: string; detail: string; cwd: string }) =>
    short(JSON.stringify([run, project, number, agent, detail, cwd]));

  const state = () => ({
    computer: hostname(),
    projects: desks().map((desk) => {
      const { project, agents, requests } = desk.view();
      const id = projectId(desk);
      return {
        id,
        name: project.name,
        agents: agents.map(({ id, name, provider, task, standing, message, files, coordinates }) => ({
          id, name, provider, task, standing, message, files, coordinates,
          did: desk.trail.filter((entry) => entry.agent === id).slice(-8).map(describe),
        })),
        requests: requests.map((request) => ({
          key: keyOf(id, request), number: request.number, agent: agents.find(({ id }) => id === request.agent)?.name ?? "An agent",
          detail: request.detail, cwd: request.cwd, reason: request.reason, risks: request.risks,
        })),
      };
    }),
  });

  const deskOf = (id: unknown): Desk => {
    const desk = desks().find((desk) => projectId(desk) === id);
    if (!desk) throw new Problem("That project is not open on the computer any more.");
    return desk;
  };
  const agentOf = (desk: Desk, id: unknown) => {
    const agent = desk.view().agents.find((agent) => agent.id === id);
    if (!agent) throw new Problem("That agent is not there any more.");
    return agent;
  };

  /** Everything that a paired phone can ask for. */
  const calls: Record<string, (body: Record<string, unknown>) => unknown> = {
    state,
    async changes({ project, agent }) {
      const desk = deskOf(project);
      return desk.calls.changes(agentOf(desk, agent).id);
    },
    async diff({ project, agent, file }) {
      const desk = deskOf(project);
      return { text: (await desk.calls.diff(agentOf(desk, agent).id, String(file))).slice(0, 100_000) };
    },
    async answer({ project, key, allow, sure }) {
      const desk = deskOf(project);
      const request = desk.view().requests.find((request) => keyOf(String(project), request) === key);
      if (!request) throw new Problem("That request is gone. Somebody else answered it, or its agent stopped.");
      // What can't be undone takes a second yes, as at the desk.
      if (allow === true && request.risks.length > 0 && sure !== true) return { sure: `This ${request.risks.join(" and ")}. Allow it anyway?` };
      note({ did: allow === true ? "approve" : "refuse", project: desk.view().project.path, request: request.detail });
      const words = allow === true ? ["approve", String(request.number), ...(sure === true ? ["--yes"] : [])] : ["refuse", String(request.number), "Refused from the phone"];
      return { said: await desk.calls.run(words) };
    },
    async say({ project, agent, text }) {
      const desk = deskOf(project);
      if (typeof text !== "string" || !text.trim()) throw new Problem("Write something first.");
      // Always a message, never a command, even if it starts with a slash.
      const to = agent === undefined ? undefined : agentOf(desk, agent).name;
      note({ did: "say", project: desk.view().project.path, to, text });
      return { said: await desk.calls.say(text.trim(), to ? { to } : undefined) };
    },
    async stop({ project, agent }) {
      const desk = deskOf(project);
      const name = agent === undefined ? "all" : agentOf(desk, agent).name;
      note({ did: "stop", project: desk.view().project.path, who: name });
      return { said: await desk.calls.run(["stop", name]) };
    },
  };

  /** Stops every agent in every project. It needs no look at the screen first. */
  calls.stopEverything = async () => {
    note({ did: "stop everything" });
    await Promise.all(desks().map((desk) => desk.calls.run(["stop", "all"])));
    return {};
  };

  const pair = ({ code: given, name }: Record<string, unknown>) => {
    if (!code || Date.now() > code.until || typeof given !== "string" || !same(given, code.text)) throw new Problem("That code is used up. Show a new one on the computer.", 401);
    code = undefined;
    const token = randomBytes(32).toString("base64url");
    kept.phones.push({ token: hash(token), name: String(name ?? "Phone").slice(0, 60), since: Date.now() });
    keep();
    note({ did: "pair", name });
    return { token, computer: hostname() };
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const answer = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
    try {
      const name = (request.url ?? "").slice(1);
      if (request.method !== "POST") return void answer(405, {});
      const token = /^Bearer ([\w-]{43})$/.exec(request.headers.authorization ?? "")?.[1];
      const isKnown = token !== undefined && kept.phones.some((phone) => phone.token === hash(token));
      // Nobody else gets to send more than a code.
      if (name !== "pair" && !isKnown) return void answer(401, { problem: "This phone is not paired with this computer any more." });
      let text = "";
      for await (const chunk of request.setEncoding("utf8")) {
        text += chunk;
        if (text.length > (isKnown ? 64_000 : 1000)) return void answer(413, {});
      }
      const call = name === "pair" ? pair : Object.hasOwn(calls, name) ? calls[name]! : undefined;
      if (!call) return void answer(404, {});
      answer(200, await call(Object(JSON.parse(text || "{}"))));
    } catch (error) {
      answer(error instanceof Problem ? error.status : 500, { problem: error instanceof Error ? error.message : String(error) });
    }
  }

  const server = createServer({ key: kept.key, cert: kept.certificate, minVersion: "TLSv1.3" }, (request, response) => void handle(request, response));
  // Before anything else is said, even the certificate.
  server.prependListener("connection", (socket: Socket) => isPrivate(socket.remoteAddress ?? "") || socket.destroy());
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "0.0.0.0", resolve));
  const { port: at } = server.address() as { port: number };

  return {
    pairing() {
      code = { text: randomBytes(16).toString("base64url"), until: Date.now() + codeLasts };
      return JSON.stringify({ teletraan: 1, hosts: addresses(), port: at, print: fingerprint, code: code.text });
    },
    addresses,
    paired: () => kept.phones.length,
    forgetAll() {
      kept.phones = [];
      code = undefined;
      keep();
      note({ did: "forget all phones" });
    },
    close: () => new Promise((resolve) => (server.close(() => resolve()), server.closeAllConnections())),
  };
}

/** Something to tell the person on the phone. */
class Problem extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}
