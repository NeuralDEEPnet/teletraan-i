import { h, type ComponentChild } from "preact";
import { lead } from "./orders.ts";
import { call, change, ui, view } from "./state.ts";
import { press, release } from "./talk.ts";

// What the person sees of talking: the key for it, the words on the main display, and the page that explains it.

const percent = () => Math.floor((view.speech.here / (view.speech.bytes || 1)) * 100);
const labels = { starting: "Wait", listening: "Listening", understanding: "One moment" };

/** The biggest key. It works like the one on a radio, and a tap does too. */
export const talkKey = (): ComponentChild =>
  h("button", {
    class: `key talk ${ui.talk ? "down" : ""}`, title: "Hold it while you talk, or tap it and then talk", "aria-pressed": ui.talk !== undefined,
    onPointerDown(event: PointerEvent) {
      if (event.button !== 0) return;
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      press();
    },
    onPointerUp: release,
    onPointerCancel: release,
    // From the keyboard, there is only one press.
    onClick: (event: MouseEvent) => event.detail === 0 && (press(), release()),
  }, h("span", null, ui.talk ? labels[ui.talk] : "Talk"), h("kbd", null, view.speech.state === "getting" ? `${percent()}% here` : "Space"));

/** What the person said, and what the answer is, for everyone who looks and doesn't hear. */
export function captions(): ComponentChild {
  const { talk, heard, said } = ui;
  if (!talk && !heard && !said) return undefined;
  return h("div", { class: "captions", role: "status" },
    (talk || heard) && h("p", { class: "heard" }, heard || (talk === "starting" ? "Wait for the tone." : "I am listening.")),
    !talk && said && h("p", null, said.who !== lead && h("b", null, `${said.who}: `), said.text));
}

const orders: [say: string, about: string][] = [
  ["What’s next?", "Reads the next steps. Then say the number of one."],
  ["What’s going on? How is Heron?", "Says how things stand"],
  ["What does it want? Approve.", "Answers a request. If it can’t be undone, say yes twice."],
  ["No, use the other file.", "Refuses it, and says why"],
  ["Stop. Stop Heron. Stop everyone.", "Stops work. All files stay."],
  ["What does it look like?", "Shows you the newest picture of what was built"],
  ["What changed? Merge it. Undo the merge.", "Brings changes into your files, or out again"],
  ["How is the build? Fix the build. Push it.", "The same as on the screen for builds"],
  ["Autopilot on. Be quiet.", "Turns autopilot or the voice on and off"],
  ["Remember that prices are in cents.", "Every agent knows it from now on. “What do you remember?” shows all of it"],
  ["Tell Heron to use the new colours.", "Goes to that agent, word for word"],
  ["Start a race to fix the login page. Who won?", "Two agents do it, others test both, and the better one wins"],
];

const about = "Hold Space, say what you want done, and let go. Teletraan does it, and answers you out loud. It understands English and 24 more languages of Europe, and it speaks English.";
const button = (label: string, onClick: () => void, look = "") => h("button", { class: look, onClick }, label);

export function talkPage(): ComponentChild[] {
  const { state, bytes, problem } = view.speech;
  const size = `${(bytes / 1e9).toFixed(1)} GB`;
  const trouble = ui.trouble ?? problem;
  const shut = () => change({ dialog: undefined, trouble: undefined });
  const get = () => {
    // Who gets a voice wants to hear it.
    void call("setVoice", true);
    void call("getSpeech");
  };
  const hasSettings = ui.trouble !== undefined && /Win|Mac/.test(navigator.platform);
  return [
    // Otherwise a long page would start at its end, where the first button is.
    h("h2", { tabIndex: -1, autofocus: state === "ready" }, "Talk with Teletraan"),
    ...(state === "ready"
      ? [
          h("p", null, "Hold Space while you talk. Or tap it, and stop talking when you are done. Esc forgets what you said."),
          !trouble && h("dl", { class: "orders" }, orders.map(([say, about]) => h("div", null, h("dt", null, say), h("dd", null, about)))),
          !trouble && h("p", null, "Anything else goes to Teletraan, or to the agent that is open, as if you had typed it."),
        ]
      : [
          h("p", null, about),
          h("p", { class: "quiet" }, `What you say never leaves this computer. For that, Teletraan I needs a program and its voices once: ${size}, from npm and Hugging Face. While you talk, it takes 1 GB of memory.`),
        ]),
    trouble && h("p", { class: "advice" }, trouble),
    state === "getting" && h("div", { class: "progress" }, h("progress", { max: 100, value: percent(), "aria-label": "Here so far" }), h("span", null, `${percent()}% of ${size}. You can go on with your work.`)),
    h("div", { class: "actions" },
      state === "missing" && button(trouble ? "Try again" : `Get it, ${size}`, get, "go"),
      hasSettings && button("Open the settings", () => void call("openMicrophoneSettings"), "go"),
      state === "getting" && button("Stop", () => void call("stopSpeech")),
      button(state === "missing" ? "Not now" : "Close", shut)),
  ];
}
