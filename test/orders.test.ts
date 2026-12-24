import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mend, understand, type Order, type Situation } from "../src/app/page/orders.ts";

const calm: Situation = { names: ["Heron", "Kestrel", "Avocet", "Tern", "Swift"], isAsked: false, isPushing: false, steps: 3 };
const asked: Situation = { ...calm, isAsked: true };

/** Each line is what the computer heard, and what it has to mean. */
const check = (situation: Situation, cases: [heard: string, order: Order][]) => {
  for (const [heard, order] of cases) assert.deepEqual(understand(heard, situation), order, heard);
};
const tell = (text: string, name?: string): Order => (name ? { does: "tell", name, text } : { does: "tell", text });

describe("what the person says", () => {
  test("orders, in the words that people use", () => {
    check(calm, [
      ["What's next?", { does: "next" }], ["What next", { does: "next" }], ["Okay, so what is next?", { does: "next" }], ["What can I do now?", { does: "next" }],
      ["Number two.", { does: "step", number: 2 }], ["Number 2", { does: "step", number: 2 }], ["Do number to, please.", { does: "step", number: 2 }], ["The first one", { does: "step", number: 1 }], ["Three.", { does: "step", number: 3 }], ["Option four", { does: "step", number: 4 }],
      ["Stop.", { does: "stop", name: undefined }], ["Stop Heron.", { does: "stop", name: "Heron" }], ["Stop everyone!", { does: "stop all" }], ["Can you stop all the agents please?", { does: "stop all" }],
      ["What's going on?", { does: "status" }], ["Give me a status report.", { does: "status" }], ["How is Heron doing?", { does: "status", name: "Heron" }], ["Is Kestrel finished yet?", { does: "status", name: "Kestrel" }], ["What are you doing?", { does: "status" }],
      ["Show me the changes.", { does: "changes", name: undefined }], ["What did Heron change?", { does: "changes", name: "Heron" }], ["Show me Heron's changes", { does: "changes", name: "Heron" }], ["What changed?", { does: "changes", name: undefined }],
      ["Merge it.", { does: "merge", name: undefined }], ["Merge what Heron did.", { does: "merge", name: "Heron" }], ["Put it into my folder.", { does: "merge", name: undefined }], ["Undo that.", { does: "undo" }], ["Take it back.", { does: "undo" }],
      ["What does it look like?", { does: "pictures", name: undefined }], ["Show me what the page looks like now.", { does: "pictures", name: undefined }], ["Show me the pictures.", { does: "pictures", name: undefined }], ["Show me what Heron built.", { does: "pictures", name: "Heron" }], ["Heron's pictures", { does: "pictures", name: "Heron" }],
      ["Push it to GitHub.", { does: "push", isSure: false }], ["Push my branch", { does: "push", isSure: false }], ["How is the build?", { does: "builds" }], ["Did the build pass?", { does: "builds" }], ["Fix the build.", { does: "fix" }],
      ["Turn on autopilot.", { does: "autopilot", isOn: true }], ["Auto pilot", { does: "autopilot", isOn: true }], ["Autopilot off.", { does: "autopilot", isOn: false }], ["Take over.", { does: "autopilot", isOn: true }],
      ["Be quiet.", { does: "voice", isOn: false }], ["Speak to me.", { does: "voice", isOn: true }], ["Open the log.", { does: "log", words: "" }], ["Help!", { does: "help" }], ["Never mind.", { does: "close" }],
      ["Open Heron.", { does: "open", name: "Heron" }], ["Show me Swift.", { does: "open", name: "Swift" }], ["Go back.", { does: "open", name: "Teletraan" }],
      ["Approve.", { does: "approve" }],
    ]);
  });

  test("names, as a computer writes them that never heard them", () => {
    check(calm, [
      ["Open Hiron.", { does: "open", name: "Heron" }], ["Open Herren", { does: "open", name: "Heron" }], ["Stop Castrel.", { does: "stop", name: "Kestrel" }], ["Show me Avaset", { does: "open", name: "Avocet" }], ["Stop turn", { does: "stop", name: "Tern" }],
      ["Tell Castrel to use the new colors.", tell("use the new colors.", "Kestrel")], ["Heron, use the test server instead.", tell("use the test server instead.", "Heron")], ["Ask Heron why the test failed.", tell("why the test failed.", "Heron")],
    ]);
    for (const heard of ["Teletron", "Teletrin", "Telotron", "Telitron", "Teletran", "Tele Tran", "Tele-tran", "Tell a tron"]) {
      check(calm, [[`${heard}, what is going on?`, { does: "status" }], [`Hey ${heard}, stop everyone.`, { does: "stop all" }], [`${heard}.`, { does: "open", name: "Teletraan" }]]);
      check(calm, [[`${heard}, add a dark theme.`, tell("Teletraan, add a dark theme.", "Teletraan")]]);
    }
    check(calm, [["Teletraan one, what's next?", { does: "next" }], ["Teletraan, I want a dark theme.", tell("Teletraan, I want a dark theme.", "Teletraan")]]);
    assert.equal(mend("The television runs on electron, said Teletron."), "The television runs on electron, said Teletraan.");
  });

  test("what is left when the first word was lost", () => {
    check(calm, [
      ["What going on?", { does: "status" }], ["Going on?", { does: "status" }], ["Is going on?", { does: "status" }], ["Is Heron doing?", { does: "status", name: "Heron" }], ["Is next?", { does: "next" }], ["Did Heron change?", { does: "changes", name: "Heron" }],
      ["Me the log.", { does: "log", words: "" }], ["Me the changes.", { does: "changes", name: undefined }], ["Me Heron.", tell("Me Heron.")], ["Heron doing?", { does: "status", name: "Heron" }],
    ]);
    check(asked, [["Does it want?", { does: "request" }], ["It want?", tell("It want?")]]);
    // One word alone can mean too much, and nothing that does something is guessed.
    for (const text of ["Next.", "It.", "Everyone.", "To GitHub.", "The build."]) assert.notEqual(understand(text, calm).does, "stop all", text);
    check(calm, [["Everyone.", tell("Everyone.")], ["To GitHub.", tell("To GitHub.")]]);
  });

  test("a name that was heard as two words, and an undo as an under", () => {
    check(calm, [["Under the merge.", { does: "undo" }]]);
    check(calm, [["Stop here on.", { does: "stop", name: "Heron" }], ["Stop here and", { does: "stop", name: "Heron" }], ["Stop hearing.", { does: "stop", name: "Heron" }], ["How is here on doing?", { does: "status", name: "Heron" }]]);
    check(calm, [["Stop here.", { does: "stop", name: undefined }]]);
    for (const text of ["Stop there and then.", "Open the menu and close it."]) check(calm, [[text, tell(text)]]);
  });

  test("anything more than an order goes to an agent, word for word", () => {
    for (const text of [
      "Stop using tabs in this file.", "Approve the design and go on with the next page.", "Merge the two functions in cart.ts.", "Push the button to the left.", "Fix the invoice total when a discount is over 100.",
      "Open the settings page and add a switch.", "What's next to the button should be blue.", "Undo the change to the header.", "Yes, but only for new users.", "No, use the other colour.", "Go ahead and write the tests.",
      "Two of the tests are slow. Look into that.", "To", "Swift is the language that I want for this.", "The first one should be red, and the second one blue.", "Help me find out why the login is slow.", "Read the log of the server and explain it.",
      "Turn the light on.", "Close the database when the server ends.", "Show me how the login works.", "Tell me why the build is slow.", "How is the price calculated?", "Show me what the page looks like on a phone.", "Yes.", "Okay, do it.",
    ]) check(calm, [[text, tell(text)]]);
  });

  test("what to keep in mind, and what is work for now", () => {
    const keep = (text: string): Order => ({ does: "remember", text });
    check(calm, [
      ["Remember that prices are in cents.", keep("prices are in cents.")], ["Teletraan, please remember that the shop is closed on Mondays.", keep("the shop is closed on Mondays.")],
      ["Keep in mind that we use pnpm.", keep("we use pnpm.")], ["Remember this: never touch the logo.", keep("never touch the logo.")], ["Don't forget that the tests need a server.", keep("the tests need a server.")],
      ["Remember for next time that version 2.5 is broken.", keep("version 2.5 is broken.")],
      ["What do you remember?", { does: "memory" }], ["What do you know about this project?", { does: "memory" }], ["Show me your notes.", { does: "memory" }], ["What have you learned so far?", { does: "memory" }],
      ["Remember to add a test.", tell("Remember to add a test.")], ["Remember that prices are in cents. Now fix the total.", tell("Remember that prices are in cents. Now fix the total.")],
      ["Do you remember that page?", tell("Do you remember that page?")], ["Remember that.", tell("Remember that.")], ["What do you know about the login page?", tell("What do you know about the login page?")],
      ["Heron, remember that prices are in cents.", tell("remember that prices are in cents.", "Heron")],
    ]);
  });

  test("a race, and what is something else", () => {
    const race = (task: string): Order => ({ does: "race", task });
    check(calm, [
      ["Start a race to fix the login page.", race("fix the login page.")], ["Race: add a dark theme.", race("add a dark theme.")], ["Teletraan, run a race on the search box.", race("the search box.")],
      ["Okay, let's do another race. Make the page faster.", race("Make the page faster.")], ["Can you please start one more race for this: sort the orders by date?", race("this: sort the orders by date?")],
      ["Who won?", race("")], ["How is the race going?", race("")], ["Show me the race.", race("")], ["Is the race over?", race("")],
    ]);
    for (const text of ["Race conditions in the cart lose orders. Fix that.", "Fix the race condition in cart.ts.", "Is there a race between the two timers?", "The race to the top page is slow.", "Let's have a race.", "Write a page about the race on Sunday."]) check(calm, [[text, tell(text)]]);
    check(calm, [["Tell Heron to start a race for the header.", tell("start a race for the header.", "Heron")]]);
  });

  test("a yes or a no is an answer only while something is asked", () => {
    check(asked, [
      ["Yes.", { does: "approve" }], ["Yes, go ahead.", { does: "approve" }], ["Okay, approve it.", { does: "approve" }], ["Do it.", { does: "approve" }], ["Yes please", { does: "approve" }],
      ["No.", { does: "refuse", why: "" }], ["Refuse it.", { does: "refuse", why: "" }], ["No, use the test server instead.", { does: "refuse", why: "use the test server instead." }], ["Don't do that.", { does: "refuse", why: "" }],
      // This is more than a yes, so it approves nothing.
      ["Yes, but only for new users.", tell("Yes, but only for new users.")], ["Approve the design and go on.", tell("Approve the design and go on.")],
      ["What does it want?", { does: "request" }], ["Read it to me.", { does: "request" }], ["What does Heron want?", { does: "request" }],
    ]);
    check({ ...asked, isPushing: true }, [["Yes, push it.", { does: "push", isSure: true }], ["Push it.", { does: "push", isSure: true }]]);
    check({ ...calm, steps: 0 }, [["Two.", tell("Two.")]]);
  });
});
