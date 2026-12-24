import { relative } from "node:path";
import type { ApprovalRequest } from "./types.ts";

export type Risk = "goes public" | "deletes data" | "may cost money" | "mixes letters that look alike" | "can hold sign-ins";

/** What we say when a file would be written anew. */
export const allGone = "All that is in it now goes away";

const signs: Record<Risk, RegExp[]> = {
  "goes public": [
    /\b(push|publish|deploy|release|upload)\b/i,
    /\b(gh|vercel|netlify|wrangler|flyctl|heroku|firebase|kubectl|helm|terraform|pulumi|ssh|scp|rsync|sendmail|mail)\s/i,
    /\bcurl\b.*\s(-d|-F|-T|-X|--data\S*|--form\S*|--json|--upload-file|--request)\b/i,
    /\b(Invoke-RestMethod|Invoke-WebRequest|iwr|irm)\b.*\s-Method\b/i,
  ],
  "deletes data": [
    /\b(rm|rmdir|unlink|shred|truncate|dd|del|erase|rd|Remove-Item)\s/i,
    /\b(delete|destroy|drop|purge|prune|wipe|uninstall)\b/i,
    /\bgit\b.*\s(reset\s.*--hard|clean|restore|checkout\s.*--|branch\s.*-D|stash\s+(drop|clear)|push\s.*(--force\S*|-f)\b)/,
    /\bmkfs/i,
    new RegExp(`^${allGone}`, "m"),
  ],
  // A Cyrillic letter in an English word can make one package or website look like another.
  "mixes letters that look alike": [/(?=\S*\p{Script=Latin})\S*[\p{Script=Cyrillic}\p{Script=Greek}]/u],
  "can hold sign-ins": [],
  "may cost money": [/\b(terraform|pulumi)\s.*\b(apply|up)\b/i, /\b(aws|gcloud|az|doctl|hcloud)\s.*\b(create|run|start|launch)\S*/i, /\b(stripe|paypal)\b/i],
};

/** Where programs keep what is theirs, such as a sign-in. */
const ofPrograms = /(^|[\\/])(\.[^\\/.]|(AppData|Library|ProgramData)($|[\\/]))/i;

/**
 * What looks hard to undo about a request. This only decides what to point out and when to ask twice.
 * It can miss things, so nothing may run unasked because this found no risk.
 */
export const risks = ({ action, detail, cwd }: ApprovalRequest): Risk[] =>
  // This is a list of places, and not something to run.
  action === "copy of your files" ? (detail.split("\n").some((place) => ofPrograms.test(relative(cwd, place))) ? ["can hold sign-ins"] : []) :
  (Object.keys(signs) as Risk[]).filter((risk) => signs[risk].some((sign) => sign.test(detail)));
