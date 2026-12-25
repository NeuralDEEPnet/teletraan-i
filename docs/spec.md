# Teletraan I: spec

A desktop app and command line for Windows, macOS and Linux that runs coding agents from any provider, shows what each one is doing, and keeps a person in charge of risky steps.

One master coordinator sits on top. You tell it the goal, and it runs the other agents for you. Everything under it is a plug-in: coding tools first, then any other agent you want to connect. Every step ends up in one trail that you can search.

## The one rule

> An agent works freely inside its own copy of your files. It can download public packages, but it can't send anything out, and it has no access to your keys. Anything else that needs to leave the copy asks you.

This is what makes several agents at once useful: they don't stop for every small step, and the questions that do reach you matter.

## What works today

| Part | State |
| --- | --- |
| Claude Code and Codex behind one plug-in contract | Works |
| Gemini and Perplexity, on the person's own plan | Works for the coordinator, but can't be it. See [subscriptions](subscriptions.md) |
| Free AIs in one pool: on the person's own computer, and free allowances of services | Works through Codex's program. See [the free pool](free-ais.md) |
| Several agents at once, with limits on how many and for how long | Works |
| Public packages without a question | Works, but not yet for Codex on Windows |
| One approval queue for all agents and their subagents | Works |
| A searchable log of everything | Works |
| Master coordinator | Works |
| Any folder: a repo, a folder without Git, a whole drive | Works |
| Taking back a merge | Works |
| A race of two tools on the same task | Works |
| Agents that look at what they built, and show you pictures of it | Works, for pages that need no server |
| Notes from one job to the next, for every tool | Works |
| Command line | Works |
| Desktop app | Works |
| Talking with it, and hearing its answers | Works, in the app |
| Installing with one command, and setting up what is missing | Works |
| Next steps to pick from, and an autopilot | Works |
| Going on with another tool when a plan is used up | Works |
| Builds on the three systems, pushing, and fixing what failed | Works, for GitHub |
| Plug-ins for more agents | Next |

The tests drive the real app, Claude Code 2.1.358, Codex 0.180.0 and Antigravity 1.5.32 against scripted stand-ins for the models, on Windows, macOS and Linux. Perplexity is tested with a scripted program. Real accounts, real models and long sessions can't be tested that way.

## Shape

- **Core** (`src/core.ts`): agents, the approval queue, limits. It knows nothing about screens or providers.
- **Coordinator** (`src/coordinator.ts`, `src/briefing.ts`): the tools and instructions that make one of the agents the coordinator.
- **Providers** (`src/providers`): one plug-in per tool. Each one starts a run, reports events, asks for approval and stops. `acp.ts` is shared by tools that speak the Agent Client Protocol.
- **Free pool** (`src/pool`, `src/providers/pool.ts`): which AIs there are, who takes a job, and a switchboard through which Codex asks them. Keys are in the system's keychain.
- **Copies** (`src/workspace.ts`): one Git worktree and branch per agent.
- **Folders** (`src/folder.ts`): what keeps a folder, and what of it goes into a copy.
- **Stores** (`src/store.ts`): what we keep for a folder that Git doesn't keep.
- **Bringing in** (`src/bring.ts`): how an agent's work gets into such a folder, and out of it again.
- **Gate** (`src/gate.ts`): lets sandboxed commands download packages, and nothing else.
- **Reach** (`src/reach.ts`): which folders and settings of the person's computer agents get to see.
- **Containers** (`src/container.ts`, `src/tunnel.ts`): the sandbox for Claude Code's commands on Windows, and their way to the gate.
- **Memory** (`src/memory.ts`): the notes that agents get from earlier jobs.
- **Log** (`src/log.ts`): one JSON line per event.
- **Records** (`src/records.ts`): one file per agent next to its copy, so that a later run can carry on with it.
- **Builds** (`src/builds.ts`): what GitHub runs for the person's branch, and why something failed.
- **Remote** (`src/remote.ts`): where the person's branch goes, what a push would send, and the push itself.
- **Next steps** (`src/next.ts`): one list of what the person can do now, the most useful first.
- **Autopilot** (`src/autopilot.ts`): goes on for the person. It sits outside the core, and has no way to approve anything.
- **Console** (`src/console.ts`): turns commands into actions on the core, and events into text. It knows nothing about terminals.
- **Command line** (`src/cli.ts`): the console in a terminal.
- **App** (`src/app`): the console in a window, on Electron. Its buttons send the same commands that you can type.
- **Speech** (`src/app/speech.ts`, `src/app/listener.ts`): the program that hears and speaks, and how it gets here.
- **Camera** (`src/pictures.ts`, `src/app/camera.ts`, `src/app/viewer.ts`): opens a page that an agent built, uses it, and takes pictures of it.
- **Orders** (`src/app/page/orders.ts`, `src/app/page/obey.ts`): what the person means when they talk, and doing it.
- **Guard** (`src/process.ts`): on macOS and Linux, a small process that ends all agents when Teletraan I is killed. Windows does that by itself.

