import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";

// Gets big files that the app itself needs, and takes nothing but what we know.

/** A file on the internet that we know by its checksum. So nobody can hand us another one. */
export interface Parcel {
  /** Where it goes in our folder. */
  file: string;
  from: string;
  bytes: number;
  sha256: string;
}

export interface Way {
  get: (url: string, options: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
  /** Hears how much more is here. Less than zero when something has to come again. */
  onBytes: (more: number) => void;
  signal: AbortSignal;
  /** How long to wait after a connection that failed, and for one that says nothing, in milliseconds. */
  pause?: number;
  patience?: number;
}

const sizeOf = (file: string): Promise<number> => stat(file).then(({ size }) => size, () => 0);

/** Gets a file. One that was cut off goes on where it stopped, also after a restart. */
export async function getParcel(parcel: Parcel, folder: string, way: Way): Promise<void> {
  const { file, from, bytes, sha256 } = parcel;
  const { onBytes, signal, pause = 1000 } = way;
  const whole = join(folder, file);
  // One that is here already can have been damaged since.
  if ((await sizeOf(whole)) === bytes && (await checksumOf(whole)) === sha256) return onBytes(bytes);
  const part = `${whole}.part`;
  await mkdir(dirname(whole), { recursive: true });
  if ((await sizeOf(part)) > bytes) await rm(part);
  onBytes(await sizeOf(part));
  for (let tries = 0; (await sizeOf(part)) < bytes; tries++) {
    const before = await sizeOf(part);
    try {
      await getRest(parcel, part, way);
    } catch (error) {
      signal.throwIfAborted();
      // As long as something arrives each time, it is worth going on.
      if ((await sizeOf(part)) > before) tries = 0;
      if (tries >= 4) throw new Error(`${new URL(from).host} can't be reached (${error instanceof Error ? error.message : error}).`);
      await sleep(pause * 2 ** tries, undefined, { signal });
    }
  }
  if ((await checksumOf(part)) !== sha256) {
    await rm(part);
    onBytes(-bytes);
    throw new Error(`What came from ${new URL(from).host} is not the file that Teletraan I knows, so it is deleted.`);
  }
  await rename(part, whole);
}

/** Gets what is missing of a file. */
async function getRest({ from, bytes }: Parcel, part: string, { get, onBytes, signal, patience = 30_000 }: Way): Promise<void> {
  const have = await sizeOf(part);
  const silence = new AbortController();
  const late = setTimeout(() => silence.abort(new Error("it stopped answering")), patience);
  try {
    const answer = await get(from, { headers: have > 0 ? { range: `bytes=${have}-` } : {}, signal: AbortSignal.any([signal, silence.signal]) });
    if (!answer.ok || !answer.body) throw new Error(`it answered ${answer.status}`);
    // Some servers can only begin at the start.
    const isRest = answer.status === 206;
    if (!isRest) onBytes(-have);
    let size = isRest ? have : 0;
    const to = await open(part, isRest ? "a" : "w");
    try {
      for await (const piece of answer.body) {
        late.refresh();
        size += piece.length;
        if (size > bytes) throw new Error("it sent too much");
        await to.write(piece);
        onBytes(piece.length);
      }
    } finally {
      await to.close();
    }
  } finally {
    clearTimeout(late);
  }
}

async function checksumOf(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file, { highWaterMark: 2 ** 20 }), hash);
  return hash.digest("hex");
}

/** Takes the files out of a package from npm. We know what is in ours: a few files, and all in one folder. */
export async function unpack(archive: string, folder: string): Promise<void> {
  const content = gunzipSync(await readFile(archive));
  await mkdir(folder, { recursive: true });
  for (let at = 0; content[at]; ) {
    const field = (from: number, length: number) => content.toString("latin1", at + from, at + from + length).replace(/\0[^]*/, "");
    const [name, size, kind] = [field(0, 100), Number.parseInt(field(124, 12), 8), field(156, 1)];
    const [, file] = name.match(/^package\/([\w-]+(?:\.[\w-]+)*)$/) ?? [];
    if (!file || !/^0?$/.test(kind)) throw new Error(`There is something odd in ${archive}: ${name}`);
    await writeFile(join(folder, file), content.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
}
