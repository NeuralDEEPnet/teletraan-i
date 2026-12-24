import type { NoAnswer } from "./ask.ts";

// When an AI says no, this finds out why, and for how long it should rest. Every service says that in its own way.

export type Verdict =
  /** Used up, or too many at once. `isAll` if it counts for all models of the service. */
  | { kind: "used up"; until: number; isAll: boolean }
  /** Trouble that goes away by itself. */
  | { kind: "trouble" }
  /** More than this model takes at once. */
  | { kind: "too long" }
  /** It doesn't take the key. */
  | { kind: "key" }
  /** This model is not there, or not for this account. */
  | { kind: "gone" }
  /** It didn't understand something in the question. */
  | { kind: "odd" };

/** How long until midnight at some place, because that is when many allowances start again. */
export function midnight(zone: string, now = Date.now()): number {
  const [hour, minute, second] = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(now).split(":").map(Number) as [number, number, number];
  // A minute more, because no two clocks are the same.
  return now + (24 * 3600 - (hour * 3600 + minute * 60 + second) + 60) * 1000;
}

/** Reads times such as "7.66s", "2m59.56s", "1h2m" and "120ms". */
export function lengthOf(text: string): number | undefined {
  const parts = [...text.matchAll(/([\d.]+)\s*(ms|h|m|s)/g)];
  if (parts.length === 0) return undefined;
  return parts.reduce((sum, [, number, unit]) => sum + Number(number) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit as "s"], 0);
}

const longest = 25 * 3_600_000;
/** What the usual headers say about when to come back. */
function comeBack(headers: NoAnswer["headers"], now: number): number | undefined {
  const after = headers["retry-after"];
  if (after) {
    const seconds = Number(after);
    const until = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(after);
    if (until > now) return until;
  }
  const reset = String(headers["x-ratelimit-reset"] ?? "");
  // OpenRouter gives the time itself, in milliseconds.
  const at = Number(reset) > 1e12 ? Number(reset) : Number(reset) > 1e9 ? Number(reset) * 1000 : 0;
  return at > now ? at : undefined;
}

const speaksOfLength = /context[ _](length|size|window)|maximum context|too long|too large|exceeds? the available|longer than the context|request entity|reduce the length/i;

/** Why it said no. `tries` is how often in a row it did, because without a time, each rest is longer than the last. */
export function judge({ status, headers, body, message }: NoAnswer, source: string, tries = 0, now = Date.now()): Verdict {
  const usedUp = (until: number, isAll = false): Verdict => ({ kind: "used up", until: Math.min(until, now + longest), isAll });
  if (status === 401 || (status === 400 && /api[ _]key not valid|API_KEY_INVALID/i.test(body))) return { kind: "key" };
  if (status === 402) return usedUp(midnight("UTC", now), true);
  if (status === 403) return /VERIFICATION_REQUIRED|invalid.{0,20}(key|token)|unauthori[sz]ed/i.test(body) ? { kind: "key" } : { kind: "gone" };
  if (status === 413 || ([400, 422, 500, 502].includes(status) && speaksOfLength.test(message + body))) return { kind: "too long" };
  if (status === 404 || status === 410) return { kind: "gone" };
  if (status === 429) {
    // Cloudflare: 3036 is the end of the day's allowance, and 3040 only means that it is busy.
    if (source === "cloudflare") return /\b3036\b|daily free allocation/.test(body) ? usedUp(midnight("UTC", now), true) : { kind: "trouble" };
    if (source === "google") {
      if (/PerDay/i.test(body)) return usedUp(midnight("America/Los_Angeles", now));
      const wait = lengthOf(/"retryDelay"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? "");
      if (wait) return usedUp(now + wait);
    }
    // One of the services behind OpenRouter can be busy while the person's own allowance is fine.
    const isBehind = source === "openrouter" && /provider_name|upstream/i.test(body) && !/free-models-per/i.test(body);
    // Z.ai says this way that it is busy, and that there is no money for a model.
    if (source === "zai" && /\b1305\b/.test(body)) return { kind: "trouble" };
    if (source === "zai" && /\b1113\b/.test(body)) return { kind: "gone" };
    // Mistral says this way that an account has no allowance at all.
    if (headers["x-ratelimit-limit-req-minute"] === "0") return usedUp(now + longest, true);
    const until = comeBack(headers, now) ?? now + Math.min(60_000 * 2 ** tries, 3_600_000);
    return usedUp(until, source === "openrouter" && !isBehind);
  }
  if (status === 0 || status === 408 || status === 425 || status >= 500) return { kind: "trouble" };
  return { kind: "odd" };
}
