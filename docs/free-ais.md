# The free pool: AIs that cost nothing

Many AIs can be used for free, but each alone is slow, small, or used up after a few questions. The free pool puts the ones that you can use into one place. A job goes to the first one that can take it, and on to the next when that one is used up or doesn't answer. To see it, type `/pool`, or open your tools in the app and press "Set it up".

There are two kinds:

- **AIs on your own computer**, with a program such as Ollama. They have no limit, they work without the internet, and what you send stays on your computer. The pool finds them by itself.
- **Free allowances that services give out**, each with an account and a key of your own. Nothing goes there before you connect them.

Most of these AIs are slower and make more mistakes than Claude Code or Codex. So give them small, clear jobs, and look at what they changed. The coordinator knows this too, and nothing goes to the free pool in a race unless it picks it. A weak AI can also write a file anew when it should only change a line in it. So before it can replace a file, it gets to see what is in there. If almost nothing of a file is left anyway, Teletraan I says so above the changes.

## On your own computer

| Program | How it joins |
| --- | --- |
| [Ollama](https://ollama.com/download) | By itself, once it has a model |
| [LM Studio](https://lmstudio.ai) | By itself, once its server runs. Teletraan I has it load a model with enough room for an agent. It then stays loaded until you eject it there |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | By itself on port 9931 |
| [Jan](https://jan.ai), [Docker Model Runner](https://docs.docker.com/ai/model-runner/) | By itself, on their usual ports |
| Ollama on another computer in your home | `/pool add my-server http://192.168.1.20:11434` |
| Anything else that speaks OpenAI's language, such as vLLM, also on another computer in your home | `/pool add my-server http://192.168.1.20:8000/v1` |

If you have none of them, Ollama is the easiest. `/pool` names a model that fits your computer: `qwen3.5:4b` from 8 GB of memory, `mimo-v2.6:9b` from 16 GB, and `qwen3.8:27b` from 48 GB. Without a graphics card, expect minutes and not seconds for a small job.

## Free allowances of services

Read in their own terms and documentation on 24 December 2026. This is not legal advice, and these change often, so read them again before you build on them.

| Service | What it gives for free | What happens to what you send |
| --- | --- | --- |
| [OpenRouter](https://openrouter.ai) | 50 requests a day over models of many makers. 1,000 a day after you once bought credit for 10 dollars | Goes on to another service. Teletraan I only uses those that promise to keep nothing. Before it uses one that may learn from it, it asks you, once for each project |
| [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/) | 10,000 of its units a day, which is one short job | It says that it doesn't train on it |
| [Groq](https://groq.com) | 100 requests a day for each model, and 8,000 tokens a minute, which is the first steps of a small job | It says that it doesn't train on it |

**This is only free with a free plan.** If your account at Cloudflare or Groq has a paid plan, they charge for what the pool uses there: Cloudflare for what goes beyond the free part, and Groq for each use. Teletraan I can't see which plan a key belongs to.

Each step of an agent is one request. So a service alone is quickly used up, and an AI on your own computer is what the pool can always go on with.

When an AI is used up in the middle of a job, the next one gets the whole conversation. If that is too much for it, it first sums up what happened, and goes on from there. So a small AI on your computer can end what a large one began, but it knows less about it. If only an AI that may learn from your project is left, the job waits for your yes, and goes on without it as soon as another one is back.

**Your own account, and only one.** Teletraan I doesn't share accounts or keys between people, doesn't switch between several accounts of one service, and doesn't work through anybody's website.

## Others, which only get a job if you name them

Some cost money for each use, and some only allow a trial. You can connect them, but no job goes there by itself, not even with autopilot on. If such a service may learn from what you send, or nobody knows, Teletraan I asks you first, once for each project. To use one, name it: `/launch --tool pool --model mistral Tidy up the tests`.

- **Google AI Studio**, which is Gemini with a key. [Google's terms](https://ai.google.dev/gemini-api/terms) say that an app for people in the EU, Iceland, Liechtenstein, Norway, Switzerland or the UK may only use the paid service. Elsewhere, Google may learn from what you send for free. Your Gemini plan works in another way: see [subscriptions](subscriptions.md).
- **NVIDIA** gives out large models for free, but only to try them, not for real work, and it may use what you send.
- **Mistral, DeepSeek, Kimi, Grok, Hugging Face, Cerebras, Together AI and Fireworks AI** cost money for each use.
- **Any other service** that speaks OpenAI's language: `/pool add <new name> <address>`.

We left these out: Z.ai's terms don't allow other programs without permission. Cohere's free keys are not for real work. GitHub Models ended in July 2026.

## How it works, and what keeps you safe

The agent itself is Codex, the same program as for a ChatGPT plan. It is free software and needs no account for this. So an AI from the pool gets the same sandbox, the same questions before anything leaves its copy, and the same stop button as the others.

```text
Codex, in its sandbox  →  a switchboard on this computer  →  the first AI that can take it
```

- **The switchboard** (`src/pool/switchboard.ts`) listens only on this computer, takes one kind of question, and only from the agent that it belongs to. It ends with the agent.
- **Your keys** are in the keychain of macOS or Linux, or in a file that Windows locks to your account. Teletraan I puts one into the request to its own service, and nowhere else. A key belongs to one address: when you add a service again with another address, it needs its key again. When you take a service out, its key goes too. Agents and their commands never see one, and none is ever in the log.
- **Codex gets a home of its own**, in `~/.teletraan/codex`. Your own account and settings for Codex have no part in this.
- **Little about you goes along.** Codex usually tells the model a list of folders on your computer. That is switched off here.
- **On an older Windows**, where Codex has no sandbox, each command asks you first, as with Codex itself. To look at the files in its copy and to change them, an AI needs no command.
- **It says who does the work**: "Works with qwen3.5:4b on this computer, in Ollama." You see each change to another AI, and why.
- **A free service sees what the agent reads**, as any AI does. It also gets the notes that Teletraan I keeps, for this project and for all of your projects. The question before an AI may learn from a project says so. For work that must stay with you, take the services out of the pool and leave the AIs on your own computer in it.

## What was tested

- **Real, on Linux without a graphics card**: `mimo-v2.6:9b` and `qwen3.5:4b` in Ollama each found a bug, mended it and ran the test again, in about three minutes. In LM Studio, `qwen3.5:4b` took seven. Another small one, `granite4:tiny-h`, couldn't do it.
- **With scripted stand-ins, on Linux, macOS and Windows**: the same safety checks as for Claude Code and Codex, going on with the next AI, answers that break off or make no sense, the limits of each service as its documentation describes them, and the question before an AI may learn from a project.
- **Your key in the computer's own keychain**, and that a command of an agent can't get it out there.
- **Not tested**: a job on a real account of any of these services, and Jan, Docker Model Runner and llama.cpp themselves.
