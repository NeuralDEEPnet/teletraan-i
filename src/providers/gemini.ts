import { acpProvider } from "./acp.ts";

/**
 * Drives the user's own, unmodified Antigravity CLI, which runs on a Google AI plan. Google allows calling it
 * from another program, but not using its sign-in outside it: https://antigravity.google/docs/faq
 */
export const gemini = acpProvider({
  id: "gemini",
  name: "Gemini",
  program: "agy",
  website: "https://antigravity.google/docs/getting-started?tab=cli",
  installer: { posix: "curl -fsSL https://antigravity.google/cli/install.sh | bash", windows: "irm https://antigravity.google/cli/install.ps1 | iex" },
  // Settings of its own, but the same sign-in. What the person allows Antigravity elsewhere does not count here.
  args: ["acp", "--sandbox", "--disable-telemetry", "--cli_dir_name", "teletraan"],
  signIn: ["login"],
  variables: /^(GEMINI|GOOGLE|ANTIGRAVITY)_/,
  askingMode: "default",
  startupFolders: [".agents", ".agent", "_agents", "_agent", ".gemini"],
  harmless: /^(rules\/|skills\/|AGENTS\.md$|GEMINI\.md$)/,
  key: { variable: "GEMINI_API_KEY", method: "gemini-api-key" },
});
