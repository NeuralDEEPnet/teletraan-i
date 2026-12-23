import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { HostTool, Shown } from "./types.ts";

// Agents can look at what they built, and show it to the person. So the person can judge the result without reading code.

/** Something to do on a page before the picture. "on" is what a person would call it, or a CSS selector. */
export interface Step {
  do: "click" | "type" | "press" | "scroll" | "wait";
  on?: string;
  text?: string;
}

/** What to show, and how. */
export interface Look {
  /** The agent's own copy of the project. Nothing outside of it can be shown. */
  copy: string;
  /** The folder in there that a website would be in, such as "dist". */
  site: string;
  /** The address on that website, such as "/orders?page=2". */
  page: string;
  width: number;
  height: number;
  /** All of the page, also what is further down. */
  isWhole?: boolean;
  steps?: Step[];
  /** How long it may take, in milliseconds. */
  patience?: number;
}

/** What came of it. */
export interface Seen {
  title: string;
  /** What went wrong on the page, and what it wanted that is not there. */
  notes: string[];
  /** A JPEG for the agent, and a sharper WebP for the person. */
  small: Buffer;
  sharp: Buffer;
  width: number;
  height: number;
}

/** Shows what a page looks like that an agent made. */
export interface Camera {
  look(what: Look): Promise<Seen>;
}

/** A picture that an agent took for the person. */
export interface Picture {
  file: string;
  /** What it shows, in the agent's words. */
  text: string;
  width: number;
  height: number;
  /** Where the page is, so that the person can open it. */
  site: string;
  page: string;
}

export interface Album {
  camera: Camera;
  /** The agent's copy. */
  copy: string;
  /** Finds the copy of one of its own agents, for the one that leads them. */
  copyOf?: (agent: string) => string;
  /** Where its pictures go. */
  folder: string;
  /** Hears about each look. With a picture if it is one for the person. */
  onLook(about: string, picture?: Picture): void;
}

/** Keeps a picture next to the earlier ones of the same agent, and returns where it is. */
async function keep(folder: string, picture: Buffer): Promise<string> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const last = Math.max(0, ...(await readdir(folder)).map((name) => Number.parseInt(name, 10) || 0));
  const file = join(folder, `${last + 1}.webp`);
  await writeFile(file, picture, { flag: "wx", mode: 0o600 });
  return file;
}

/** What an agent uses to look at what it built. */
export const pictureTool = ({ camera, copy, copyOf, folder, onLook }: Album): HostTool => ({
  name: "take_picture",
  isVisual: true,
  description: "Opens a page that you built in a browser, and shows you what it looks like. It can click and type there first, as a person would. It also tells you what went wrong on the page. It opens the files as they are, so if the project has a build, run that first. There is no server and no network. It is the only way to see a page: other browsers don't work in your sandbox.",
  input: {
    ...(copyOf && { agent: z.string().optional().describe("The name of one of your agents, to see what is in its copy. Leave this out for your own") }),
    site: z.string().default(".").describe('The folder in your copy that holds the built website, such as "dist". Leave this out if that is your copy itself'),
    page: z.string().default("/").describe('The address on that website, such as "/orders?page=2" or "/logo.svg". Leave this out for its start page'),
    width: z.int().min(320).max(1920).default(1280).describe("Take 390 to see it as on a phone"),
    height: z.int().min(320).max(1440).default(800),
    whole: z.boolean().default(false).describe("Show all of the page, also what is further down"),
    steps: z.array(z.object({
      do: z.enum(["click", "type", "press", "scroll", "wait"]),
      on: z.string().optional().describe('What it is about: the text that a person sees on it, or a CSS selector. Leave this out to go on where the last step was, or to scroll to the end'),
      text: z.string().optional().describe('What to type, the key to press, such as "Enter", or how long to wait in milliseconds'),
    })).max(20).default([]).describe("What to do on the page before the picture"),
    for_person: z.string().optional().describe('Only for a picture that the person should see: what it shows, in a few words, such as "The search box on a phone". Leave this out while you are still at work'),
  },
  async run({ agent, site, page, width, height, whole, steps, for_person: text }): Promise<Shown> {
    const seen = await camera.look({ copy: agent ? copyOf!(agent) : copy, site, page, width, height, isWhole: whole, steps });
    const about = (whose: string) => `${page} in ${agent ? `the copy of ${agent}` : `${whose} copy`}${site === "." ? "" : `, ${site}`}, ${seen.width} by ${seen.height}`;
    onLook(about("its"), text && { file: await keep(folder, seen.sharp), text: text.replace(/\s+/g, " ").trim().slice(0, 200), width: seen.width, height: seen.height, site, page });
    return {
      text: [`This is ${about("your")}${seen.title ? `, with the title "${seen.title}"` : ""}.${text ? " The person sees it too." : ""}`, ...seen.notes].join("\n"),
      picture: seen.small,
    };
  },
});
