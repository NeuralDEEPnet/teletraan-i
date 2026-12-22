import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Agent, createServer as createSecureServer, request as ask, type AgentOptions } from "node:https";
import type { AddressInfo } from "node:net";
import { createSecureContext, getCACertificates } from "node:tls";
import { certify } from "./certificate.ts";

// Go's servers pass a question about a package on to its own website, which could belong to an attacker. So only
// packages from places that everyone uses are open.
const goPackages = ["github.com", "golang.org", "google.golang.org", "gopkg.in", "go.uber.org", "k8s.io", "sigs.k8s.io", "cloud.google.com"];
const goSums = ["/supported", "/latest", "/tile/", ...goPackages.map((place) => `/lookup/${place}/`)];

/**
 * Where packages come from, and how the addresses begin that are open there. A star stands for one part of an address.
 * All of these give out what is public, and nobody but their owners can see what was asked for.
 */
export const sources: Record<string, string[]> = {
  "registry.npmjs.org": ["/"],
  "registry.yarnpkg.com": ["/"],
  "repo.yarnpkg.com": ["/"],
  "nodejs.org": ["/dist/", "/download/"],
  "pypi.org": ["/simple/", "/pypi/"],
  "files.pythonhosted.org": ["/packages/"],
  "index.crates.io": ["/"],
  "static.crates.io": ["/crates/"],
  "rubygems.org": ["/"],
  "index.rubygems.org": ["/"],
  "proxy.golang.org": [...goPackages.map((place) => `/${place}/`), ...goSums.map((path) => `/sumdb/sum.golang.org${path}`)],
  "sum.golang.org": goSums,
  "github.com": ["/*/*/releases/download/"],
  "release-assets.githubusercontent.com": ["/"],
  // What some common tools fetch while they install or build: Next.js, Prisma and Puppeteer.
  "fonts.googleapis.com": ["/css"],
  "fonts.gstatic.com": ["/s/"],
  "binaries.prisma.sh": ["/all_commits/"],
  "storage.googleapis.com": ["/chrome-for-testing-public/"],
};
/** Only here does an address hold more than a path: a signature, or the name of a font. */
const withQuery = ["release-assets.githubusercontent.com", "fonts.googleapis.com"];

const open = new Map(Object.entries(sources).map(([host, starts]) =>
  [host, new RegExp(`^(${starts.map((start) => start.replaceAll(".", "\\.").replaceAll("*", "[^/]+")).join("|")})`)]));

// Some servers follow dots in an address, which could lead out of the open part.
const dots = /(^|\/|\\|%2f|%5c)(\.|%2e){1,2}(\/|\\|%2f|%5c|$)|%25/i;

const refusal = "Teletraan I's sandbox only lets downloads from public package registries through. For anything else, ask to run the command outside the sandbox.";

/** Whether this only fetches something public. */
function isDownload({ method, headers, url = "" }: IncomingMessage, host: string): boolean {
  const [path, query] = url.split("?") as [string, string?];
  return (method === "GET" || method === "HEAD") && !headers["content-length"] && !headers["transfer-encoding"]
    && (query === undefined || withQuery.includes(host)) && !dots.test(path) && !!open.get(host)?.test(path);
}

const refuse = (response: ServerResponse) => response.writeHead(403, { "content-type": "text/plain", connection: "close" }).end(`${refusal}\n`);

/** Says what is wanted, and nothing about who asks. PyPI, for example, publishes what a program says about itself. */
const wanted = ["accept", "accept-encoding", "range", "if-none-match", "if-modified-since", "if-range"];
/** Google chooses the format of a font by the browser. This is the one that Next.js says it is. */
const nameFor = (host: string) =>
  host === "fonts.googleapis.com" ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/104.0.0.0 Safari/537.36" : "teletraan-i";

/** What only concerns one connection, or could tell one agent from another. */
const kept = ["connection", "keep-alive", "transfer-encoding", "set-cookie"];

