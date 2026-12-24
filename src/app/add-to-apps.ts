import { execFileSync, spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { electron, macApp, program } from "../open-app.ts";
import { appId, iconFile } from "./identity.ts";

// Puts the app among the person's other apps, so that they can open it without a terminal. The installer runs this.

const about = "A control room for coding agents";
const { version } = JSON.parse(await readFile(join(program, "package.json"), "utf8")) as { version: string };

/**
 * A Mac shows the name and the icon of the program that runs, and that is Electron. So this makes a copy of it that has
 * ours. On today's disks, the copy takes up no space.
 */
async function forMac(): Promise<string> {
  // Next to where it goes, and out of sight.
  const made = join(dirname(macApp), ".Teletraan I.app");
  const inside = join(made, "Contents");
  await mkdir(dirname(made), { recursive: true });
  await rm(made, { recursive: true, force: true });
  await cp(join(electron(), "..", "..", ".."), made, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  const names = { CFBundleName: "Teletraan I", CFBundleDisplayName: "Teletraan I", CFBundleIdentifier: appId, CFBundleIconFile: "icon.icns", CFBundleShortVersionString: version, LSApplicationCategoryType: "public.app-category.developer-tools", NSMicrophoneUsageDescription: "While you hold the Talk key, Teletraan I listens. What you say stays on this computer." };
  for (const [name, value] of Object.entries(names)) execFileSync("plutil", ["-replace", name, "-string", value, join(inside, "Info.plist")]);
  // So that a project can be dropped on the icon.
  const folders = [{ CFBundleTypeName: "Folder", CFBundleTypeRole: "Editor", LSHandlerRank: "Alternate", LSItemContentTypes: ["public.folder"] }];
  execFileSync("plutil", ["-replace", "CFBundleDocumentTypes", "-json", JSON.stringify(folders), join(inside, "Info.plist")]);
  await cp(iconFile("icns"), join(inside, "Resources", "icon.icns"));
  const start = join(inside, "Resources", "app");
  await mkdir(start);
  await writeFile(join(start, "package.json"), JSON.stringify({ name: "teletraan-i", productName: "Teletraan I", version, type: "module", main: "start.js" }));
  await writeFile(join(start, "start.js"), startFrom(join(program, "src", "app", "main.ts")));
  // The changes broke the seal that Electron came with. This one has no name on it, which is enough on the computer that made it.
  execFileSync("codesign", ["--force", "--sign", "-", made], { stdio: "ignore" });
  await rm(macApp, { recursive: true, force: true });
  await rename(made, macApp);
  // So that the Mac knows it at once, and not only when it looks through that folder.
  spawnSync("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", ["-f", macApp]);
  return "Open it with Spotlight: press Cmd and Space, and type its name. It is in the Applications folder of your home folder.";
}

/** What the copy runs. Everything else stays in one place, where an update finds it. */
const startFrom = (main: string) => `import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { app, dialog } from "electron";

const main = ${JSON.stringify(main)};
if (existsSync(main)) await import(pathToFileURL(main).href);
else {
  dialog.showErrorBox("Teletraan I is not here any more", "Its files were in the folder below. Install it again, or put this app in the bin.\\n\\n" + main);
  app.exit(1);
}
`;

async function forLinux(): Promise<string> {
  const { XDG_DATA_HOME: given = "" } = process.env;
  const file = join(isAbsolute(given) ? given : join(homedir(), ".local", "share"), "applications", "teletraan-i.desktop");
  // First for the command line in this file, and then for the file itself.
  const word = (path: string) => `"${path.replace(/["`$\\]/g, "\\$&").replaceAll("%", "%%")}"`.replaceAll("\\", "\\\\");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, [
    "[Desktop Entry]", "Type=Application", "Name=Teletraan I", `Comment=${about}`, `Exec=${word(electron())} ${word(program)}`, `Icon=${iconFile("png").replaceAll("\\", "\\\\")}`,
    "Terminal=false", "Categories=Development;", "Keywords=agents;Claude;Codex;AI;", "StartupNotify=true", "StartupWMClass=teletraan-i", "",
  ].join("\n"));
  return "Open it from the list of your apps.";
}

function forWindows(): string {
  const place = join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", "Teletraan I.lnk");
  execFileSync(electron(), [fileURLToPath(new URL("add-shortcut.ts", import.meta.url)), place, program, about]);
  return "Open it from the Start menu.";
}

console.log(process.platform === "darwin" ? await forMac() : process.platform === "win32" ? forWindows() : await forLinux());
