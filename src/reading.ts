import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { findName, namesOf, placeIn } from "./folder.ts";
import { searchIn } from "./git.ts";
import { isInside, readInside, realTarget } from "./reach.ts";
import type { HostTool } from "./types.ts";

/** The most that one answer holds. A model can't take in more at once. */
const most = { letters: 30_000, inLine: 300, found: 200 };

const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length)} ... (${text.length - length} more letters)` : text);

/** Some lines of a text, and which ones these are if that is not all of it. */
function linesOf(text: string, from: number, count: number): string {
  const lines = text.split("\n");
  // Nothing comes after the last line end.
  if (lines.at(-1) === "") lines.pop();
  if (from === 1 && lines.length <= count && text.length <= most.letters) return text || "(This file is empty.)";
  if (from > lines.length) return `(There is no line ${from}. The last one is ${lines.length}.)`;
  const shown: string[] = [];
  let letters = 0;
  for (const line of lines.slice(from - 1, from - 1 + count)) {
    letters += line.length + 1;
    if (letters > most.letters && shown.length > 0) break;
    shown.push(cut(line, most.letters));
  }
  const last = from + shown.length - 1;
  return `${shown.join("\n")}\n\n(Lines ${from} to ${last} of ${lines.length}.${last < lines.length ? ` Go on from line ${last + 1}.` : ""})`;
}

interface Search {
  text: string;
  place: string;
  regex: boolean;
  any_case: boolean;
}

/** The lines that hold a text, as "file:line: text". */
async function find(copy: string, { text, place: given, regex, any_case: anyCase }: Search): Promise<string> {
  const place = placeIn(copy, given);
  if (!existsSync(join(copy, place))) throw new Error(`There is no ${given} in your copy.`);
  const look = (withIgnored: boolean, kind = regex ? "-P" : "-F"): ReturnType<typeof searchIn> =>
    searchIn(copy, [withIgnored ? "--no-exclude-standard" : "--exclude-standard", "-I", "-n", "-z", "--no-column", "--no-color", ...(anyCase ? ["-i"] : []), kind, "-e", text, "--", `:(literal)${place}`]).catch((error: Error) => {
      // The Git that comes with a Mac only knows an older kind of regular expressions.
      if (kind === "-P" && /PCRE|Perl-compatible/.test(error.message)) return look(withIgnored, "-E");
      throw error;
    });
  let found = await look(false);
  // Whoever names a place that a .gitignore names, such as node_modules, wants to look in there.
  if (found.text === "" && place !== ".") found = await look(true);

  const top = realTarget(copy);
  const known = new Map<string, boolean>();
  // On Windows, Git goes through some links between folders.
  const isHere = (file: string) => {
    if (!known.has(file)) known.set(file, isInside(top, realTarget(join(copy, file))));
    return known.get(file)!;
  };
  const shown: string[] = [];
  let [letters, isAll] = [0, found.isAll];
  for (const [, file, line, what] of found.text.matchAll(/^([^\0\n]+)\0(\d+)\0(.*)$/gm)) {
    if (!isHere(file!)) continue;
    const row = `${file}:${line}: ${cut(what!.trimEnd(), most.inLine)}`;
    letters += row.length + 1;
    if (shown.length === most.found || letters > most.letters) {
      isAll = false;
      break;
    }
    shown.push(row);
  }
  if (shown.length === 0) return `Nothing in ${place === "." ? "your copy" : place} has that text${isAll ? "" : ", as far as I looked"}.`;
  return [...shown, ...(isAll ? [] : ["(There is more. Search for something rarer, or in one folder.)"])].join("\n");
}

/**
 * For an agent whose every command asks the person, and that has no other way to look at files. Without these, it would
 * ask dozens of times before it does anything. They show what is in its copy, and nothing else.
 */
export const readingTools = (copy: string, note: (tool: string, detail: string) => void): HostTool[] => [
  {
    name: "read_file",
    description: "Shows a text file in your copy. This needs no approval, unlike a command.",
    input: {
      path: z.string().describe('Such as "src/main.ts"'),
      from: z.int().min(1).default(1).describe("The first line to show"),
      lines: z.int().min(1).max(2000).default(500).describe("How many lines to show"),
    },
    async run({ path, from, lines }) {
      note("read", from === 1 ? path : `${path}, from line ${from}`);
      const text = readInside(copy, path);
      if (text === undefined) throw new Error(`There is no file ${path} in your copy that this can show. It shows files of up to 5 MB. See what is there with list_files.`);
      if (text.includes("\0")) throw new Error(`${path} is no plain text.`);
      return linesOf(text, from, lines);
    },
  },
  {
    name: "list_files",
    description: "Shows what is in a folder of your copy. With search, finds everything below it that has this in its name. This needs no approval, unlike a command.",
    input: {
      place: z.string().default(".").describe('Such as "src". Leave this out for the top of your copy'),
      search: z.string().min(1).optional().describe("Part of a name, such as invoice or .test.ts"),
    },
    async run({ place, search }) {
      note("list", search ? `${search} in ${place}` : place);
      return search ? findName(copy, place, search) : namesOf(copy, place);
    },
  },
  {
    name: "search_files",
    description: "Finds a text in the files of your copy, and shows each line with it. It leaves out what a .gitignore names, unless you name that place. This needs no approval, unlike a command.",
    input: {
      text: z.string().min(1).describe("Part of a line"),
      place: z.string().default(".").describe('A folder or a file to search in, such as "src". Leave this out to search everywhere'),
      regex: z.boolean().default(false).describe("Whether text is a regular expression"),
      any_case: z.boolean().default(false).describe("Whether capitals don't matter"),
    },
    async run(search) {
      note("search", `${search.text} in ${search.place}`);
      return find(copy, search);
    },
  },
];
