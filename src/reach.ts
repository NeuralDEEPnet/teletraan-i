import { existsSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";

export const homeOf = (env: NodeJS.ProcessEnv): string => resolve(env.USERPROFILE ?? env.HOME ?? homedir());

/** Windows calls it Path, and a copy of the environment is no longer blind to case. */
export const pathOf = (env: NodeJS.ProcessEnv): string | undefined => env.PATH ?? env.Path;

// Development tools and their downloaded packages, in the home folder. Leave out anything that can hold a sign-in,
// such as .npmrc, .config/git/credentials, .cargo/credentials.toml, .m2/settings.xml and the shell's startup files.
const known = [
  ".gitconfig", ".config/git/config", ".config/git/ignore", ".config/git/attributes",
  ".asdf", ".local/share/mise", ".proto", ".local/bin", ".local/lib",
  ".nvm", ".fnm", ".local/share/fnm", ".volta", ".bun", ".deno", ".local/share/pnpm", "Library/pnpm",
  ".npm/_cacache", "AppData/Local/npm-cache/_cacache", ".yarn/berry/cache", ".cache/yarn", "Library/Caches/Yarn",
  ".cache/node", ".cache/ms-playwright", "Library/Caches/ms-playwright", ".cache/puppeteer", ".cache/electron", "Library/Caches/electron",
  ".cache/pip", "Library/Caches/pip", "AppData/Local/pip/cache", ".cache/uv", "AppData/Local/uv/cache",
  ".pyenv", ".local/share/uv", ".local/share/pipx", ".local/share/virtualenvs", "Library/Python", "miniconda3", "anaconda3", "miniforge3",
  ".rustup", ".cargo/bin", ".cargo/config.toml", ".cargo/registry", ".cargo/git",
  "go", ".cache/go-build", "Library/Caches/go-build",
  ".rbenv", ".rvm", ".gem/ruby",
  ".sdkman", ".jenv", ".m2/repository", ".m2/wrapper", ".gradle/caches", ".gradle/wrapper", "Library/Java",
  ".dotnet", ".nuget/packages", "Android/Sdk", "Library/Android/sdk", "Library/Developer", ".swiftpm", "flutter", ".pub-cache",
  ".ghcup", ".cabal", ".stack", ".opam", ".elan", ".juliaup", ".julia",
];

export const isInside = (folder: string, path: string): boolean => {
  const way = relative(folder, path);
  return way !== "" && !isAbsolute(way) && !/^\.\.($|[\\/])/.test(way);
};

/** Follows links, so that a path outside the copy can't pass for one inside it. Works for files that don't exist yet. */
export function realTarget(path: string, linksLeft = 40): string {
  try {
    return realpathSync.native(path);
  } catch {
    // Not there yet, or a link to something that is not there yet.
  }
  try {
    if (linksLeft > 0) return realTarget(resolve(dirname(path), readlinkSync(path)), linksLeft - 1);
  } catch {
    // Not a link.
  }
  const folder = dirname(path);
  return folder === path ? path : join(realTarget(folder, linksLeft), basename(path));
}

/** A path as shown to a person, with the real place next to it when a link leads elsewhere. */
export function showPath(path: string): string {
  const real = realTarget(path);
  return real === path ? path : `${path}\nleads to: ${real}`;
}

/** Where development tools live: the folders on the PATH, the libraries next to them, and the usual places in the home folder. */
export function toolFolders(env: NodeJS.ProcessEnv): string[] {
  const home = homeOf(env);
  // On Windows Subsystem for Linux, /mnt/c holds the Windows programs, which can't be used from inside a sandbox.
  const onPath = (pathOf(env) ?? "").split(delimiter).filter((path) => isAbsolute(path) && !/^\/mnt\/[a-z]\//.test(path));
  const paths = [...onPath.flatMap((path) => [path, join(path, "../lib"), join(path, "../libexec")]), ...known.map((path) => join(home, path))];
  // Never the home folder itself, or a folder that holds it.
  return [...new Set(paths.map((path) => resolve(path)))].filter((path) => path !== home && !isInside(path, home) && existsSync(path));
}

const isSecret = (name: string, value = "") =>
  /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i.test(name) || /:\/\/[^/\s@]*:[^/\s@]+@/.test(value);

// Each of these would go online for something the task doesn't need, and the person would have to answer for it.
const quiet = {
  NO_UPDATE_NOTIFIER: "1", npm_config_update_notifier: "false", npm_config_audit: "false", npm_config_fund: "false",
  npm_config_prefer_offline: "true", PIP_DISABLE_PIP_VERSION_CHECK: "1",
};

/** The environment for a provider's tool, without the keys of other services. */
export const agentEnv = (env: NodeJS.ProcessEnv, own: RegExp): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(env).filter(([name, value]) => own.test(name) || /_PROXY$/i.test(name) || !isSecret(name, value))),
  ...quiet,
});

/** What a tool needs for itself, but the commands it runs must not see. */
export const secretNames = (env: NodeJS.ProcessEnv): string[] => Object.keys(env).filter((name) => isSecret(name, env[name]));
