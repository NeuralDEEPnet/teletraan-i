import { h } from "preact";
import type { PhoneView } from "../view.ts";
import { call, change } from "./state.ts";

let phone: PhoneView | undefined;

async function ask(what?: "on" | "off" | "pair" | "forget"): Promise<void> {
  phone = (await call("phone", what)) ?? phone;
  change();
}

/** Looks how it stands, each time the person opens this. */
export function showPhone(): void {
  phone = undefined;
  change({ dialog: "phone" });
  void ask();
}

export const phonePage = (shut: () => void) => [
  h("h2", null, "Your phone"),
  h("p", null, "With the Teletraan I app for Android, you can see your agents, approve or refuse what they ask, write to them and stop them. The work stays on this computer."),
  h("p", { class: "quiet" }, "It is off until you turn it on. Then this computer answers on your own network only, encrypted, and only to phones that read a code from this screen. Your system may ask whether to let it through the firewall. Allow it for private networks."),
  phone?.problem && h("p", { class: "advice", role: "alert" }, phone.problem),
  phone?.code && [
    h("p", null, "In the app on your phone, press “Scan the code”. It works once, for 5 minutes."),
    h("img", { class: "qr", src: phone.code.picture, alt: "A code that pairs your phone" }),
    h("details", null, h("summary", null, "The camera doesn’t work"), h("p", null, "Send this text to your phone and paste it there. It pairs a phone, so don’t show it to anybody."), h("textarea", { readOnly: true, rows: 4, value: phone.code.text, "aria-label": "Pairing text" })),
  ],
  phone?.isOn && h("p", null, phone.paired === 0 ? "No phone is paired yet." : phone.paired === 1 ? "One phone is paired." : `${phone.paired} phones are paired.`),
  h("div", { class: "actions" },
    phone?.isOn ? [
      h("button", { class: "go", onClick: () => void ask("pair") }, "Pair a phone"),
      phone.paired > 0 && h("button", { onClick: () => void ask("forget") }, "Forget all phones"),
      h("button", { onClick: () => void ask("off") }, "Turn off"),
    ] : phone && h("button", { class: "go", onClick: () => void ask("on") }, "Turn on and pair a phone"),
    h("button", { onClick: shut }, "Close")),
];
