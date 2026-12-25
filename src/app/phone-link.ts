import { mkdirSync } from "node:fs";
import { safeStorage } from "electron";
import qrcode from "qrcode-generator";
import { openPhone, type Phone, type Vault } from "../phone/server.ts";
import type { Desk } from "./desk.ts";
import type { PhoneView, WindowCalls } from "./view.ts";

const vault: Vault = {
  lock(text) {
    // On Linux without a keychain, Electron only pretends to lock things.
    const isReal = safeStorage.isEncryptionAvailable() && !(process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text");
    return isReal ? safeStorage.encryptString(text).toString("base64") : undefined;
  },
  unlock: (locked) => safeStorage.decryptString(Buffer.from(locked, "base64")),
};

function pictureOf(text: string): string {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  return code.createDataURL(5, 20);
}

interface Options {
  folder: string;
  desks(): Desk[];
  wasOn: boolean;
  keep(isOn: boolean): void;
}

/** One link to phones for the whole app. */
export function openPhoneLink({ folder, desks, wasOn, keep }: Options): WindowCalls["phone"] {
  let server: Promise<Phone> | undefined;
  const start = () => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return (server ??= openPhone({ folder, vault, desks }));
  };
  if (wasOn) start().catch(() => (server = undefined));

  return async (what): Promise<PhoneView> => {
    if (what === "off") {
      const old = server;
      server = undefined;
      keep(false);
      await old?.then((phone) => phone.close()).catch(() => {});
    }
    if (what === "on") keep(true);
    try {
      const phone = what === "on" ? await start() : await server;
      if (!phone) return { isOn: false, paired: 0 };
      if (what === "forget") phone.forgetAll();
      if (what !== "on" && what !== "pair") return { isOn: true, paired: phone.paired() };
      if (phone.addresses().length === 0) return { isOn: true, paired: phone.paired(), problem: "This computer is in no home network. Connect it to the Wi-Fi that your phone is on." };
      const text = phone.pairing();
      return { isOn: true, paired: phone.paired(), code: { text, picture: pictureOf(text) } };
    } catch (error) {
      server = undefined;
      const problem = (error as NodeJS.ErrnoException).code === "EADDRINUSE" ? "Something else on this computer already uses port 47815." : (error as Error).message;
      return { isOn: false, paired: 0, problem };
    }
  };
}
