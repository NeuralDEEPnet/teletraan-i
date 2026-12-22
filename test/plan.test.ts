import assert from "node:assert/strict";
import { test } from "node:test";
import { leftOf, timeOf } from "../src/plan.ts";

test("what is left of a plan is the limit that ends first, with every limit in words", () => {
  const until = new Date(Date.now() + 86_400_000).toISOString();
  assert.equal(leftOf([]), undefined);
  assert.deepEqual(leftOf([{ minutes: 300, used: 0.38 }, { minutes: 10_080, used: 0.9, until }]), {
    percent: 10,
    about: `5 hours: 62% left. Week: 10% left until ${timeOf(Date.parse(until))}.`,
  });
  // Nobody should read that nothing is left while there is.
  assert.equal(leftOf([{ minutes: 300, used: 0.999 }])!.percent, 1);
  assert.equal(leftOf([{ minutes: 300, used: 1.2 }])!.percent, 0);
});
