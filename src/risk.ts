import type { ApprovalRequest } from "./types.ts";

export type Risk = "goes public" | "deletes data" | "may cost money" | "mixes letters that look alike";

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
  ],
  // A Cyrillic letter in an English word can make one package or website look like another.
  "mixes letters that look alike": [/(?=\S*\p{Script=Latin})\S*[\p{Script=Cyrillic}\p{Script=Greek}]/u],
  "may cost money": [/\b(terraform|pulumi)\s.*\b(apply|up)\b/i, /\b(aws|gcloud|az|doctl|hcloud)\s.*\b(create|run|start|launch)\S*/i, /\b(stripe|paypal)\b/i],
};

/**
 * What looks hard to undo about a request. This only decides what to point out and when to ask twice.
 * It can miss things, so nothing may run unasked because this found no risk.
 */
export const risks = ({ detail }: ApprovalRequest): Risk[] =>
  (Object.keys(signs) as Risk[]).filter((risk) => signs[risk].some((sign) => sign.test(detail)));
