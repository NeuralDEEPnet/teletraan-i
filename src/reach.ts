import { randomInt } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const homeOf = (env: NodeJS.ProcessEnv): string => resolve(env.USERPROFILE ?? env.HOME ?? homedir());

/** Windows calls it Path, and a copy of the environment is no longer blind to case. */
export const pathOf = (env: NodeJS.ProcessEnv): string | undefined => env.PATH ?? env.Path;

// Development tools and their downloaded packages, in the home folder. Leave out anything that can hold a sign-in,
// such as .npmrc, .config/git/credentials, .cargo/credentials.toml, .m2/settings.xml and the shell's startup files.
// Where a tool keeps it among the rest, the list after this one closes it.
const known = [
  ".gitconfig", ".config/git/config", ".config/git/ignore", ".config/git/attributes",
  ".asdf", ".local/share/mise", ".proto", ".local/bin", ".local/lib",
  ".nvm", ".fnm", ".local/share/fnm", ".volta", ".bun", ".deno", ".local/share/pnpm", "Library/pnpm",
  ".npm/_cacache", "AppData/Local/npm-cache/_cacache", ".yarn/berry/cache", ".cache/yarn", "Library/Caches/Yarn",
  ".cache/node", ".cache/ms-playwright", "Library/Caches/ms-playwright", ".cache/puppeteer", ".cache/electron", "Library/Caches/electron",
  ".cache/pip", "Library/Caches/pip", "AppData/Local/pip/cache", ".cache/uv", "AppData/Local/uv/cache",
  ".pyenv", "AppData/Local/Programs/Python", ".local/share/uv", ".local/share/pipx", ".local/share/virtualenvs", "Library/Python", "miniconda3", "anaconda3", "miniforge3",
  ".rustup", ".cargo/bin", ".cargo/config.toml", ".cargo/registry", ".cargo/git",
  "go", ".cache/go-build", "Library/Caches/go-build",
  ".rbenv", ".rvm", ".gem/ruby",
  ".sdkman", ".jenv", ".m2/repository", ".m2/wrapper", ".gradle/caches", ".gradle/wrapper", "Library/Java",
  ".dotnet", ".nuget/packages", "Android/Sdk", "Library/Android/sdk", "Library/Developer", ".swiftpm", "flutter", ".pub-cache",
  ".ghcup", ".cabal", ".stack", ".opam", ".elan", ".juliaup", ".julia",
  "scoop/apps", "AppData/Local/Microsoft/WinGet/Packages",
];

/** What stays closed in these folders and in the ones on the PATH: sign-ins, keys, and other projects of the person. */
const closedInside = [
  ".local/share/uv/credentials", "AppData/Local/pnpm/config", ".deno/credentials.json", ".pub-cache/credentials.json",
  ".cabal/config", ".stack/upload", ".opam/plugins", ".julia/servers", ".dotnet/corefx",
  "go/src", "Library/Developer/Xcode/DerivedData", "Library/Developer/Xcode/Archives", "Library/Developer/CoreSimulator",
];

