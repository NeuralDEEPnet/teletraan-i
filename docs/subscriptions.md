# Using the subscriptions you already pay for

The aim is one place that works with all of them, without API keys, and without wiring up each one by hand.

The short answer: most of them now have an official program that runs on the same subscription as the website. Teletraan I starts that program and talks to it. You sign in once, in the provider's own window. Nothing has to click through a website.

## Three routes, best first

1. **The provider's own program.** Teletraan I starts it, gives it tasks, shows what it does and passes its questions on to you. This works today for Claude Code, Codex (ChatGPT), Antigravity (Gemini) and Perplexity.
2. **The provider's app connects to Teletraan I.** Some apps can use outside tools through the [Model Context Protocol](https://modelcontextprotocol.io). Then you could ask Teletraan I for things from inside that app. Not built yet. It needs an address that the provider can reach over the internet, so it needs care.
3. **You press Send.** For a service with neither: Teletraan I opens its website in your own browser with the question ready to paste. You send it, and copy the answer back. Not built yet. A person does the sending and the copying, but some terms also limit copying by hand, so check them for each service first.

## Why not a robot that uses the websites

Because it could cost you the account. These are the rules as we read them on 22 December 2026. This is not legal advice, and terms change, so check them again before building on them.

| Service | What its terms say about automated use | Official program on the subscription |
| --- | --- | --- |
| [ChatGPT](https://openai.com/policies/eu-terms-of-use/) | No "automatically or programmatically extracting data or Output" | Codex |
| [Claude](https://www.anthropic.com/legal/consumer-terms) | No access "through automated or non-human means, whether through a bot, script, or otherwise", except with an API key or permission | Claude Code |
| [Perplexity](https://www.perplexity.ai/hub/legal/terms-of-service) | No "robot, spider, crawler, scraper, or other automatic device" that extracts or copies information | Perplexity CLI, on Pro and Max |
| [Grok](https://spacexsi.com/legal/acceptable-use-policy) | No "unauthorized automated or non-human means, whether through a bot, script, or otherwise" | Grok Build |
| [Gemini](https://policies.google.com/terms) | No automated access against the site's machine-readable instructions | Antigravity CLI, which Google [allows other programs to call](https://antigravity.google/docs/faq) |

It would also break each time a website changes, and it would give a robot your signed-in browser.

What the official programs don't allow either: taking their sign-in and using it in another program, sharing one account, or switching accounts to get past a limit. Teletraan I does none of these.

## Gemini, through Antigravity

`src/providers/gemini.ts` drives Google's own, unmodified [Antigravity CLI](https://antigravity.google/docs/getting-started?tab=cli) over the [Agent Client Protocol](https://agentclientprotocol.com). `src/providers/acp.ts` holds everything that is not special to Google.

- **It uses the same sign-in as Antigravity itself.** So if you use that already, there should be nothing left to do.
- **Edits in its own copy** need no approval. We decide that ourselves, after following links. Hidden files and `_agents` folders are left out, because they can make Antigravity start programs.
- **Everything else asks**: every command, also to download packages, every edit and read outside the copy, and every script that runs other agents.
- **A command that you approve runs with your own rights.** Antigravity has [a sandbox](https://antigravity.google/docs/sandbox?tab=cli), but we leave it off. When we tried it on Linux, a command in there could not write in the copy, use Git, or find a Node that is not among the system's own programs. So nearly everything you approved would fail, and then ask you again to run outside. It also switches itself off, without a word, where the system doesn't allow one.
- **"Every time" covers one command word for word**, with all the settings that Antigravity gave with it.
- **Your own Antigravity permissions don't count here.** It gets settings of its own, because we found that "always proceed" in your settings would otherwise apply here too.
- **A repo that makes Antigravity start programs** (`.agents/hooks.json` and the like) is shown to you in full before anything runs.
- **Your own hooks still run**, from `~/.gemini/config`. They can't approve anything.
- **Web search does not ask.** What it searches for goes to Google, as its model requests do.
- **If something ran without asking**, the run is ended and you are told. This is a tripwire, not a wall: by then it has happened once.
- **In a folder that is too big to copy**, such as a whole drive, it gets the parts that Teletraan I has. It can't ask you for others by itself.
- **It can't be the coordinator yet.** It works for one that runs on Claude Code or Codex. Autopilot doesn't hand the lead to it either.
- **It reads the notes** that Teletraan I keeps for later jobs, like every agent on this computer. But it doesn't race and takes no pictures, because Teletraan I's own tools don't reach it yet.
- **It doesn't show what is left of your plan yet**, and neither does Perplexity.

## Perplexity

`src/providers/perplexity.ts` drives the [Perplexity CLI](https://github.com/perplexityai/perplexity). It does research in Perplexity's cloud and comes back with an answer and its sources. It can't see your files or your computer.

- **Each use asks first**, and shows the full question, because it leaves your computer and uses your plan's Computer allowance or credits. You can't allow it every time.
- **It doesn't get the notes** that Teletraan I keeps for later jobs. They would leave your computer without you seeing that.
- **What it asks for on the way is refused**, such as using your mail or files.
- **Stop also stops it in the cloud**, so it doesn't work on and use credits.

## Others that speak the same protocol

The [registry](https://agentclientprotocol.com/registry) of the Agent Client Protocol lists about 45 programs. Each needs a file as short as `src/providers/gemini.ts`, and its own search for ways it could act without asking. We don't add one before that is done.

| Program | What we tried on Linux | What is missing |
| --- | --- | --- |
| GitHub Copilot CLI 1.0.129 | A full task with a stand-in model | A repo's `.github/hooks` can approve everything without asking, so that must be blocked first |
| Grok Build 1.0.118 | Starting it, up to the sign-in | The safety check |
| Mistral Vibe 3.2.4 | Starting it, up to the sign-in | The safety check |

## What was tested

- **Antigravity 1.5.32**: the real program against a scripted stand-in for Google's model, on Linux, macOS and Windows. It updates itself, so yours is probably newer. The tests also passed with 1.6.1 on Linux, and with 1.6.3 on Windows.
- **Perplexity**: the real program only while signed out, on Linux and Windows. Everything after that against a scripted program that follows Perplexity's documentation, on all three systems.
- **Installing, and opening the page to sign in on**: with the makers' own programs for both, from the app, on Linux and Windows.
- **Not tested**: any real account, real model or real sign-in.
