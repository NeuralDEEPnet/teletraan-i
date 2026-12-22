import { fileURLToPath } from "node:url";

/** What the systems know the app by. On Windows, the shortcut and the running app must agree on both, or no notification comes through. */
export const appId = "io.github.neuraldeepnet.teletraan-i";
export const toastId = "{99172B13-DC87-458A-BE2F-B78D004D0DE7}";

/** The app's icon, in the form that each system wants. The drawings that these are made from lie next to them. */
export const iconFile = (kind: "png" | "ico" | "icns"): string => fileURLToPath(new URL(`icon/icon.${kind}`, import.meta.url));