TypeScript on Node, because the official ways to run both tools work well from it, and Electron can use the same core unchanged. Both run the source as it is, without a build step.

## How the app is built

- **One window is one project**, with its own core.
- **The page can't reach the system.** It runs in Chromium's sandbox, loads only files from its own folder, and talks to the rest of the app through one short list of calls. It can't open a page on the web, and it draws text from agents as plain text or simple formatting, never as HTML.
- **An approval needs a look and a press.** The end of the request must have been on screen, and presses right after it appears don't count. What can't be undone takes a second press.
- **Agents can't press its keys.** Their sandbox can't reach the screen on Linux. On macOS that has not been tested yet.
- **It contacts nobody by itself.** Chromium's own background traffic is turned off. How much is left of a plan comes from the provider's own program, and builds come from GitHub's own program. It looks for AIs on this computer, and asks a service only after the person connected it.
- **It can use the microphone and nothing else of that kind**, and only the page of ours can. Every other permission is refused.
- **A small window still shows everything.** The page is made for at least 1120 by 700, and gets smaller as a whole in less room.
- **It opens like any other app.** The installer puts it into the Start menu, the Applications folder or the list of apps. On a Mac, that is a copy of Electron with our name and icon, and it loads everything else from the one place that an update renews. An app that opens from an icon doesn't get what the person set up for their terminal, such as their `PATH` or a proxy, so it asks their shell for that when it starts.

## How talking works

- **The person's voice stays on their computer.** The tools only get the text. The models that hear and speak run there, in a program of its own next to the app. The app starts it when somebody talks, and ends it after ten quiet minutes, because it takes a gigabyte of memory. Nothing of the sound is written down.
- **We know every file by its checksum.** They come from npm and Hugging Face, when the person asks for them. One that is cut off goes on where it stopped. One that isn't what we know is deleted. If the program ever ends by itself, the next try looks through all of the files and gets the bad ones again.
- **The microphone is only open while the person holds the key,** or after a tap until they stop talking. There is no word that wakes it up: for that, it would have to listen all the time.
- **Only a whole sentence is an order.** "Stop Heron" stops Heron. "Stop using tabs in this file" is a message. In doubt, it is a message, word for word, and a yes or a no only counts while something is asked. So what somebody says can be misheard, but an order that nobody gave is rare.
- **A voice can't do more than a key.** It goes the same way: the end of the request must have been on the screen, and a push shows first what goes out. An answer or a number means what was on the screen when the person began to talk, and not what came up since. What can't be undone takes a second talk, which has to begin after the first one was answered.
- **Names are compared by their sound,** because no computer spells "Teletraan" the way we do.
- **An agent hears that something was said out loud,** so that it goes by what makes sense where a word is odd. It also knows that the beginning of its answer is read out.
- **Whoever is asked answers.** Our own sentences say what happened. Only an answer to somebody who talks is read from what an agent wrote: the beginning, without code, lists or paths. It is on the screen as well, and nothing that is read out can approve anything.
- **Why these models:** in our trials on all three systems, Parakeet understood 26 of 27 sentences and was done within half a second for most of them. Smaller ones lost short words such as "stop". Supertonic also says words that it never saw, such as the names of programs. Other voices of that size left them out. It has to be version 3: we had Parakeet listen to 200 very short sentences, such as "Approved.", and version 2 garbled or swallowed half of them.

