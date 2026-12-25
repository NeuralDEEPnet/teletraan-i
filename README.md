<img src="src/app/icon/icon.png" width="112" alt="" align="right">

# Teletraan I

A control room for coding agents. Say what you want done, and Teletraan I plans it, runs Claude Code and Codex agents side by side, checks their work and brings it together for you to review. It works in any folder, with Git or without. Every agent works freely inside its own copy of your files, and anything that would leave that copy asks you first.

![The control room. In the middle is the main display, with a big number 1 for the one agent that needs you. On the left are four agents, and below them a board of lamps for the builds on Windows, macOS and Linux. On the right, one of them asks to run "git push", and there are buttons to approve and refuse. At the bottom is a big key to talk to it.](docs/app.webp)

- **[Talk](#talk) to it.** Hold a key and say what you want. It answers out loud, and your voice stays on your computer.
- **[Race](#race) for the better result.** Two agents do the same task, others try to break what they made, and you get the better one.
- **[See](#pictures) what they built.** Agents open their work, try it like a person would, and show you pictures.
- **Use [free AIs](#free-ais) too.** The ones on your own computer and the free allowances of services work together in one pool.
- **Say things [once](#memory).** What you or an agent learned about a project, every agent knows from then on, on every tool.

**Status: early, but it does real work.** It has a desktop app and a command line, for Windows, macOS and Linux.

## Start

You need the programs [Git](https://git-scm.com) and [Node](https://nodejs.org) 22.18 or later, and a subscription or API key for [Claude Code](https://code.claude.com/docs/en/setup) or [Codex](https://learn.chatgpt.com/docs) (or both). Without either, [free AIs](#free-ais) can do small jobs. Teletraan I uses Git behind the scenes. Your folders don't have to.

On macOS and Linux, type this in a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/NeuralDEEPnet/teletraan-i/main/install.sh | sh
```

On Windows, type this in PowerShell:

```powershell
irm https://raw.githubusercontent.com/NeuralDEEPnet/teletraan-i/main/install.ps1 | iex
```

Then open **Teletraan I** like any other app: from the Start menu on Windows, with Spotlight on a Mac, or from the list of your apps on Linux. The first time, it helps you sign in to your tools. Then it asks which folder to work on, and opens the same one again next time. On Windows and a Mac, a right click on its icon shows your other folders.

You can also start in a terminal, in any folder:

```sh
cd path/to/any/folder
teletraan app    # opens a window
teletraan        # stays in the terminal
```

It leads you through what is still missing, one step at a time:

- **No Claude Code or Codex yet?** It shows you the installer that their makers give out, and runs it when you say so.
- **Not signed in yet?** That happens once, in the provider's own program, in your browser. Teletraan I never sees or stores it.
- **Teletraan I itself has no account.** There is nothing else to sign up for.

One tool is enough. With both, Teletraan I can have one check what the other wrote, and carry on with the other when one reaches its usage limit.

Two more can work for it, on the subscriptions you already have:

- **Gemini**, through Google's [Antigravity CLI](https://antigravity.google/docs/getting-started?tab=cli). It writes code like the others, but asks before every command.
- **Perplexity**, through its [own CLI](https://github.com/perplexityai/perplexity) on a Pro or Max plan. It does research with sources, and asks before each use.

To get one, open your tools in the app and press "Install it", or type `/install gemini` or `/install perplexity`. [Using the subscriptions you already pay for](docs/subscriptions.md) says how this works, and which others could follow.

### Free AIs

You can also work with AIs that cost nothing. The **free pool** puts all of them into one place: programs such as [Ollama](https://ollama.com/download) and LM Studio that run an AI on your own computer, and the free allowances of OpenRouter, Cloudflare and Groq, with your own key. A job goes to the first one that can take it, and on to the next when that one is used up.

Type `/pool`, or open your tools in the app and press "Set it up". You see which ones you have, what each gives you, and whether it may learn from what you send, before anything goes there. If you have none, it names one that fits your computer.

They run in the same sandbox as Codex, and ask you the same questions. But most are slower and make more mistakes than Claude Code or Codex, so give them small, clear jobs. [The free pool](docs/free-ais.md) says more, also about services that cost money and that you can add.

### Any folder

- **A project with Git:** agents start from your last commit, and their work comes back as a merge into the branch you are on.
- **A folder without Git:** agents start from what is in it now, and their changes go into your files when you say so. If you changed a file in the meantime, both changes come together, and if they don't fit, nothing changes. Nothing of Teletraan I is in your folder, and you never have to touch Git.
- **A whole drive, such as `D:\`, your home folder, or anything else with more than 20,000 files or 500 MB:** that is too much to copy. Agents only see the names in there, and ask you for the files or folders that a task needs. They get copies of those.

In all of them, `/undo` or **Take it back** takes back what you merged last, and keeps what you did since then.

Files that often hold keys, such as `.env` or `id_rsa`, never go into a copy of a folder without Git. Neither do files over 50 MB, or what can be made again, such as `node_modules`. If there is a `.gitignore` in the folder, as in a project from the web, it counts too: what it names doesn't go into a copy, and doesn't come back from one. Teletraan I tells you what it left out.

<details>
<summary>What gets installed, and how to update or remove it</summary>

The program goes into `~/.teletraan/program`, and a small file called `teletraan` goes on your `PATH`. On a computer with a screen, the app goes among your other apps. It runs on [Electron](https://www.electronjs.org), which is a download of about 120 MB. To update, type `teletraan update`, and then close and open the app. It shows you once what is new.

To [talk](#talk) with it, there is 0.8 GB more to get. The app asks before it does that, and puts it into `~/.teletraan/speech`.

On Linux, agents need two more packages for their sandbox, `bubblewrap` and `socat`. Ubuntu 24.04 and later also need two rules that let bubblewrap and the app make a sandbox. The installer asks for your password to add these. You can read what it does in [linux-sandbox.sh](linux-sandbox.sh), and run that file by itself later.

On Windows 11, Claude Code has no sandbox of its own. So the installer also gets a [small program by Microsoft](https://github.com/microsoft/mxc) that runs a command in a container of Windows, a download of about 43 MB. Microsoft says that it [reports to them](https://github.com/microsoft/mxc/blob/main/docs/telemetry.md) when a container starts, ends or fails, but not what ran in it, and that this can't be turned off. You can read what the installer does in [windows-sandbox.ps1](windows-sandbox.ps1).

To remove everything, type `/clean` in each project. Then delete `~/.teletraan`, which also holds the log and what it keeps about folders without Git, the files called `teletraan` that start it, and the app: "Teletraan I" in the Start menu on Windows, in the Applications folder of your home folder on a Mac, or `~/.local/share/applications/teletraan-i.desktop` on Linux.

</details>

## The app

Each project gets a window of its own.

- **The main display** shows every agent. The closer one is to the middle, the more it needs you. The rim shows how much is left of your plan with each tool.
- **The team board** shows every agent side by side: what it is doing right now, the helpers it started, which files it changed, and what it needs. You can write to each one there, or stop it. It takes the place of the main display as soon as you have two agents, and `O` switches between them.
- **Make it fit.** Drag the gaps between the panes, or press `F` to give the panel the whole width. Everything grows with the window, and `A−` and `A+` at the top (or Ctrl and `−` or `+`) set a size of your own.
- **The panel on the right** shows what the open agent does, what it changed and what it may do. You can write to it there. At first, that is Teletraan I itself.
- **The lamps under the agents** show the builds of your branch on GitHub, with a column each for Windows, macOS and Linux. A ring around a lamp fills up while a build runs. Click them to read why one failed.
- **The desk** below says what to do first, with a button for it. Everything has a key on your keyboard too: `1` to `9` do one of the next steps, `A` approves, `R` refuses, `P` turns on autopilot and `Shift S` stops everyone. Press `?` to see them all.
- **Talk** to it: hold `Space`, say what you want, and let go. [More about that below](#talk).
- **Launch** starts an agent of your own, several with a task each, or [a race](#race): two agents do the same task, and you get the better result.
- **Memory** shows what Teletraan I [keeps in mind](#memory) for later jobs, and you can change all of it.
- **Voice** says out loud when an agent needs you, is stuck or is finished, so that you can look away. It is off until you press it. It uses your computer's own voice, or the ones that come with Talk.
- **Merge into my branch**, or **Put into my folder** if you don't use Git there, brings you the result. Nothing of yours changes before that, and **Take it back** undoes it.

If you close the window while agents work, it asks first. After a crash no agent keeps running, and the app offers to carry on where you were.

## Your phone

With the [app for Android](android/README.md), you can watch your agents, approve or refuse what they ask and stop them from your phone, on your own network. It is off until you press **Phone** on the computer.

## Talk

Hold `Space` or the **Talk** key, say what you want done, and let go. Or tap it, and stop talking when you are done. Teletraan I does it and answers out loud. Each agent has a voice of its own, so you hear who it is.

| You say | What it does |
| --- | --- |
| "What's next?" and then "Number two." | Reads your next steps, and does the one you pick |
| "What's going on?" or "How is Heron?" | Tells you how things stand |
| "What does it want?" and then "Approve." | Reads what an agent asks for, and allows it |
| "No, use the other file." | Refuses, and tells the agent why |
| "What does it look like?" | Shows you the newest [picture](#pictures) of what an agent built |
| "What changed?", "Merge it." and "Undo the merge." | Shows you the changes, and brings them into your files or out again |
| "How is the build?", "Fix the build." and "Push it." | The same as on the screen for your builds |
| "Stop Heron." or "Stop everyone." | Stops them, and keeps the files |
| "Tell Heron to use the new colours." | Goes to that agent |
| "Start a race to fix the login page." and later "Who won?" | Has [two agents do it](#race), and tells you how that goes |
| "Remember that prices are in cents." and "What do you remember?" | [Keeps it in mind](#memory) for every agent, and shows you everything it knows |
| Anything else, such as "The invoice total is wrong when a discount is over 100. Fix it, and add a test." | Goes to Teletraan, or to the agent that is open, word for word |

- **Your voice never leaves your computer.** A program there turns it into text, and your tools only get that, as if you had typed it. No sound is kept, and the microphone is only open while you talk.
- **It understands English and 24 more languages of Europe**, from Bulgarian to Ukrainian. The short orders above work in English, and it speaks English.
- **A yes is as careful as with a key.** You must have the whole request on the screen, and it only counts for the one that you saw when you began to talk. What can't be undone takes two separate yeses.
- **The first time, it gets a program and its voices**, 0.8 GB from npm and Hugging Face, once you say so. While you talk, it needs about 1 GB of memory. Ten minutes later it lets go of that.

## Race

For something that has to be right, let two agents do it and take the better one. Press `L` and pick **A race**, type `/race <what you want done>`, or say "Start a race to ...".

1. **Both do the same task**, each in a copy of its own: one with Claude Code, one with Codex. If only one of them is ready, it races against itself.
2. **Someone else tries to break each result**, with the other tool if there is one, because another model sees other faults. A fault only counts if it can be shown.
3. **Whoever made it mends that**, and runs the tests again.
4. **Teletraan reads both and takes the better one**, plus what only the other one has, such as a test. It runs the tests once more, and tells you what decided it. Nobody tells it which tool made which result.

You see how far each of them is while they run. **Compare** puts the results next to each other: what changed, what was tried, and every fault with its proof. If you like the other one better, **Take** gets you that one. Over time you also see which tool wins in your project.

A race uses several times as much of your plans as one agent. So it only starts when you ask for one.

## Pictures

When agents build something that a browser can show, such as a website, they look at it themselves: they click and type there like a person, also as on a phone, and mend what looks wrong. At the end, they take pictures for you, so that you can judge the result without reading code.

You see them in the activity of each agent, and above its changes, right where you decide whether to take them. A press makes one big, and the arrow keys go to the next. After a [race](#race), the pictures of both results are side by side. You can also hold `Space` and ask: "What does it look like?" In a terminal, you read where each picture is.

The pages open in a window that nobody sees, and that has no way to the internet. So a page that gets its data from a server shows up without it, for now.

## Memory

You should have to say things only once. When you correct Teletraan I or tell it how you want something done, or when it finds out the hard way how your project works, it keeps a short note. Every agent in that project reads the notes before it starts, on Claude Code, Codex, Gemini and the free AIs. Only Perplexity doesn't get them, because it works in its maker's cloud.

- **You see each note** the moment it is made, with a button to forget it. **Memory**, or the key `I`, shows them all.
- **Add your own** there, with `/remember` in a terminal, or out loud: "Remember that prices are in cents."
- **A note counts in one project**, until you press **Use in all projects**. So what an agent picked up in one place never gets into the others by itself.
- **A note can't allow anything.** It is only something to know, and what you say now comes first.
- **Notes are kept on your computer**, in `~/.teletraan/memory`. Your tools read them along with your project, so anything that looks like a password or a key is refused.

## A job from start to finish

```text
> The invoice total is wrong when a discount is over 100. Fix it, and bring the README up to date
Teletraan | I'll have one agent fix the total and add a test, and another update the README.
Teletraan starts Heron (claude): Fix the invoice total for discounts over 100 in src/invoice.ts ...
Teletraan starts Swift (codex): Bring README.md up to date with the commands in src/cli.ts ...
Teletraan waits for Heron and Swift.

#1 Heron asks for a command outside its limits
  | docker compose up -d db
  It says: The tests need the database
  /approve 1   or   /refuse 1 <why>
> /approve 1

Swift is finished. It changed 1 file.
Heron is finished. It changed 2 files.
Teletraan | Both are in. A discount over 100 made the total negative, and it now stops at zero. I ran
Teletraan | the tests on the result, and all 48 pass. The README now covers all nine commands.
Teletraan is finished. It changed 3 files.

What next? Type a number, or say what you want done.
  1  See what changed     /changes
  2  Merge it into main   /merge
  3  Add a test for discounts below zero
  4  Show the discount as its own line on the invoice
> 2
Merged teletraan/teletraan-1f0c52aa into your branch. To take that back, type: /undo
```

You can write to Teletraan I at any time, also while it works.

### What comes next

After each job you get a list like the one above, in the app and in the terminal. First come the things that are waiting for you, such as changes to look at, a merge that you can push, or a build that failed. Then come up to three ideas that Teletraan I had while it worked on your project. Press the number, and it does that.

### Autopilot

With autopilot, Teletraan I goes on by itself with its own best idea each time it is finished. Press **Auto** in the app, type `/auto`, or start with it: `teletraan --auto 5 "Bring the tests up to date"`.

- It takes 5 steps, or as many as you say. Before each one it tells you what comes next and waits 10 seconds, so that you can stop it or pick something else.
- Every step gets a commit of its own, on Teletraan I's own branch. Nothing gets into yours before you merge.
- When a build fails on GitHub, it sees to that first. While one runs, it waits for the result before it ends.
- It never approves, merges or pushes anything. A request that waits for 5 minutes is refused. Teletraan I then goes on without it, and tells you what it left for you.
- When the plan of one tool is used up, it goes on with the other tool, or waits until there is something left again. Free AIs only take over if nobody can say when that is, and only those that cost nothing.

### Builds and pushing

If your project is on GitHub, Teletraan I shows what GitHub Actions and other services run for your branch, and tells you when something fails. It asks through [GitHub's own program](https://cli.github.com), `gh`. You sign in to that one once, also from the app, and Teletraan I never sees the login.

- **Fix it** hands what failed to Teletraan I. The logs go into a file that it can read, so it can look for the reason in all of them and not only in the last lines.
- **Push** first shows which commits go out, and says so if they change what GitHub runs with the keys of your project. Then you press once more. It works like your own `git push`, with your own sign-in and your own hooks. It also works for projects that are not on GitHub.

### Commands

Anything that starts with a slash is a command. The app has them too, under **Command**:

| Command | What it does |
| --- | --- |
| `/next` | What you can do now |
| `/auto [steps]` or `/auto off` | Turns autopilot on or off |
| `/approve <number>` | Allows one request, once. If it looks hard to undo, it asks again. With `--always`, the same command needs no more asking until the job is done. |
| `/refuse <number> [why]` | Says no. The agent is told why. |
| `/forget` | Has agents ask again about the commands that you allowed every time. |
| `/race <task>` | Has two agents do the same task, and takes the better result. Without a task, it shows [how the race goes](#race). |
| `/remember <text>` | Has every agent in this project know something from now on |
| `/memory` | What Teletraan I [keeps in mind](#memory), and how to change that |
| `/status` | Every agent, and what needs you |
| `/changes [name] [file]` | What Teletraan I changed, or another agent |
| `/merge [name]` | Puts those changes into your folder. With Git, that merges them into the branch you are on. |
| `/undo [name]` | Takes back what you merged last. What you did since then stays. |
| `/keep [name]` | With Git: only commits them, to a branch of their own |
| `/push` | With Git: shows what a push of your branch would send. `/push --yes` sends it. |
| `/builds` | What GitHub runs for your branch, and how it went |
| `/fix` | Has Teletraan I fix what failed there |
| `/show [name]` | One agent, and what it did last |
| `/tell <name> <message>` | Writes to one of the agents yourself |
| `/stop <name>` or `/stop all` | Stops now, and keeps the files. Stopping Teletraan also stops its agents. |
| `/launch <task>` | Starts one agent yourself, without the coordinator. `--tool codex` picks the tool. |
| `/resume` | Carries on with what you did here last time, also after a crash |
| `/clean` | Deletes old copies whose changes you kept |
| `/log [words]` | Searches everything that happened |
| `/tools` | Which tools are installed, what each is signed in with, and how much is left of your plan |
| `/use <tool>` | Runs Teletraan I and new agents on this tool. What it is working on goes along. |
| `/pool` | [Free AIs](#free-ais) that work for you, and those that could. `/pool add <name>` connects one, in a terminal. |
| `/install [tool]` | Gets a tool, with its maker's own installer |
| `/login [tool]` | Signs in, in each tool's own program. `/login github` is for your builds. |

You can also give a goal or a command straight away, such as `teletraan "Fix the failing tests"` or `teletraan log npm`.

Four agents work at once, and the rest wait in line. Each may work for an hour on one message, not counting the time it waits for you. Change this with `teletraan --agents 6 --minutes 90`. After 20 tasks and messages to its agents, Teletraan I stops handing out work until you write again, so it can't use up your plan by going in circles. Each step of autopilot has the same limit.

With Git, a copy starts from your last commit, so commit first if an agent should see your latest changes. Once you have merged what Teletraan I made, its next job starts from your newest commit. Without Git, it starts from your folder as it is at that moment.

Agents on Claude Code and Codex download public packages by themselves. That works for npm, pnpm, Yarn, Bun, pip, uv, Cargo, Go and Ruby. They ask for private ones that are not in your cache yet, and for other kinds, such as Maven or NuGet. On Windows, Codex asks before every download.

## What an agent can do

| | Without asking | Only after you approve it |
| --- | --- | --- |
| Files in its own copy | Read and change | |
| Your repo's Git data | Read | Commit, push, change branches |
| A folder that is too big to copy | See names, sizes and dates | Get a copy of a file or folder in it |
| Development tools in your home folder | Read | Change |
| The rest of your home folder, such as keys, documents and other repos | | Read or change |
| Public packages | Download | |
| The rest of the network, other programs, Docker | | Everything |

- **Commands don't ask as long as the sandbox holds them.** So agents only stop for things that matter.
- **You see exactly what would run** outside them, on which agent's behalf, and the agent's own reason. An approval covers that one request. When a command comes up again, you can allow it every time until the job is done, but never one that looks hard to undo.
- **An approved command runs with your own rights.** It is not limited any more, and it can run scripts that the agent wrote.
- **Only you can approve.** Teletraan I runs under the same limits as its agents, and it can't answer a request for them.
- **No answer means no.** Without a person at the app or a real terminal, every request is refused.
- **Your own settings don't loosen this.** Your Claude Code settings, hooks, skills, plugins and MCP servers are not loaded, and neither are the repo's. For Codex, your model and sign-in settings count, but your approval, sandbox, hook and MCP settings don't.
- **Free AIs have the limits of Codex**, because they work through its program. A service in the free pool sees what its agent reads and the [notes](#memory), but no key and no list of your folders.
- **Gemini and Perplexity have other limits.** Gemini asks before every command, also to download packages. Perplexity asks before each use, and reaches nothing on your computer. More is in [docs/subscriptions.md](docs/subscriptions.md).
- **Everything is logged** in `~/.teletraan/audit.jsonl`, on your computer only. The log holds commands and answers in full, which can include secrets, so treat it as private. Teletraan I itself has no telemetry.

### Limits to know about

- The walls around an agent are the sandboxes of Claude Code and Codex, and the containers of Windows 11. They stop mistakes and most attacks, but their makers don't promise that they stop everything.
- On Windows, agents need Windows 11 from version 24H2 on, with all of its updates, to work on their own. On an older Windows, they ask before every command, and autopilot gets little done without you. In [WSL](https://learn.microsoft.com/windows/wsl/), they work as on Linux.
- On Windows 11, installs with pnpm, and of projects that are made of several packages, make links between folders. Agents of Claude Code can do that by themselves if you turn on Developer Mode in the settings of Windows. If it is off, they ask you before such an install. With Bun, they always ask.
- What an agent reads goes to its provider's model, as in the provider's own app.
- A package can hold harmful code. In an agent's copy the sandbox holds it, but not once you install it yourself. When a job changes your packages, what GitHub runs, or a Git hook, `/changes` and the app tell you where to look before you merge.
- Files that hold keys are found by their names. A key in a file with an ordinary name goes into the copy, as with Git.
- Treat an agent's copy like a download: look at its changes before you run them or open the folder in an editor.

The design is in [docs/spec.md](docs/spec.md).

## Work on Teletraan I

```sh
git clone https://github.com/NeuralDEEPnet/teletraan-i
cd teletraan-i
npm install
npm test
npm run app
```

The tests drive the real app, Claude Code, Codex and Antigravity against a scripted stand-in for the models, so they need no account and cost nothing. On Linux, those for keys need a keychain: `dbus`, `gnome-keyring` and `libsecret-tools`. Claude Code must be on your `PATH`. The Antigravity tests are skipped if `agy` is not.

## License

[Apache 2.0](LICENSE). Claude Code, the Claude Agent SDK, Codex, Antigravity and the Perplexity CLI have their own licenses and terms. This project is not affiliated with or endorsed by their makers.

What it takes to talk isn't part of this project. The app gets it from its makers when you ask for that:

- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) runs the models below. Apache 2.0.
- [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) by NVIDIA understands you. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The makers of sherpa-onnx [made it smaller](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8).
- [Silero VAD](https://github.com/snakers4/silero-vad) notices when you talk. MIT.
- [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) by Supertone speaks. Its code is under MIT, and its model under OpenRAIL-M, which says what nobody may use it for. The makers of sherpa-onnx [made it smaller](https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11), too.
