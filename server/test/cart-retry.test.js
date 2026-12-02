import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Runs the theme's own addToCartWithRetry with a fake fetch and no real waiting.
const liquid = readFileSync(
  new URL("../../theme/sections/custom-stretcher-quote.liquid", import.meta.url),
  "utf8"
);
const delays = liquid.match(/const CART_RETRY_DELAYS_MS = \[[^\]]*\];/);
const fn = liquid.match(/async function addToCartWithRetry\(form\) \{[\s\S]*?\n  \}/);
assert.ok(delays && fn, "addToCartWithRetry not found in theme");

const build = new Function(
  "fetch", "FormData", "setTimeout", "window",
  `${delays[0]}\n${fn[0]}\nreturn { addToCartWithRetry, delays: CART_RETRY_DELAYS_MS };`
);

// statuses: the replies the fake storefront gives, in order.
function run(statuses) {
  let calls = 0;
  const fetch = async () => {
    const status = statuses[Math.min(calls++, statuses.length - 1)];
    return { ok: status === 200, status, json: async () => ({ description: `status ${status}` }) };
  };
  const { addToCartWithRetry, delays } = build(fetch, function FormData() {}, (fn) => fn(), {});
  return { call: () => addToCartWithRetry({}), calls: () => calls, delays };
}

test("adds on the first try when the variant is ready", async () => {
  const t = run([200]);
  await t.call();
  assert.equal(t.calls(), 1);
});

test("retries a 422 sold out reply until the variant is ready", async () => {
  const t = run([422, 422, 200]);
  await t.call();
  assert.equal(t.calls(), 3);
});

test("gives up after the last retry and throws", async () => {
  const t = run([422]);
  await assert.rejects(t.call, /Add to cart failed \(422\)/);
  assert.equal(t.calls(), t.delays.length + 1);
});

test("does not retry other errors", async () => {
  const t = run([500]);
  await assert.rejects(t.call, /Add to cart failed \(500\)/);
  assert.equal(t.calls(), 1);
});
