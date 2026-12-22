import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { app, shell } from "electron";
import { appId, iconFile, toastId } from "./identity.ts";

// Puts the app into the Start menu of Windows. This needs Electron, because only that can write into a shortcut whose notifications these are.

const [place, program, description] = process.argv.slice(-3) as [string, string, string];
mkdirSync(dirname(place), { recursive: true });
const isDone = shell.writeShortcutLink(place, { target: process.execPath, args: `"${program}"`, description, icon: iconFile("ico"), iconIndex: 0, appUserModelId: appId, toastActivatorClsid: toastId });
app.exit(isDone ? 0 : 1);