/** Where the system keeps its programs, libraries and settings. */
export const systemFolders = (env: NodeJS.ProcessEnv): string[] => process.platform === "win32" ? [env.SystemRoot, env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramData].filter((path) => path !== undefined) : [
  "/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/etc", "/opt", "/nix", "/snap", "/var/lib",
  "/System", "/Library", "/Applications", "/private/etc", "/private/var/db", "/private/var/select",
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

/** On Windows, a path that begins like \\server leads to another computer. Even a look at it sends the person's sign-in there. */
export const isElsewhere = (path: string): boolean => process.platform === "win32" && /^[\\/]([\\/]|\?\?)/.test(path);

/**
 * Reads a file for an agent, if it is in this folder. A command of that agent can swap a folder on the way for a link to
 * another place, just while we read. So this opens the file, and only then finds out what it opened: the path has to be
 * without links, and it has to lead to the open file. This looks at one of the two again and again, in an order that
 * nobody can know, so nobody can swap in time.
 */
export function readInside(folder: string, path: string): string | undefined {
  const [top, place] = [realTarget(folder), resolve(folder, path)];
  // The words of the path come first, because nobody may make us look anywhere else.
  if (![folder, top].some((one) => isInside(one, place))) return undefined;
  const real = realTarget(place);
  if (!isInside(top, real)) return undefined;
  let file: number | undefined;
  try {
    // A pipe would keep us waiting for somebody to write into it.
    file = openSync(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = fstatSync(file, { bigint: true });
    if (!opened.isFile() || opened.size > 5_000_000n) return undefined;
    for (let looks = 0; looks < 40; looks++) {
      if (randomInt(2) === 0) {
        if (realpathSync.native(real) !== real) return undefined;
      } else {
        const { dev, ino } = lstatSync(real, { bigint: true });
        // Windows gives a longer number for the drive in one of the two ways.
        if (ino !== opened.ino || BigInt.asUintN(32, dev) !== BigInt.asUintN(32, opened.dev)) return undefined;
      }
    }
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

/** A path as shown to a person, with the real place next to it when a link leads elsewhere. */
export function showPath(path: string): string {
  if (isElsewhere(path)) return path;
  const real = realTarget(path);
  return real === path ? path : `${path}\nleads to: ${real}`;
}

/** Go keeps what it needs next to the folder of its program. Elsewhere, that can be a folder of the person's own. */
const goAround = (folder: string): string[] =>
  existsSync(join(folder, process.platform === "win32" ? "go.exe" : "go")) && existsSync(join(folder, "../src/runtime")) ? [join(folder, "..")] : [];

/** This folder, or all that is in it without these places if some of them are in there. Codex's sandbox can't take the links in such a list. */
export function without(closed: string[], folder: string, withLinks = true): string[] {
  if (closed.some((place) => relative(place, folder) === "")) return [];
  if (!closed.some((place) => isInside(folder, place))) return [folder];
  try {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (withLinks || !entry.isSymbolicLink() ? without(closed, join(folder, entry.name), withLinks) : []));
  } catch {
    // The person can't read it either.
    return [];
  }
}

/** Where development tools live: the folders on the PATH, the libraries next to them, and the usual places in the home folder. */
export function toolFolders(env: NodeJS.ProcessEnv): string[] {
  const home = homeOf(env);
  const homes = [home, realTarget(home)];
  // On Windows Subsystem for Linux, /mnt/c holds the Windows programs, which can't be used from inside a sandbox.
  const onPath = (pathOf(env) ?? "").split(delimiter).filter((path) => isAbsolute(path) && !/^\/mnt\/[a-z]\//.test(path))
    // Version managers often put only a link there.
    .flatMap((path) => [path, realTarget(path)]);
  const paths = [...onPath.flatMap((path) => [path, join(path, "../lib"), join(path, "../libexec"), ...goAround(path)]), ...known.map((path) => join(home, path))];
  const closed = homes.flatMap((home) => closedInside.map((place) => join(home, place)));
  // Never the home folder itself, or a folder that holds it.
  return [...new Set(paths.map((path) => resolve(path)))].filter((path) => !homes.some((home) => path === home || isInside(path, home)) && existsSync(path))
    .flatMap((path) => without(closed, path));
}

/** Where programs are, and so what commands may read: the system's folders and the person's tools. */
export interface Programs {
  system: string[];
  tools: string[];
}
/** Codex opens these by itself, whatever we say. */
const always = ["/usr", "/etc", "/private/etc"];
export const isAlwaysOpen = (place: string): boolean => always.some((folder) => isInside(folder, realTarget(place)));

/**
 * The same, without the person's own project if that is somewhere in there, and without what they were told that no
 * agent gets. A project that is such a folder itself, or holds one, stays open: programs need it.
 */
export function programsAround(env: NodeJS.ProcessEnv, { origin, kept = [] }: { origin?: string; kept?: string[] }): Programs {
  const eitherWay = (paths: string[]) => paths.flatMap((path) => [path, realTarget(path)]);
  const [project, files] = [eitherWay(origin ? [origin] : []), eitherWay(kept)];
  const open = (folders: string[]) => folders.flatMap((folder) => (always.includes(folder) ? [folder] : without([...project.filter((place) => isInside(folder, place)), ...files], folder, false)));
  return { system: open(systemFolders(env)), tools: open(toolFolders(env)) };
}

/** Every package.json above a folder. Node looks there for how to read a program, and newer versions stop at one that is closed. */
export function packagesAbove(folder: string): string[] {
  const above = dirname(folder);
  return above === folder ? [] : [join(above, "package.json"), ...packagesAbove(above)].filter((path) => existsSync(path));
}

const isSecret = (name: string, value = "") =>
  /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i.test(name) || /:\/\/[^/\s@]*:[^/\s@]+@/.test(value);

// Each of these would go online for something the task doesn't need. The person would have to answer for it, or the
// command would fail: Codex ends one that tries to reach a place that isn't open.
const quiet = {
  NO_UPDATE_NOTIFIER: "1", npm_config_update_notifier: "false", npm_config_audit: "false", npm_config_fund: "false",
  npm_config_prefer_offline: "true", PIP_DISABLE_PIP_VERSION_CHECK: "1",
  DO_NOT_TRACK: "1", NEXT_TELEMETRY_DISABLED: "1", NUXT_TELEMETRY_DISABLED: "1", ASTRO_TELEMETRY_DISABLED: "1", GATSBY_TELEMETRY_DISABLED: "1",
  STORYBOOK_DISABLE_TELEMETRY: "1", TURBO_TELEMETRY_DISABLED: "1", EXPO_NO_TELEMETRY: "1", NG_CLI_ANALYTICS: "false", YARN_ENABLE_TELEMETRY: "0",
  CHECKPOINT_DISABLE: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1",
};

// Where each tool keeps the packages that it downloads. The usual places are in the home folder, where agents can't write.
const stores = {
  npm_config_cache: "npm", PNPM_HOME: "pnpm", YARN_GLOBAL_FOLDER: "yarn", BUN_INSTALL_CACHE_DIR: "bun", COREPACK_HOME: "corepack",
  PIP_CACHE_DIR: "pip", UV_CACHE_DIR: "uv", POETRY_CACHE_DIR: "poetry",
  CARGO_HOME: "cargo", GOPATH: "go", GOMODCACHE: "go/pkg/mod", GOCACHE: "go-build", GEM_HOME: "gems", GEM_SPEC_CACHE: "gem-list", BUNDLE_USER_HOME: "bundler",
  electron_config_cache: "electron", PUPPETEER_CACHE_DIR: "puppeteer", DOTNET_CLI_HOME: "dotnet",
};

/** Has an agent's commands keep their packages in this folder. */
export const storesIn = (folder: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(stores).map(([name, place]) => [name, join(folder, place)])),
  // What the person has already is used first. That also finds their private modules.
  GOPROXY: [pathToFileURL(join(homeOf(env), "go/pkg/mod/cache/download")), env.GOPROXY ?? "https://proxy.golang.org,direct"].join(),
  // Otherwise the folder can't be deleted.
  GOFLAGS: [env.GOFLAGS, "-modcacherw"].filter(Boolean).join(" "),
});

const isProxy = (name: string) => /^(https?|all|no)_proxy$/i.test(name);

const withoutLinks = (path: string) => path.split(delimiter).map((folder) => (isAbsolute(folder) ? realTarget(folder) : folder)).join(delimiter);

/** What agents need to be different on Windows. */
const onWindows = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(env)
    // Each PowerShell knows where its modules are. If another version of it started us, this would lead to the wrong ones.
    .filter(([name]) => !/^psmodulepath$/i.test(name))
    // Some version managers only put a link on the PATH, which a container doesn't follow.
    .map(([name, value]) => [name, /^path$/i.test(name) && value ? withoutLinks(value) : value])),
  // A Windows that nobody changed runs no scripts at all, and npm is one there.
  PSExecutionPolicyPreference: "RemoteSigned",
});

/**
 * The environment for a provider's tool, without the keys of other services. Settings for a proxy that only one
 * program reads, such as npm, are left out too: they would lead it past the proxy of the sandbox.
 */
export function agentEnv(env: NodeJS.ProcessEnv, own: RegExp): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([name, value]) => own.test(name) || isProxy(name) || !(isSecret(name, value) || /proxy$/i.test(name)));
  const forAll = { ...Object.fromEntries(kept), ...quiet };
  return process.platform === "win32" ? onWindows(forAll) : forAll;
}

/** The environment for a command that Teletraan I puts into a sandbox itself. It has no keys, and no way past the proxy there. */
export const commandEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name, value]) => !isSecret(name, value) && !isProxy(name)));

/** What a tool needs for itself, but the commands it runs must not see. */
export const secretNames = (env: NodeJS.ProcessEnv): string[] => Object.keys(env).filter((name) => isSecret(name, env[name]));
