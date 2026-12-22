import { spawn } from "node:child_process";
import { connect as connectSession, createServer as createSessions } from "node:http2";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";

const [side, ...args] = process.argv.slice(2);
if (side === "outside") {
  const [port, ...command] = args;
  const child = spawn(command[0]!, command.slice(1), { stdio: ["pipe", "pipe", "inherit"] });
  const sessions = createSessions({ settings: { initialWindowSize: 1 << 20 } });
  sessions.on("stream", (stream, headers) => {
    stream.on("error", () => {});
    if (headers[":method"] !== "CONNECT") return void (stream.respond({}, { endStream: true }), stream.pipe(headers[":path"] === "/2" ? process.stderr : process.stdout, { end: false }));
    const socket = connect(Number(port), "127.0.0.1", () => { stream.respond(); stream.pipe(socket); socket.pipe(stream); });
    socket.on("error", () => stream.close()); stream.on("close", () => socket.destroy());
  });
  sessions.on("sessionError", () => {});
  sessions.emit("connection", Duplex.from({ readable: child.stdout, writable: child.stdin }));
  child.on("close", (code) => { process.exitCode = code ?? 1; });
} else {
  const session = connectSession("http://outside", { createConnection: () => Duplex.from({ readable: process.stdin, writable: process.stdout }) as Socket, settings: { initialWindowSize: 1 << 20 } });
  session.on("error", () => process.exit(1));
  const door = createServer({ allowHalfOpen: true }, (socket) => {
    const way = session.request({ ":method": "CONNECT", ":authority": "gate:1" });
    socket.on("error", () => {}); way.on("error", () => {});
    socket.pipe(way); way.pipe(socket); way.on("close", () => socket.destroy()); socket.on("close", () => way.close());
  });
  door.listen(0, "127.0.0.1", () => {
    const proxy = `http://127.0.0.1:${(door.address() as AddressInfo).port}`;
    const child = spawn(args[0]!, args.slice(1), { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HTTP_PROXY: proxy, HTTPS_PROXY: proxy, https_proxy: proxy, http_proxy: proxy, NO_PROXY: "localhost,127.0.0.1,::1" } });
    const sent = [child.stdout, child.stderr].map((stream, index) => pipeline(stream, session.request({ ":method": "POST", ":path": `/${index + 1}` })));
    child.on("close", async (code) => { await Promise.allSettled(sent); session.close(() => process.exit(code ?? 1)); });
  });
}
