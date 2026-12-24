import { shortId, type Message, type Part } from "./translate.ts";

// How much an AI can hold, and what is left out for one that can't hold all of a conversation. All of it is a guess,
// because each AI counts in its own way.

/** A picture takes about this much, however large its file is. */
const pictureSize = 1500;
/** About how many tokens something is. Code has more of them for its length than prose, and so do letters that take more than a byte. */
export function sizeOf(value: unknown): number {
  let pictures = 0;
  const text = JSON.stringify(value, (name, inner) => (name === "url" && typeof inner === "string" && inner.startsWith("data:") ? (pictures++, "") : inner));
  return Math.ceil(Buffer.byteLength(text) / 3.4) + pictures * pictureSize;
}

type Picture = Extract<Part, { type: "image_url" }>;
type Answer = Message & { content: string };
const picturesIn = ({ content }: Message): Picture[] => (typeof content === "string" ? [] : content.filter((part) => part.type === "image_url"));
const textIn = (parts: Part[]): Message["content"] => (parts.every((part) => part.type === "text") ? parts.map((part) => (part as { text: string }).text).join("\n\n") : parts);
const withoutPictures = (message: Message): Message => (typeof message.content === "string" ? message : { ...message, content: message.content.filter((part) => part.type === "text") });
/** What a tool said, if that is long. */
const isLong = (message: Message): message is Answer => message.role === "tool" && message.content.length > 600;

/** How much of a conversation Codex keeps when it sums it up: our rules, and what the person said. */
export const givenIn = (messages: Message[]): number => sizeOf(messages.filter(({ role }) => role === "system" || role === "user").map(withoutPictures));

/** What can be left out, by names that stay the same in each question. The newest two of each kind stay, and so does everything that the AI hasn't seen yet. */
function oldOnes(messages: Message[]): { id: string; size: number }[] {
  const lastSaid = messages.findLastIndex(({ role }) => role === "assistant");
  const pictures = messages.flatMap((message, at) => picturesIn(message).map(({ image_url: { url } }) => ({ at, id: shortId(url), size: pictureSize - 30 })));
  const answers = messages.flatMap((message, at) => (isLong(message) ? { at, id: message.tool_call_id!, size: sizeOf(message.content) - 80 } : []));
  return [pictures, answers].flatMap((all) => all.slice(0, -2).filter(({ at }) => at < lastSaid));
}
const without = (messages: Message[], leftOut: Set<string>): Message[] => messages.map((message) => {
  // Half of a letter at the end would spoil the whole question.
  if (isLong(message)) return leftOut.has(message.tool_call_id!) ? { ...message, content: `${message.content.slice(0, 200)}\n(The rest was left out, because it is long ago. Do it again if you need it.)`.toWellFormed() } : message;
  if (!picturesIn(message).some(({ image_url: { url } }) => leftOut.has(shortId(url)))) return message;
  return { ...message, content: textIn((message.content as Part[]).map((part) => (part.type === "image_url" && leftOut.has(shortId(part.image_url.url)) ? { type: "text", text: "(It was left out, because it is long ago. Look again if you need it.)" } : part))) };
});

/**
 * How much a conversation takes at least, once everything is left out that can be. The newest answers of tools count up to
 * `most` together, because their middle can go too. Otherwise, an AI with little room would sum up after each file that it reads.
 */
export function leastOf(messages: Message[], most: number): number {
  const rest = without(messages, new Set(oldOnes(messages).map(({ id }) => id)));
  const newest = rest.filter(isLong).reduce((sum, { content }) => sum + sizeOf(content), 0);
  return sizeOf(rest) - Math.max(0, newest - most);
}

/** How much each of these may take at most, so that all fit. Small ones leave more for the others. */
function shareOf(sizes: number[], room: number): number {
  let [left, count] = [room, sizes.length];
  for (const size of sizes.toSorted((a, b) => a - b)) {
    if (size * count > left) return left / count;
    [left, count] = [left - size, count - 1];
  }
  return Infinity;
}
/** Cuts out the middle of a text until it takes no more than this. */
function cutTo(text: string, most: number): string {
  let [result, kept] = [text, text.length];
  // Letters don't all take the same, so the first try can be too long.
  for (let size = sizeOf(text); size > most && kept > 0; size = sizeOf(result)) {
    kept = Math.floor(kept * Math.min(0.95, most / size));
    result = `${text.slice(0, Math.ceil(kept * 0.6))}\n(The middle was left out, because all of it doesn't fit. Read it in smaller parts.)\n${text.slice(text.length - Math.floor(kept * 0.4))}`.toWellFormed();
  }
  return result;
}

/** Leaves out old pictures and long old answers of tools until the rest fits, and then the middle of the new ones. Undefined if that is not enough. */
export function shorten(messages: Message[], room: number, leftOut: Set<string>): Message[] | undefined {
  let size = sizeOf(without(messages, leftOut));
  if (size > room) {
    // More than needed, so that it takes a while until this has to happen again.
    for (const old of oldOnes(messages).filter(({ id }) => !leftOut.has(id))) {
      if (size < room * 0.6) break;
      leftOut.add(old.id);
      size -= old.size;
    }
  }
  const result = without(messages, leftOut);
  size = sizeOf(result);
  if (size <= room) return result;
  const sizes = result.filter(isLong).map(({ content }) => sizeOf(content));
  const most = shareOf(sizes, room - (size - sizes.reduce((sum, one) => sum + one, 0)) - 2 * sizes.length);
  // Less than this says nothing.
  if (sizes.length === 0 || most < 300) return undefined;
  const cut = result.map((message) => (isLong(message) ? { ...message, content: cutTo(message.content, most) } : message));
  return sizeOf(cut) <= room ? cut : undefined;
}
