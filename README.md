# Teletraan I

A control room for coding agents. Say what you want done, and Teletraan I plans it, runs Claude Code and Codex agents side by side, checks their work and brings it together for you to review. Every agent works freely inside its own copy of your repo, and anything that would leave that copy asks you first.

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

It shows which tools are ready. If one isn't signed in yet, type `/login` once, and it takes you through each sign-in. That happens in the provider's own program, with your own subscription or API key. Teletraan I never sees or stores it.

One tool is enough. With both, Teletraan I can have one check what the other wrote, and carry on with the other when one reaches its usage limit.

Two more can work for it, on the subscriptions you already have:

- **Gemini**, through Google's [Antigravity CLI](https://antigravity.google/docs/getting-started?tab=cli). It writes code like the others, but asks before every command.
- **Perplexity**, through its [own CLI](https://github.com/perplexityai/perplexity) on a Pro or Max plan. It does research with sources, and asks before each use.

[Using the subscriptions you already pay for](docs/subscriptions.md) says how this works, and which others could follow.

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
> The invoice total is wrong when a discount is over 100. Fix it, and bring the README up to date
Teletraan | I'll have one agent fix the total and add a test, and another update the README.
Teletraan starts Heron (claude): Fix the invoice total for discounts over 100 in src/invoice.ts ...
Teletraan starts Swift (codex): Bring README.md up to date with the commands in src/cli.ts ...
Teletraan waits for Heron and Swift.

#1 Heron asks for a command outside its limits
  | npm ci
  It says: I need the packages to run the tests
  /approve 1   or   /refuse 1 <why>
> /approve 1

Swift is finished. It changed 1 file.
Heron is finished. It changed 2 files.
Teletraan | Both are in. A discount over 100 made the total negative, and it now stops at zero. I ran
Teletraan | the tests on the result, and all 48 pass. The README now covers all nine commands.
Teletraan is finished. It changed 3 files. To see them: /changes   To keep them: /keep
> /keep
Kept on branch teletraan/teletraan-1f0c52aa. To bring it into your own: git merge teletraan/teletraan-1f0c52aa
```

You can write to Teletraan I at any time, also while it works. Anything that starts with a slash is a command:

| Command | What it does |
| --- | --- |
| `/approve <number>` | Allows one request, once. If it looks hard to undo, it asks again. |
| `/refuse <number> [why]` | Says no. The agent is told why. |
| `/status` | Every agent, and what needs you |
| `/changes [name] [file]` | What Teletraan I changed, or another agent |
| `/keep [name]` | Commits those changes to their own branch, for you to merge |
| `/show [name]` | One agent, and what it did last |
| `/tell <name> <message>` | Writes to one of the agents yourself |
| `/stop <name>` or `/stop all` | Stops now, and keeps the files. Stopping Teletraan also stops its agents. |
| `/launch <task>` | Starts one agent yourself, without the coordinator. `--tool codex` picks the tool. |
| `/resume` | Carries on with what you did here last time, also after a crash |
| `/clean` | Deletes old copies whose changes you kept |
| `/log [words]` | Searches everything that happened |
| `/tools` | Which tools are installed, and what each is signed in with |
| `/login [tool]` | Signs in, in each tool's own program |

You can also give a goal or a command straight away, such as `teletraan "Fix the failing tests"` or `teletraan log npm`.

Four agents work at once, and the rest wait in line. Each may work for an hour on one message, not counting the time it waits for you. Change this with `teletraan --agents 6 --minutes 90`. After 20 tasks and messages to its agents, Teletraan I stops handing out work until you write again, so it can't use up your plan by going in circles.

A copy starts from your last commit, so commit first if an agent should see your latest changes. Once you have merged what Teletraan I made, its next job starts from your newest commit. Packages are installed from your own npm, pnpm or Cargo cache where that works, and an agent asks when it needs to download more.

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
- **Only you can approve.** Teletraan I runs under the same limits as its agents, and it can't answer a request for them.
- **No answer means no.** Without a person at a real terminal, every request is refused.
- **Your own settings don't loosen this.** Your Claude Code settings, hooks, skills, plugins and MCP servers are not loaded, and neither are the repo's. For Codex, your model and sign-in settings count, but your approval, sandbox, hook and MCP settings don't.
- **Gemini and Perplexity have other limits.** They are listed in [docs/subscriptions.md](docs/subscriptions.md).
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

The tests drive the real Claude Code, Codex and Antigravity programs against a scripted stand-in for the model, so they need no account and cost nothing. Claude Code must be on your `PATH`. The Antigravity tests are skipped if `agy` is not.

## License

[Apache 2.0](LICENSE). Claude Code, the Claude Agent SDK, Codex, Antigravity and the Perplexity CLI have their own licenses and terms. This project is not affiliated with or endorsed by their makers.