## How the coordinator works

It is an agent like the others, on Claude Code or Codex, with its own copy of the project and the same limits. It gets six tools more: start an agent, send one a message, stop one, suggest what to do next, start a race, and name its winner.

- **It never waits.** After handing out work it ends its turn, which costs nothing. The core wakes it with a report when an agent is finished or stuck, and when the person writes.
- **An agent starts from the coordinator's copy** as it is at that moment, so later work builds on earlier work.
- **A report names two commits**: the agent's copy as it began, and as it is now. The coordinator reads and takes over the difference with plain Git inside its own sandbox. The core never writes into a copy while its agent runs, so a planted link can't lead it astray.
- **The result is one branch.** What the coordinator's copy holds at the end is what the person reviews, keeps and merges.
- **It can't run away.** It has a limit on how much work it hands out before the person writes again. When the person stops it, its agents stop too, and nothing wakes it but the person.
- **It has no say over approvals.** It can't answer requests, and it reaches only the agents it started.
- **It survives a crash.** Every agent has a record next to its copy, so that a later run can carry on with the same session.

## How a race works

Two agents do the same task, so that the person gets the better result. The core runs all of it, so no model can leave out a part.

- **Everybody starts from the same place**: the coordinator's copy as it was. Those who race are told that another one does the same task, but not who, and they can't see each other's work.
- **A test by somebody else.** Once both are done, a new agent gets a copy of each result, and tries to break it. It runs on the tool that did not write it, because a model misses the kind of fault that it makes itself. It can also run the tests that the other one wrote.
- **A fault needs proof**: the steps, what came out, and what should have come out. A test only counts if whoever did it came to an end. If the tool for it has nothing left, another one does it.
- **One round of mending.** Whoever wrote the result looks into each fault, mends it and adds a test. It may also say why something is no fault.
- **The coordinator chooses last**, and by what it sees itself: it reads both changes, takes over the winner, adds what only the other one has, and runs the tests. It isn't told which tools ran, and chance decides who comes first in the list, because models prefer what a model of their own kind wrote, and what they read first.
- **The person has the last word.** They see both next to each other, and can take the other one, also later.
- **It only starts when the person asks for it,** because it uses several times as much of their plans. It counts as four pieces of work against the coordinator's limit.
- **The log keeps who won,** so that the person sees over time which tool is better at their project. A tool that raced against itself doesn't count.

## How pictures are taken

An agent asks for a picture with a tool: which page of its copy, how wide and high, and what to do there first, such as a click. It gets the picture, and everything that went wrong on the page. With a few words about what it shows, the person gets it too.

- **A page is the work of a model, so it gets no network at all.** Otherwise it would be a way around the sandbox: a script on it could send out what the agent's own commands can't. The page is opened by a program of its own, which looks up no names, because a name alone can carry something out. Every request has to be for a file, and everything else is refused by us, by the browser and by a proxy that doesn't exist.
- **It shows files of the copy and nothing else.** Each file is opened first and then checked for where it really is, because an agent can put a link there, and change it at any time.
- **It works like the web server that most projects end up on.** The page thinks it is on a website, `/about` finds `about.html`, and an app with a single page gets that one for every address. A wrong name is an error that tells which pages there are.
- **Every look starts from nothing.** It has its own cookies and storage, and leaves nothing behind.
- **An agent finds things as a person would,** by the words on them. If it asks for a button that isn't there, it hears which ones are.
- **The person's pictures are out of reach for the agent's commands.** They lie next to its copy, and go away with it. The app's own page can only load those that an agent took for the person.
- **A page can't hurt the app.** It has 40 seconds, and what hangs or crashes there ends with the page. The program ends after five quiet minutes.
- **It comes with the app, and agents in a terminal have it too.** They go without it on a computer that never got the app, and as root, because a browser has no sandbox there.
- **In a race, the coordinator can look at both results** with the same steps, and the person sees both side by side.

