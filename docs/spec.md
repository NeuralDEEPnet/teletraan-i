# Teletraan I: first spec

A desktop app and CLI for Windows, macOS and Linux that runs coding agents from several providers, shows what each is doing, and keeps a person in charge of risky steps.

## What the first test showed

The test in this repo drives the real Claude Code 2.1.354 and Codex 0.179.0 programs, with a scripted stand-in for the model. All 19 checks pass on Windows, macOS and Linux.

| Question | Result |
| --- | --- |
| Can one interface run both? | Yes. Each provider is a plug-in of about 200 lines or less. |
| Do approvals reach us first? | Yes, for the commands and file edits that the provider's tool asks about. An edit is shown in full. |
| Is a denied command, or a crashed approval screen, safe? | Yes. The command does not run. |
| Does stop work? | Yes, while the model is thinking, during an approval, and while a command is running. |
| Can a repo's own settings run something without asking? | Not in a repo the user has never trusted. The first version had this gap with Codex, and a test now covers it. |

Not tested yet: real accounts and models, long sessions, several agents at once, and sandbox behavior on each system.

## Build fresh or extend Orca

**Decision proposed: build fresh, and learn from Orca.**

[Orca](https://github.com/stablyai/orca) is an MIT-licensed app that runs many agents side by side. We read commit `db97166b`.

- Its default agent permission is `full-access`, which starts Claude Code with `--dangerously-skip-permissions` and Codex with `--dangerously-bypass-approvals-and-sandbox`. Setup shows this as a switch with a warning, and users can choose stricter modes.
- That is the opposite default to ours, and approval is the part we most want to get right.
- It has more than 4 million lines of TypeScript under `src`, which is a lot for a small team to own in a fork.

The cost is that we build the terminal, diff and settings screens ourselves. If those matter more than the safety model, extending Orca is the faster route.

## Shape

- **Core:** TypeScript on Node. It owns agents, approvals, the log and working copies. Both official integrations work well from it.
- **CLI:** a thin layer over the core.
- **Desktop app:** Electron, because it runs the same core unchanged on all three systems.
- **Providers:** plug-ins with one contract: start, report events, ask for approval, stop. Claude Code and Codex first, then Google's Antigravity.

## Screens

1. **Bridge:** every agent and its subagents in one view, with status and anything waiting for you at the top.
2. **Agent:** the conversation, commands, file changes and a stop button.
3. **Approvals:** one queue across all agents, showing the exact command, folder and agent.
4. **Builds:** the latest result for each repo on Windows, macOS and Linux.
5. **Log:** a searchable history of what ran and who allowed it.

The look is an orange metal console with glowing blue screens, all in original art. Status is never shown by color alone.

## Agents and subagents

- Every agent gets its own Git worktree and branch.
- A subagent belongs to the agent that started it. Stopping the parent stops the children.
- A subagent can never have more permission than its parent.
- Limits on how many agents run at once, and for how long, are set before a run starts.

## Safety rules

Always ask a person, every time, before an agent can:

- push, merge, publish, deploy or release
- delete anything outside its own working copy
- read or change credentials
- send data to a service that has not been allowed
- change these rules

Also:

- **No answer means no.** A crash, timeout or unknown request is a denial.
- **No skipping.** There is no setting that turns approvals off for everything.
- **Agent output is untrusted.** It is cleaned before display so it cannot fake an approval prompt.
- **Logins stay with the provider.** Teletraan I does not ask for, read or store them. Any API key a user adds goes in the system keychain.
- **The log stays on the user's computer.** There is no telemetry unless a user turns it on.

The prototype does not enforce the list above yet. It relies on each provider's own rules about when to ask.

## Open questions

1. **Claude subscriptions.** [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) let people sign in to the unmodified Claude Code with their own subscription. They also tell developers of products, including those using the Agent SDK, to use API keys. The prototype uses the Agent SDK to run the user's own Claude Code, so which rule applies needs an answer from Anthropic before a public release. The fallback is to show Claude Code in a plain terminal.
2. **Interface changes.** `codex app-server` is marked experimental, so its version must be checked at startup.
3. **Repo-level settings.** A repo can carry its own agent settings, and those can start programs. Claude Code is told to ignore them, which also hides a repo's `CLAUDE.md`. Codex ignores them unless the user has trusted the repo, and that trust carries over to our working copies. We need one clear rule for both, and a safe way to pass on a repo's written instructions.
4. **Sandboxing.** A worktree separates changes but does not contain commands. Each system needs its own containment.

## Next slice

A shared core with a CLI that runs two agents at once, one approval queue, the "always ask" list enforced, and a log you can search.
