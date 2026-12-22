import { spawn } from "node:child_process";
import { connect as openSession, createServer as takeSessions, type ServerHttp2Stream } from "node:http2";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { Duplex, type Readable } from "node:stream";

// A way out of a container without any network, which leads to our gate and nowhere else. It goes through the standard
// input and output of the program that starts the container, and carries HTTP/2. This program runs at both ends:
//
//   node tunnel.ts outside <port of the gate> <program> <its arguments>
//   node tunnel.ts inside <program> <its arguments>
//
// The inner end is the proxy of the command that it starts, and what the command prints takes the same way.

/** Many downloads at the same time, with up to 1 MB on the way for each. */
const room = { settings: { initialWindowSize: 2 ** 20 }, maxSessionMemory: 1024 };

function toGate(stream: ServerHttp2Stream, port: number): void {
  const socket = connect(port, "127.0.0.1", () => {
    stream.respond();
    stream.pipe(socket).pipe(stream);
  });
  socket.on("error", () => stream.close());
  stream.on("error", () => {}).on("close", () => socket.destroy());
}

function print(stream: ServerHttp2Stream, output: NodeJS.WritableStream): void {
  stream.pipe(output, { end: false });
  // The answer tells the inner end that everything is out.
  stream.on("error", () => {}).on("end", () => stream.closed || stream.respond({}, { endStream: true }));
}

function outside(port: number, program: string, args: string[]): void {
  const child = spawn(program, args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  child.on("close", (code) => (process.exitCode = code ?? 1));
  const end = takeSessions(room).on("sessionError", () => {});
  // Whatever a program inside asks for, there is no other place than these.
  end.on("stream", (stream, { ":method": method, ":path": path }) =>
    method === "CONNECT" ? toGate(stream, port) : print(stream, path === "/errors" ? process.stderr : process.stdout));
  end.emit("connection", Duplex.from({ readable: child.stdout, writable: child.stdin }));
}

function inside(program: string, args: string[]): void {
  const wayOut = Duplex.from({ readable: process.stdin, writable: process.stdout }) as Socket;
  const session = openSession("http://outside", { ...room, createConnection: () => wayOut });
  session.on("error", () => {}).on("close", () => process.exit(1));
  const send = (output: Readable, path: string) => new Promise<void>((resolve) => output.pipe(session.request({ ":method": "POST", ":path": path }).on("close", resolve).resume()));

  const proxy = createServer({ allowHalfOpen: true }, (socket) => {
    const stream = session.request({ ":method": "CONNECT", ":authority": "gate" });
    socket.on("error", () => {}).on("close", () => stream.close());
    stream.on("error", () => {}).on("close", () => socket.destroy());
    socket.pipe(stream).pipe(socket);
  });
  proxy.listen(0, "127.0.0.1", () => {
    const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const env = { ...process.env, HTTP_PROXY: address, HTTPS_PROXY: address, NO_PROXY: "localhost,127.0.0.1,::1" };
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env });
    const printed = Promise.all([send(child.stdout, "/output"), send(child.stderr, "/errors")]);
    child.on("exit", (code) => {
      const end = () => process.exit(code ?? 1);
      void printed.then(end);
      // Something that the command left running can still hold these open. It ends with the container.
      setTimeout(end, 2000);
    });
  });
}

const [side, ...rest] = process.argv.slice(2);
if (side === "outside") outside(Number(rest[0]), rest[1]!, rest.slice(2));
else inside(rest[0]!, rest.slice(1));
