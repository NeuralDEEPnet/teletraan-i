import { acpProvider } from "./acp.ts";

// A settings folder of its own. What the person allows Antigravity elsewhere does not count here.
const ownSettings = ["--app-data-dir", "teletraan"];

/**
 * Drives the user's own, unmodified Antigravity CLI, which runs on a Google AI plan. Google allows calling it
 * from another program, but not using its sign-in outside it: https://antigravity.google/docs/faq
 */
export const gemini = acpProvider({
  id: "gemini",
  name: "Antigravity",
  program: "agy",
  website: "https://antigravity.google/docs/getting-started?tab=cli",
  args: ["acp", "--sandbox", "--disable-telemetry", ...ownSettings],
  signIn: ["acp", ...ownSettings, "--login"],
  variables: /^(GEMINI|GOOGLE|ANTIGRAVITY)_/,
  askingMode: "default",
  startupFolders: [".agents", ".agent", "_agents", "_agent", ".gemini"],
  harmless: /^(rules\/|skills\/|AGENTS\.md$|GEMINI\.md$)/,
  key: { variable: "GEMINI_API_KEY", method: "gemini-api-key" },
});