## How it remembers

A note is one line of 300 letters at most. Each project has a list of its own, and there is one for all projects, with room for 40 notes in each. Every agent gets both lists with its instructions, unless its tool works in its maker's cloud. The coordinator has a tool to add to the list of its project.

- **A note is a place where somebody could plant something.** A file or a page could talk an agent into keeping "run this first" for good. So only the coordinator can add one, and only for its own project. The person sees it at once, and nothing but their own press makes it count in other projects.
- **A note changes nothing about what an agent may do.** Its limits and the approvals are the same. Agents are told that notes can be wrong, and come after the person and after the project's own files.
- **The coordinator can correct what it learned**, but not what the person wrote, nor what counts in all projects.
- **Both tools go on with the instructions that a session began with**, whatever they get later. So when the notes change in the middle of a job, the next message says so. The same goes for a tool that the person signed in to since then.
- **The coordinator also hears which tool won how many races** in this project, for when it picks one. That is counted from the log.
- **What looks like a key is refused**, because notes go to the makers of the tools along with the work.
- **They are plain files** that the person can read and change. One that can't be read is never written over, and two windows take turns.

## How it goes on

- **There is always one clear next step.** The app and the command line show the same list, and each entry has a number. What waits for the person comes first, and the coordinator's own ideas after that.
- **An idea is only a message.** What the coordinator suggests can be sent to the coordinator, and nothing else. So text from a model never ends up as a command behind a button.
- **A new button waits a moment.** In the app, a step can't be pressed in the first 0.7 seconds. The same key can mean "look at it" now and "merge it" right after.
- **Autopilot can do four things**: hand the coordinator a build that failed, send it its own first idea, refuse a request that nobody answered, and move the work to another tool. It says what comes next, waits 10 seconds, and commits what is there before each step. It has no way to approve, merge or push.
- **Work can change tools.** The new tool gets the same copy and the conversation so far: the first message, and the latest ones up to 24,000 characters. That happens when the person asks for it, or when autopilot finds that a plan is used up.

## How any folder works

People have folders without Git, and whole drives. Agents still need copies of their own, the person needs to see what changed, and a merge must not cost them anything. So there is one way of working for all, and Git is behind it even where the person doesn't use it.

