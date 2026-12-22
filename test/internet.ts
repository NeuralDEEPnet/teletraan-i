import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { certify } from "../src/certificate.ts";
import { sources } from "../src/gate.ts";
import { putFiles } from "./setup.ts";

export interface Asked {
  /** The method and the whole address. */
  what: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/**
 * A stand-in for every site that packages come from. It is a proxy that answers by itself. Programs with this
 * environment go through it and trust it.
 */
export async function fakeInternet(t: TestContext, home: string, answers: Record<string, string | Buffer> = {}) {
  const asked: Asked[] = [];
  const { key, certificate, authority } = certify(Object.keys(sources));
  const sites = createSecureServer({ key, cert: certificate + authority }, async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const address = `https://${request.headers.host}${request.url}`;
    asked.push({ what: `${request.method} ${address}`, headers: request.headers, body });
    response.writeHead(address in answers ? 200 : 404, { "set-cookie": "who=me" }).end(answers[address] ?? "not here");
  });
  const proxy = createServer((request, response) => {
    asked.push({ what: `${request.method} ${request.url}`, headers: request.headers, body: "" });
    response.writeHead(404).end();
  });
  proxy.on("connect", ({ url }, socket) => {
    socket.on("error", () => {});
    socket.write("HTTP/1.1 200 OK\r\n\r\n");
    if (!(url!.split(":")[0]! in sources)) asked.push({ what: `CONNECT ${url}`, headers: {}, body: "" });
    sites.emit("connection", socket);
  });
  await new Promise<void>((ready) => proxy.listen(0, "127.0.0.1", ready));
  t.after(() => {
    sites.closeAllConnections();
    proxy.close();
  });
  putFiles(home, { "internet.pem": authority });
  const file = join(home, "internet.pem");
  const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  return { asked, env: { HTTP_PROXY: url, HTTPS_PROXY: url, NO_PROXY: "127.0.0.1", SSL_CERT_FILE: file, NODE_EXTRA_CA_CERTS: file } };
}
