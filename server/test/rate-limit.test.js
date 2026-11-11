import { test } from "node:test";
import assert from "node:assert/strict";
import { rateLimit } from "../src/rate-limit.js";

// Runs the middleware with a fake clock and fake req/res; returns the status it sent, or 200.
function call(limiter, ip) {
  let status = 200;
  const res = {
    set() {},
    status(code) { status = code; return this; },
    json() {},
  };
  limiter({ ip }, res, () => {});
  return status;
}

test("blocks the request after max in the window, then allows again", () => {
  let t = 1_000_000;
  const limiter = rateLimit({ max: 3, windowMs: 60_000, now: () => t });

  assert.deepEqual([1, 2, 3].map(() => call(limiter, "a")), [200, 200, 200]);
  assert.equal(call(limiter, "a"), 429);

  t += 60_001;
  assert.equal(call(limiter, "a"), 200);
});

test("each IP has its own count", () => {
  const limiter = rateLimit({ max: 1, windowMs: 60_000, now: () => 5_000_000 });
  assert.equal(call(limiter, "a"), 200);
  assert.equal(call(limiter, "a"), 429);
  assert.equal(call(limiter, "b"), 200);
});