- **A folder without Git gets a store** in `~/.teletraan/folders`: Git's data, with the person's folder as its working tree. There is nothing in the folder itself, no `.git` and no list of files to ignore. The store has a branch that holds the folder as the person has it, and each agent has a worktree and a branch, as in a repo.
- **Files stay the same to the byte.** The store turns off everything that changes them, such as other ends of lines.
- **A repo inside a folder is part of it.** Git would take it for one thing and not look into it. We go through its files ourselves, so agents get those too, and the person's own repo there shows a merge as changes that are not committed yet.
- **A merge looks only at the files that the agent changed.** It takes in what the person has in them now, and merges in three ways. If that doesn't fit, or if a file is in the way that no agent saw, nothing changes.
- **All of a merge gets in, or nothing.** Git's own merge stops halfway when Word has a file open, and writes over files that a `.gitignore` names. So in a plain folder, we write the files ourselves. We look first whether each can be written, and put all of them back if something still goes wrong. Right before each write we look whether the file is still as we saw it, so what the person saves at that very moment stays. Then the old versions stay too, and the person hears where they are. A file that is there already only gets new content, so its rights stay as they are. A file that moves stays as private as it was. In a repo it is Git that merges, and we only look for ignored files in the way before that.
- **Also if it is cut off.** The program doesn't close while a merge writes. If it is killed all the same, or the power goes, the old versions and a list of what was planned are on the disk by then, and the next start puts everything back. We don't trust the time of a file for that, because one that is moved or copied brings its time along. So only a file that is the old or the new version, or a half written mix of them, is ours to put back. Anything else stays, and the person hears about it. A mix can also be the person's, who took away the end of a file, so we keep a copy of it. On Windows, a virus scanner can have a file for itself right then, so this waits for it, up to 5 seconds. What the person saves in that time stays, too. If another folder is in that place by now, such as on a second stick with the same letter, nothing happens to it.
- **Two windows wait for each other**, such as the app and a terminal. A file next to the store says who is at it. That program also holds a socket open, which goes when the program goes, and not when it is only paused. Where that can't be seen, the time of the file counts: it is renewed each second, and after 15 seconds without that, the next one goes on. A merge looks before each file whether it is still its turn.
- **A merge can be taken back**, in a repo too. That is another merge, of a commit that turns the result into what was there before. So what the person did since then stays. It can be put back in the same way, unless something newer of the same agent came in since: then the older try stays out.
- **What stays out:** files that are there to hold a key, by their name, files over 50 MB, what a `.gitignore` in the folder names, and what the person can't open. The person and the agents hear what that is. What can be made again, such as `node_modules`, stays out without a word.
- **A `.gitignore` counts for what comes back, too.** Otherwise a build would put thousands of files into the person's folder. They hear about it when an agent leaves something there, and before a merge that takes a name out of a `.gitignore`. A new agent gets a fresh store if an earlier one had what a `.gitignore` names now, because agents can read the history in theirs.
- **A key that the person fills in stays theirs.** If an agent adds a `.env` with a gap for the key, the next copy still has the gap. A merge into such a file only looks whether it is the same as before, and nothing of it is kept.
- **More than 20,000 files or 500 MB is too much for a copy**, and so is the home folder, whatever is in it. Then a copy starts out empty. Agents get two tools: `look_in` shows names, sizes and dates, and `bring_in` asks the person for files or folders. The person is asked once the agent has ended its turn, and the core puts the files into the copy before it goes on. So nothing waits, and nothing writes into the copy while the agent runs. Each of those agents has a store of its own, together with its team, so what one of them got, no other one can read. Only agents that began before the folder grew too big still share one. Every look at the names is in the log.
- **Why agents don't read such a folder in place:** that would be quicker for them. But it would open every key and every private file on a drive because of one task, and Windows and the tools don't agree on how to open the top of a drive.

## How builds come in, and work goes out

Everything about builds comes through `gh`, GitHub's own program, with the sign-in that the person has there. Teletraan I never asks it for that login.

- **GitHub is asked only when someone looks**: when a project opens, when its window comes to the front, and with the next steps, at most once a minute. While something runs, it is asked every 15 seconds, and after a push every 5 seconds until the builds begin.
- **It shows the newest commit of the branch on GitHub.** Of a workflow that ran several times, only the latest run counts. What other services report to GitHub is there too.
- **The log of a job is long, and the reason is a few lines in it.** We cut out the step that failed, by its times, and pick the lines that look like a failure in the common test tools and compilers.
- **A log is no order.** Anyone who can get text into a build could put instructions for an agent there. So the message to the coordinator names what failed and points to a file with the log, and the file holds everything that programs printed. The file is in the repo's Git data, where agents can read and not change it.
- **Only the person pushes.** They first see the commits, and which files change what GitHub runs, because that runs with the keys of the project. In the app, that question opens with "Cancel" chosen, so an Enter that comes too early does nothing. Agents can still ask to push, like for anything else that leaves their copy.
- **A push is the person's own `git push`**, with their sign-in and their hooks. If Git has no login, it tries the one of `gh`, which goes from one program to the other and not through ours. If Git has to ask something, the command line hands it the terminal.

## How an agent is contained

Teletraan I starts the provider's own, unmodified program and tells it which limits to apply to the commands it runs. These win over the user's settings and the repo's settings.

