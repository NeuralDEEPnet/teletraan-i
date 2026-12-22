# Teletraan I

A control room for coding agents: run Claude Code, Codex and others side by side, see what each one is doing, and approve the risky steps yourself.

**Status: early prototype.** What works today is a small command-line test that starts, watches and stops Claude Code and Codex. There is no desktop app yet, and nothing here is ready for daily use.

## Try it

You need Node 22.18 or later, Git, and Claude Code or Codex already installed and signed in.

```sh
git clone https://github.com/NeuralDEEPnet/teletraan-i
cd teletraan-i
npm install
node src/cli.ts claude "Add a short README" --repo /path/to/your/repo
node src/cli.ts codex "Explain the failing test" --repo /path/to/your/repo
```

The agent works in its own copy of the repo, under `~/.teletraan/worktrees`, on its own branch. The copy starts from your last commit, so uncommitted changes are not in it. When you are finished with a copy, remove it with `git worktree remove <path>`.

When the agent asks to do something that needs approval, you see exactly what it wants to run. Anything but `y` is a no. Ctrl+C stops it.

Events are logged to `~/.teletraan/audit.jsonl`. The log holds the agent's text and commands in full, which can include secrets, so treat it as private.

## Sign-in

Teletraan I never asks for, reads or stores your provider logins. It starts the provider's own program, and you sign in there.

## What this does not protect against yet

- A separate working copy is not a sandbox. An approved command can still reach the rest of your computer and the network.
- Claude Code and Codex decide which actions need approval. Reads and commands they consider safe can run without asking, and so can anything you have already allowed in their own settings.
- If you have told Codex to trust a repo, that repo's own `.codex` settings apply here too, and they can start programs without asking.

The planned design is in [docs/spec.md](docs/spec.md).

## Tests

```sh
npm test
```

The tests drive the real Claude Code and Codex programs against a scripted stand-in for the model, so they need no account and cost nothing. Claude Code must be on your `PATH`.

## License

[Apache 2.0](LICENSE). Claude Code, the Claude Agent SDK and Codex have their own licenses and terms. This project is not affiliated with or endorsed by their makers.
