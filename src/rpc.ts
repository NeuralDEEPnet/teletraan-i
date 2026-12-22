import { createInterface } from "node:readline";
import { endTree, launch } from "./process.ts";

export interface Request {
  id: number | string;
  method: string;
  params?: any;
}

export interface Peer {
  pid: number | undefined;
  call(method: string, params: unknown): Promise<any>;
  notify(method: string, params?: unknown): void;
  /** Settles with the reason once the program has ended. */
  ended: Promise<string>;
  /** Lets the program finish, then ends it and everything it started. */
  close(): Promise<void>;
}

export interface Handlers {
  /** Answers a request from the program. A thrown error is sent back as one. */
  onRequest?: (request: Request) => Promise<unknown>;
  onNotification?: (method: string, params: any) => void;
}

/** Starts a program and talks JSON-RPC with it, one message a line. */
export function connect([program, ...args]: string[], cwd: string, env: NodeJS.ProcessEnv, { onRequest, onNotification }: Handlers = {}): Peer {
  const child = launch(program!, args, cwd, env);
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  let lastId = 0;
  let errors = "";
  const send = (message: object) => {
    if (child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  };

  const answer = async (request: Request) => {
    try {
      if (!onRequest) throw new Error(`Unsupported request: ${request.method}`);
      send({ id: request.id, result: await onRequest(request) });
    } catch (error) {
      send({ id: request.id, error: { code: -32601, message: (error as Error).message } });
    }
  };

  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method && message.id !== undefined) return void answer(message);
    if (message.method) return onNotification?.(message.method, message.params);
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) call?.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
    else call?.resolve(message.result);
  });
  child.stderr.on("data", (chunk) => (errors = (errors + chunk).slice(-2000)));
  child.stdin.on("error", () => {});

  const ended = new Promise<string>((resolve) => {
    child.on("error", (error) => resolve(error.message));
    child.on("exit", () => resolve(errors.trim() || "It ended early."));
  });
  void ended.then((reason) => waiting.forEach(({ reject }) => reject(new Error(reason))));

  return {
    pid: child.pid,
    call: (method, params) =>
      new Promise((resolve, reject) => {
        waiting.set(++lastId, { resolve, reject });
        send({ id: lastId, method, params });
      }),
    notify: (method, params) => send({ method, params }),
    ended,
    async close() {
      child.stdin.end();
      await endTree(child);
    },
  };
}
