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
const waitFn = liquid.match(/async function waitForCartPrice\(variantId\) \{[\s\S]*?\n  \}/);
assert.ok(delays && fn && waitFn, "cart functions not found in theme");

const build = new Function(
  "fetch", "FormData", "setTimeout", "window",
  `${delays[0]}\n${fn[0]}\n${waitFn[0]}\nreturn { addToCartWithRetry, waitForCartPrice, delays: CART_RETRY_DELAYS_MS };`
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

// The cart line can exist before Shopify has its price, which shows as a blank $0.00 line.
// priceByCall: the price (in cents) the fake cart reports for our variant on each poll;
// null means the line is not in the cart yet, "fail" means the request itself failed.
function runWait(priceByCall) {
  let calls = 0;
  const fetch = async () => {
    const p = priceByCall[Math.min(calls++, priceByCall.length - 1)];
    if (p === "fail") return { ok: false, status: 500, json: async () => ({}) };
    const items = p === null ? [] : [{ variant_id: 111, price: p }, { variant_id: 222, price: 5000 }];
    return { ok: true, status: 200, json: async () => ({ items }) };
  };
  const t = build(fetch, function FormData() {}, (fn) => fn(), {});
  return { call: () => t.waitForCartPrice("111"), calls: () => calls, delays: t.delays };
}

test("waitForCartPrice returns at once when the line already has a price", async () => {
  const t = runWait([13744]);
  assert.equal(await t.call(), true);
  assert.equal(t.calls(), 1);
});

test("waitForCartPrice keeps checking while the line price is 0, then succeeds", async () => {
  const t = runWait([0, 0, 13744]);
  assert.equal(await t.call(), true);
  assert.equal(t.calls(), 3);
});

test("waitForCartPrice tolerates a missing line and a failed request", async () => {
  const t = runWait([null, "fail", 13744]);
  assert.equal(await t.call(), true);
  assert.equal(t.calls(), 3);
});

test("waitForCartPrice gives up after the last delay and reports false", async () => {
  const t = runWait([0]);
  assert.equal(await t.call(), false);
  assert.equal(t.calls(), t.delays.length + 1);
});

test("waitForCartPrice only looks at our variant, not other lines", async () => {
  // Other lines have a price, but ours stays 0.
  const t = runWait([0]);
  assert.equal(await t.call(), false);
});