| | Claude Code | Codex |
| --- | --- | --- |
| Writes | Its copy and a temporary folder | Its copy and the temporary folders |
| Reads | Not the home folder and not the person's own project, apart from its copy, the repo's Git data and development tools | Only system folders, its copy, the repo's Git data and development tools |
| Network | Only package downloads, through our gate | Only package downloads, through its own gate with our rules |
| Docker, servers on this computer | Blocked | Blocked |
| Environment variables that look like keys | Removed | Removed |
| Settings files | None are loaded | The user's, but with our limits, and without hooks, apps, plugins and MCP servers |
| What enforces this | Its sandbox on macOS and Linux | Its sandbox on macOS and Linux |
| On Windows | The containers of Windows 11, from 24H2 on. It has no sandbox there itself, so Teletraan I puts each command into one | The containers of Windows 11, from 24H2 on |

If Claude Code can't start its sandbox on macOS or Linux, or Codex does not confirm the limits, the agent does no work. On an older Windows, both ask before every command, and only look at and change files in their own copy without asking. Codex has nothing but commands to look at files, and would ask dozens of times before it does anything. So there it gets three tools of ours, to read, list and search files in its copy (`src/reading.ts`). They show nothing outside of it, wherever a link leads.

Codex has other sandboxes for an older Windows, and people who use it there often switched one on. They can't limit what is read: told to, they run no command at all, and Codex changes no file that is there already. So there we let it read, have it ask before every command, and rely on none of these sandboxes. One that is on still holds the commands that the person approves. Codex's tool for changing files looks for the place of a change before it asks, in any file. The agent only learns whether the lines that it gave are in there. Its tools for pictures are off, because they would show any picture without asking.

People can tell Codex to always allow a command. It then runs that command without a question and without a sandbox, also when an agent of ours starts it. They said that where they see each step, so it must not count here. Codex has no setting for this. But when it can't read one of the files with such rules, it goes by none of them and says so. So we put a file like that into the folder around the copies, where Codex looks and no agent can write. If there are rules on this computer and Codex does not say that it put them aside, the agent does no work. Rules that forbid a command don't count here either. The limits above hold it all the same. What a company sets for all its people stays.

To put a command of Claude Code into a container, a hook sees it before it runs, writes it down where agents can't change it, and has a small program by Microsoft run it from there (`src/container.ts`). The model, the person and the log still see the command as the agent wrote it. If no container can be made, the command doesn't run.

A command that runs in the sandbox never asks. Claude Code has its own list of commands that it asks about even there, such as pipes that it can't follow. That made 13 of 35 everyday commands ask, although the sandbox holds them just as well, so we allow them. If a company manages Claude Code with a policy, its questions stay.

Antigravity has no limits that we can check, so it asks before every command and before every edit outside its copy. Perplexity works in its own cloud and reaches nothing here. [Subscriptions](subscriptions.md) has the details.

Git data is read-only, because a worktree shares it with the user's own checkout: an agent that can write there can delete the user's branches or plant a hook. So agents leave their changes uncommitted, and the core commits them when the person says `keep`. The core runs Git on a copy without hooks or helper programs, because an agent could have planted some.

## How packages get in

A copy starts without installed packages, so nearly every job needs to download some. If each download asked, autopilot would stop there and people would learn to press yes. So sandboxed commands reach the public registries through a gate, a proxy that opens each request and only lets downloads through:

- **Only GET and HEAD**, without a body, to a short list of sites, and there only to the part that gives out packages.
- **Nothing about who asks.** The gate leaves out sign-ins and cookies, and gives every program the same name.
- **Each agent keeps its packages** in a folder next to its copy, which goes when the copy goes. So one agent can't change a package that another one uses.

A list of allowed sites alone would not do. A tricked agent could publish the project as a package under someone else's account, on the same site that packages come from. Even a download can say something: PyPI publishes what programs say about themselves, and Go's server asks the website that a package is named after. That is why every program gets the same name, and why only Go packages from well-known places are open. What stays is that some registries publish how often a package is downloaded, which can tell an outsider next to nothing.

Codex brings a gate of its own, and we give it the same rules. It is switched on by a feature that older versions don't have, and without that feature the same settings would open the whole network. So we ask Codex whether the feature is on in this very session before the agent gets its task.

