# Teletraan I

A control room for coding agents. Run Claude Code and Codex side by side on your own repos, let each one work freely inside its own copy, and approve anything that would leave that copy yourself.

**Status: early, but it does real work.** Today it is a command line for Windows, macOS and Linux. A desktop app is next.

## Start

You need [Node](https://nodejs.org) 22.18 or later, Git, and [Claude Code](https://code.claude.com/docs/en/setup) or [Codex](https://learn.chatgpt.com/docs) (or both), installed.

```sh
git clone https://github.com/NeuralDEEPnet/teletraan-i
cd teletraan-i
npm install
npm link
```

Then open it in the repo you want to work on:

```sh
cd /path/to/your/repo
teletraan
```

It shows which tools are ready. Type `login claude` or `login codex` once for each one that isn't signed in yet. The sign-in happens in the provider's own program, and Teletraan I never sees or stores it.

<details>
<summary>One more step on Linux</summary>

Agents are kept inside their copy by a sandbox that needs two packages:

```sh
sudo apt install bubblewrap socat
```

Ubuntu 24.04 and later also stop programs from making sandboxes. This lifts that for bubblewrap only:

```sh
sudo ln -sf /etc/apparmor.d/bwrap-userns-restrict /etc/apparmor.d/disable/
sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict
printf 'abi <abi/4.0>,\nprofile bwrap /usr/bin/bwrap flags=(unconfined) { userns, }\n' | sudo tee /etc/apparmor.d/bwrap
sudo apparmor_parser -r /etc/apparmor.d/bwrap
```

</details>

## A job from start to finish

```text
> launch "The invoice total is wrong when a discount is over 100. Fix it and add a test"
> launch --tool codex "Bring the README up to date with the current commands"
Heron is working in ~/.teletraan/worktrees/shop/heron-1f0c52aa
Swift is working in ~/.teletraan/worktrees/shop/swift-93be07d1

#1 Heron asks for a command outside its limits
  | npm ci
  It says: I need the packages to run the tests
  approve 1   or   refuse 1 <why>
> approve 1
...
Heron | A discount over 100 made the total negative. It now stops at zero, and three new tests cover it.
Heron is finished.

> changes heron
 src/invoice.ts       |  4 ++--
 test/invoice.test.ts | 21 +++++++++++++++++++++
> tell heron Also cover a discount of exactly 100
> keep heron
Kept on branch teletraan/heron-1f0c52aa. To bring it into your own: git merge teletraan/heron-1f0c52aa
```

| Command | What it does |
| --- | --- |
| `tools` | Which tools are installed and signed in |
| `login <tool>` | Signs in to a tool, in its own program |
| `launch <task>` | Starts an agent in its own copy of the repo. `--tool codex` picks the tool. |
| `status` | Every agent, what needs you, and files that two agents both changed |
| `show <name>` | One agent, and what it did last |
| `approve <number>` | Allows one request, once. If it looks hard to undo, it asks again. |
| `refuse <number> [why]` | Says no. The agent is told why. |
| `tell <name> <message>` | Sends an agent another message |
| `stop <name>` or `stop all` | Stops now, and keeps the files |
| `changes <name> [file]` | What an agent changed |
| `keep <name>` | Commits an agent's changes to its own branch |
| `log [words]` | Searches everything that happened |

Four agents work at once, and the rest wait in line. Each may work for an hour on one message, not counting the time it waits for you. Change this with `teletraan --agents 6 --minutes 90`.

An agent's copy starts from your last commit, so commit first if it should see your latest changes. When you are finished with a copy, remove it with `git worktree remove <path>`.

## What an agent can do

| | Without asking | Only after you approve it |
| --- | --- | --- |
| Files in its own copy | Read and change | |
| Your repo's Git data | Read | Commit, push, change branches |
| Development tools in your home folder | Read | Change |
| The rest of your home folder, such as keys, documents and other repos | | Read or change |
| Network, other programs, Docker | | Everything |

- **You see exactly what would run**, on which agent's behalf, and the agent's own reason. An approval covers that one request.
- **An approved command runs with your own rights.** It is not limited any more, and it can run scripts that the agent wrote.
- **No answer means no.** Without a person at a real terminal, every request is refused.
- **Your own settings don't loosen this.** Your Claude Code settings, hooks, skills, plugins and MCP servers are not loaded, and neither are the repo's. For Codex, your model and sign-in settings count, but your approval, sandbox, hook and MCP settings don't.
- **Everything is logged** in `~/.teletraan/audit.jsonl`, on your computer only. The log holds commands and answers in full, which can include secrets, so treat it as private.

### Limits to know about

- The walls around an agent are the sandboxes of Claude Code and Codex. They stop mistakes and most attacks, but their makers don't promise that they stop everything.
- On Windows, neither tool can keep a command inside these limits, so agents ask before every command there. In [WSL](https://learn.microsoft.com/windows/wsl/) they work as on Linux.
- What an agent reads goes to its provider's model, as in the provider's own app.
- Treat an agent's copy like a download: look at its changes before you run them or open the folder in an editor.

The design is in [docs/spec.md](docs/spec.md).

## Tests

```sh
npm test
```

The tests drive the real Claude Code and Codex programs against a scripted stand-in for the model, so they need no account and cost nothing. Claude Code must be on your `PATH`.

## License

[Apache 2.0](LICENSE). Claude Code, the Claude Agent SDK and Codex have their own licenses and terms. This project is not affiliated with or endorsed by their makers.
