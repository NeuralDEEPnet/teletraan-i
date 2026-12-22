import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { claude } from "../src/providers/claude.ts";
import { codex } from "../src/providers/codex.ts";
import type { Provider } from "../src/types.ts";
import { findExecutable } from "../src/which.ts";
import { fakeAnthropic, fakeOpenAI, type Script } from "./fake-models.ts";
import { cleanEnv, putFiles } from "./setup.ts";

/** The real programs, signed in to nothing, each on its own stand-in model. */
export async function realTools(t: TestContext, home: string, scripts: { claude: Script; codex: Script }): Promise<Provider[]> {
  const [anthropic, openai] = [await fakeAnthropic(scripts.claude), await fakeOpenAI(scripts.codex)];
  t.after(() => [anthropic, openai].forEach((model) => model.close()));
  putFiles(home, {
    ".codex/config.toml": `model = "gpt-6.1-sol"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "${openai.url}/v1"\nwire_api = "responses"\n`,
  });
  const env = {
    ...cleanEnv(home), CODEX_HOME: join(home, ".codex"),
    ANTHROPIC_BASE_URL: anthropic.url, ANTHROPIC_API_KEY: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  const using = (provider: Provider, executable: string): Provider => ({
    ...provider, check: async () => ({ state: "ready" }), start: (options) => provider.start({ ...options, env, executable }),
  });
  return [using(claude, findExecutable("claude")), using(codex, findExecutable("codex", resolve("node_modules/.bin")))];
}