export interface Gate {
  port: number;
  /** The certificate authorities that programs behind the gate should trust, as PEM. */
  authorities: string;
}

export interface GateOptions {
  /** The person's own settings: a proxy that this computer has to use, and more authorities. */
  env?: NodeJS.ProcessEnv;
}

/** Settings with a file of certificate authorities in them. Between them, they reach most programs. */
export const trustNames = ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "CURL_CA_BUNDLE", "REQUESTS_CA_BUNDLE", "PIP_CERT", "CARGO_HTTP_CAINFO", "GIT_SSL_CAINFO"];

/**
 * Settings for Go. On Windows, it only trusts what the system trusts, and that is not our gate. So it asks us without
 * encryption, which never leaves this computer. The gate itself always fetches with encryption.
 */
export const plainlyForGo = ({ GOPROXY = "", GOSUMDB }: NodeJS.ProcessEnv) => ({
  GOPROXY: GOPROXY.replace("https://proxy.golang.org", "http://proxy.golang.org"),
  GOSUMDB: GOSUMDB ?? "sum.golang.org http://sum.golang.org",
});
const plainGo = /^http:\/\/((?:proxy|sum)\.golang\.org)(\/.*)$/;

/** A proxy on this computer that sandboxed commands can use. It fetches packages, and lets nothing out. */
export async function openGate({ env = process.env }: GateOptions = {}): Promise<Gate> {
  const { key, certificate, authority } = certify(Object.keys(sources));
  const own = [...new Set(trustNames.flatMap((name) => env[name] ?? []))].flatMap((file) => (existsSync(file) ? readFileSync(file, "utf8") : []));
  const usual = [...new Set([...getCACertificates("default"), ...getCACertificates("system"), ...own])];
  // Node 22.21 and later can go through a proxy.
  const agent = new Agent({ keepAlive: true, maxSockets: 24, secureContext: createSecureContext({ ca: usual }), proxyEnv: env } as AgentOptions);

  const fetchPackage = (request: IncomingMessage, response: ServerResponse) => {
    const host = request.headers.host?.replace(/:443$/, "").toLowerCase() ?? "";
    if (!isDownload(request, host)) return refuse(response);
    const headers = Object.fromEntries(wanted.flatMap((name) => (request.headers[name] ? [[name, request.headers[name]]] : [])));
    const upstream = ask({ agent, host, path: request.url, method: request.method, headers: { ...headers, "user-agent": nameFor(host) } }, (answer) => {
      response.writeHead(answer.statusCode!, Object.fromEntries(Object.entries(answer.headers).filter(([name]) => !kept.includes(name))));
      answer.pipe(response);
    });
    upstream.on("error", (error) => (response.headersSent ? response.destroy() : response.writeHead(502).end(`${host} can't be reached: ${error.message}\n`)));
    response.on("close", () => upstream.destroy());
    upstream.end();
  };
  const inside = createSecureServer({ key, cert: certificate + authority }, fetchPackage);
  const door = createServer((request, response) => {
    const [, host, path] = plainGo.exec(request.url!) ?? [];
    if (!path) return refuse(response);
    request.headers.host = host;
    request.url = path;
    fetchPackage(request, response);
  });
  door.on("connect", ({ url = "" }, socket, head) => {
    socket.on("error", () => {});
    if (!url.endsWith(":443") || !open.has(url.slice(0, -4).toLowerCase())) return socket.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${refusal}\n`);
    socket.write("HTTP/1.1 200 OK\r\n\r\n");
    if (head.length > 0) socket.unshift(head);
    inside.emit("connection", socket);
  });
  await new Promise<void>((resolve, reject) => door.once("error", reject).listen(0, "127.0.0.1", resolve));
  // It doesn't keep us running.
  door.unref();
  return { port: (door.address() as AddressInfo).port, authorities: [...usual, authority].join("\n") };
}
