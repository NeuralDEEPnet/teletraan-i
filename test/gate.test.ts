import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { request as askPlainly } from "node:http";
import { Agent, request as ask, type AgentOptions, type RequestOptions } from "node:https";
import { test, type TestContext } from "node:test";
import { certify } from "../src/certificate.ts";
import { openGate } from "../src/gate.ts";
import { fakeInternet } from "./internet.ts";
import { setup } from "./setup.ts";

const oil = "https://registry.npmjs.org/lantern-oil";

async function open(t: TestContext) {
  const { home } = setup(t);
  const internet = await fakeInternet(t, home, { [oil]: "a package", "https://fonts.googleapis.com/css2?family=Lamp": "a font" });
  const gate = await openGate({ env: internet.env });
  const agent = new Agent({ ca: gate.authorities, proxyEnv: { HTTPS_PROXY: `http://127.0.0.1:${gate.port}` } } as AgentOptions);
  /** Asks through the gate, as a program in the sandbox does. Gives back the status, or what went wrong. */
  const send = (address: string, options: RequestOptions = {}, body?: string) =>
    new Promise<{ status: string; text: string; cookie?: string[] }>((resolve) => {
      const { hostname, port } = new URL(address);
      // As it was written, because a URL object would already follow the dots.
      const path = address.slice(address.indexOf("/", "https://".length));
      const request = ask({ agent, hostname, port, path, ...options }, async (response) => {
        let text = "";
        for await (const part of response) text += part;
        resolve({ status: String(response.statusCode), text, cookie: response.headers["set-cookie"] });
      });
      request.on("error", (error) => resolve({ status: error.message, text: "" }));
      request.end(body);
    });
  return { gate, send, asked: internet.asked };
}

test("the certificate is for these sites, and no others", () => {
  const made = certify(["registry.npmjs.org", "pypi.org"]);
  const [site, authority] = [new X509Certificate(made.certificate), new X509Certificate(made.authority)];
  assert.ok(site.checkIssued(authority) && site.verify(authority.publicKey));
  assert.ok(authority.ca && !site.ca);
  assert.equal(site.checkHost("pypi.org"), "pypi.org");
  assert.equal(site.checkHost("example.com"), undefined);
  assert.ok(site.validFromDate < new Date() && site.validToDate > new Date(Date.now() + 86_400_000));
  assert.notEqual(certify(["pypi.org"]).authority, made.authority, "each start has an authority of its own");
});

test("a download goes through, without a word about who asks", async (t) => {
  const { send, asked } = await open(t);
  const headers = { "user-agent": "npm/11 my secret", authorization: "Bearer theirs", cookie: "a=secret", referer: "https://secret.example", "x-note": "secret", accept: "application/json" };
  assert.deepEqual(await send(oil, { headers }), { status: "200", text: "a package", cookie: undefined });
  assert.equal((await send(oil, { method: "HEAD" })).status, "200");
  assert.equal((await send(`${oil}-2`)).status, "404", "what the site says is passed on");
  const [first] = asked;
  assert.deepEqual(first!.headers, { accept: "application/json", "user-agent": "teletraan-i", host: "registry.npmjs.org", connection: "keep-alive" });
});

test("a font may be asked for by its name", async (t) => {
  const { send, asked } = await open(t);
  assert.equal((await send("https://fonts.googleapis.com/css2?family=Lamp", { headers: { "user-agent": "my secret" } })).text, "a font");
  assert.match(asked[0]!.headers["user-agent"] as string, /^Mozilla/);
});

test("a package with a slash in its name can be asked for", async (t) => {
  const { send, asked } = await open(t);
  await send("https://registry.npmjs.org/@types%2fnode");
  await send("https://github.com/owner/repo/releases/download/cli%2Fv1.0/file.tar.gz");
  await send("https://proxy.golang.org/github.com/google/uuid/@v/v1.6.0.zip");
  assert.equal(asked.length, 3);
});

/** Asks the gate for this address without encryption. Gives back the status. */
const askPlainlyFor = (port: number, path: string) => new Promise((resolve) => askPlainly({ port, path }, ({ statusCode }) => resolve(statusCode)).end());

test("Go can ask without encryption, and the gate still fetches with it", async (t) => {
  const { gate, asked } = await open(t);
  await askPlainlyFor(gate.port, "http://proxy.golang.org/github.com/google/uuid/@v/v1.6.0.zip");
  await askPlainlyFor(gate.port, "http://sum.golang.org/lookup/github.com/google/uuid@v1.6.0");
  assert.equal(await askPlainlyFor(gate.port, "http://proxy.golang.org/secret.example.com/x/@v/list"), 403);
  assert.deepEqual(asked.map(({ what }) => what), ["GET https://proxy.golang.org/github.com/google/uuid/@v/v1.6.0.zip", "GET https://sum.golang.org/lookup/github.com/google/uuid@v1.6.0"]);
});

test("nothing else gets out", async (t) => {
  const { gate, send, asked } = await open(t);
  const refused: [string, RequestOptions?, string?][] = [
    [oil, { method: "PUT" }, "the code of a project"],
    [oil, { method: "POST" }, "the code of a project"],
    [oil, { method: "DELETE" }],
    [oil, { method: "OPTIONS" }],
    [oil, { headers: { "content-length": 6 } }, "secret"],
    [oil, { headers: { "transfer-encoding": "chunked" } }, "secret"],
    [`${oil}?secret`],
    // Another site than the one that the connection is for.
    [oil, { headers: { host: "example.com" }, servername: "registry.npmjs.org" }],
    ["https://pypi.org/manage/projects/"],
    ["https://pypi.org/simple/../manage/projects/"],
    ["https://pypi.org/simple/%2e%2E/manage/projects/"],
    ["https://pypi.org/simple/..%2fmanage/projects/"],
    ["https://pypi.org/simple/%252e%252e/manage/projects/"],
    ["https://github.com/owner/repo"],
    ["https://github.com/owner/repo/releases/download/../../settings"],
    // Go's server would ask this site.
    ["https://proxy.golang.org/secret.example.com/x/@v/list"],
    ["https://sum.golang.org/lookup/secret.example.com/x@v1.0.0"],
  ];
  for (const [address, options, body] of refused) {
    const { status, text } = await send(address, options, body);
    assert.equal(status, "403", `${options?.method ?? "GET"} ${address}`);
    assert.match(text, /only lets downloads/);
  }
  for (const address of ["https://example.com/", "https://registry.npmjs.org:8443/lantern-oil", "https://127.0.0.1/"]) {
    assert.match((await send(address)).status, /403|tunnel/i, address);
  }
  assert.equal(await askPlainlyFor(gate.port, "http://registry.npmjs.org/lantern-oil"), 403);
  assert.deepEqual(asked, []);
});