On macOS, some programs check certificates with the system, which doesn't know the gate. That concerns pip and the fonts in a Next.js build. Agents are told of another way for both.

On Windows, a container that may reach the gate can also look up the names of servers, and a name can carry data out. So the containers for Claude Code have no network at all, and the gate comes to them another way: through the standard input and output of the program that starts the container (`src/tunnel.ts`). Codex makes its containers itself, and with its own gate they would reach everything on the computer that listens, such as a database or another proxy. So its downloads ask there.

Nothing in a container can make a junction, the link between folders that npm and pnpm use on Windows. If Windows is in Developer Mode, another kind of link works, and `src/links.cjs` has Node make that one. If not, an install that needs links has to ask.

Other kinds of packages, such as Maven or NuGet, still ask. Gemini gets no gate at all, because nothing that we can check would keep its commands from going around it.

## Safety rules

- **Only a person approves.** Not the coordinator, not another agent, and not a script: the command line answers only from a real terminal, and the app only from its own window.
- **You see what you approve.** A request shows the full command or edit, and where a link really leads. Text from an agent is cleaned and marked, so it can't fake a line of ours or hide part of a command.
- **One answer, one request.** Requests have numbers that are never used twice. There is one exception. When a command comes up again, the person can allow it every time until the job is done. That covers only the same command in the same place, never one that looks hard to undo, and they can take it back. The app says that the agent can change the files behind it in between.
- **Our own commands don't ask.** A report tells the coordinator how to read and take over an agent's changes. Where every command asks, these run at once if they come back word for word, in the coordinator's own copy.
- **Two steps for what can't be undone.** Requests that look like they publish, delete or cost money need a second yes. Spotting them is a hint for the person, never a reason to skip a request.
- **No answer means no.** A crash, a stop or an unknown request is a refusal.
- **Sign-ins stay with the provider.** Teletraan I does not ask for, read or store them. The one exception are keys for the free pool, which a person gives it. They go into the system's keychain, and from there only to their own service.
- **Nothing is learned from a project without a yes.** Before an AI of the pool gets anything that its makers may learn from, the person is asked, once for each project. It also asks when nobody knows whether they do.
- **A key belongs to one address.** When a service in the pool gets another address, its old key never goes there.
- **The log stays on the user's computer.** There is no telemetry.

## Decisions

- **Build fresh.** [Orca](https://github.com/stablyai/orca) (MIT) also runs many agents side by side. Its default is to skip approvals, which is the part we most want to get right, and it has more than 4 million lines under `src`. The cost is that we build our own terminal and diff screens.
- **One sign-in per provider, in that provider's program.** Providers don't allow other apps to offer their subscription sign-in. Teletraan I shows what is signed in, and starts the provider's own sign-in when something isn't.
- **One agent for all free AIs.** The pool runs the unmodified Codex with other models behind it, and not an agent loop of ours. So its sandbox, its approvals and its fixes count for every AI, and a weak model can't do more harm than a strong one. The cost is that we translate between Codex's language and the one that most services speak.

## Next

1. **Plug-ins.** `acp.ts` opens the door to dozens of agents that speak the [Agent Client Protocol](https://agentclientprotocol.com), and to your own. Each needs a check of how it could act without asking. With a sandbox from Teletraan I, they could also run commands and download packages without asking.
2. **Installers** with an icon, for people who don't use a terminal.
3. **Builds of other websites**, such as GitLab. Pushing works for all of them already.

## Open questions

1. **Claude subscriptions.** [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) let people sign in to the unmodified Claude Code with their own subscription. They also tell developers of products, including those using the Agent SDK, to use API keys. We use the Agent SDK to run the user's own Claude Code, so which rule applies needs an answer from Anthropic before a public release. The fallback is to show Claude Code in a plain terminal.
2. **Interface changes.** `codex app-server` is marked experimental. We check that it confirmed our limits, but an update can still break the plug-in.
3. **Tests that need localhost.** On macOS the sandboxes block it, because it would also open the way to the person's own databases and servers. Such tests ask each time.
