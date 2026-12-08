import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  planSweep,
  mapOrder,
  runSweep,
  fetchCalculatorVariants,
  fetchCalculatorOrders,
  readConfig,
} from "../src/sweep.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-20T12:00:00Z");
const ago = (days) => new Date(NOW - days * DAY).toISOString();
const CONFIG = { dryRun: false, minAgeDays: 14, graceDays: 30, maxDeletes: 200 };
const rules = { now: NOW, minAgeDays: 14, graceDays: 30 };

const variant = (id, daysOld, title = `CustomOption-${id}`) => ({ id, title, createdAt: ago(daysOld) });
const order = (name, variantIds, finishedDaysAgo = null) => ({
  id: `gid://order/${name}`,
  name,
  finished: finishedDaysAgo !== null,
  finishedAt: finishedDaysAgo === null ? null : NOW - finishedDaysAgo * DAY,
  variantIds,
});
const removedIds = (plan) => plan.remove.map((v) => v.id);
const keptIds = (plan) => plan.keep.map((v) => v.id);

describe("planSweep", () => {
  test("never removes the Default variant, however old", () => {
    const plan = planSweep({ ...rules, variants: [variant("d", 400, "Default Title")], orders: [] });
    assert.deepEqual(removedIds(plan), []);
    assert.match(plan.keep[0].reason, /not a calculator variant/);
  });

  test("keeps a variant newer than the minimum age, removes one older with no order", () => {
    const plan = planSweep({ ...rules, variants: [variant("new", 13), variant("old", 15)], orders: [] });
    assert.deepEqual(keptIds(plan), ["new"]);
    assert.deepEqual(removedIds(plan), ["old"]);
  });

  test("exactly the minimum age is removable", () => {
    const plan = planSweep({ ...rules, variants: [variant("edge", 14)], orders: [] });
    assert.deepEqual(removedIds(plan), ["edge"]);
  });

  test("keeps an old variant whose order is not finished", () => {
    const plan = planSweep({ ...rules, variants: [variant("v", 90)], orders: [order("#1", ["v"])] });
    assert.deepEqual(keptIds(plan), ["v"]);
    assert.match(plan.keep[0].reason, /unfinished order #1/);
  });

  test("keeps a variant for 30 days after its order was fulfilled, then removes it", () => {
    const orders = [order("#2", ["a"], 29), order("#3", ["b"], 31)];
    const plan = planSweep({ ...rules, variants: [variant("a", 45), variant("b", 45)], orders });
    assert.deepEqual(keptIds(plan), ["a"]);
    assert.deepEqual(removedIds(plan), ["b"]);
  });

  test("a variant on two orders is kept if either one is unfinished or recent", () => {
    const orders = [order("#4", ["v"], 30), order("#5", ["v"])];
    const plan = planSweep({ ...rules, variants: [variant("v", 60)], orders });
    assert.deepEqual(keptIds(plan), ["v"]);

    const plan2 = planSweep({ ...rules, variants: [variant("v", 60)], orders: [order("#4", ["v"], 30), order("#6", ["v"], 2)] });
    assert.deepEqual(keptIds(plan2), ["v"]);
  });

  test("orders for other variants do not protect this one", () => {
    const plan = planSweep({ ...rules, variants: [variant("x", 40)], orders: [order("#7", ["other"])] });
    assert.deepEqual(removedIds(plan), ["x"]);
  });

  test("a variant with an unreadable date is kept", () => {
    const plan = planSweep({ ...rules, variants: [{ id: "z", title: "CustomOption-z", createdAt: "nonsense" }], orders: [] });
    assert.deepEqual(keptIds(plan), ["z"]);
  });
});

describe("mapOrder", () => {
  const node = (over = {}) => ({
    id: "o1",
    name: "#1001",
    displayFulfillmentStatus: "UNFULFILLED",
    cancelledAt: null,
    closedAt: null,
    fulfillments: [],
    lineItems: { nodes: [{ variant: { id: "v1" } }, { variant: null }], pageInfo: { hasNextPage: false } },
    ...over,
  });

  test("unfulfilled is unfinished, and a deleted variant (null) is ignored", () => {
    const o = mapOrder(node());
    assert.equal(o.finished, false);
    assert.deepEqual(o.variantIds, ["v1"]);
  });

  test("fulfilled uses the latest fulfillment date", () => {
    const o = mapOrder(node({
      displayFulfillmentStatus: "FULFILLED",
      fulfillments: [{ createdAt: "2026-12-01T00:00:00Z" }, { createdAt: "2026-12-05T00:00:00Z" }],
    }));
    assert.equal(o.finished, true);
    assert.equal(o.finishedAt, Date.parse("2026-12-05T00:00:00Z"));
  });

  test("partially fulfilled and on hold are unfinished", () => {
    // With fulfillment dates present, so only the status can keep these unfinished.
    const fulfillments = [{ createdAt: "2026-12-01T00:00:00Z" }];
    for (const s of ["PARTIALLY_FULFILLED", "ON_HOLD", "IN_PROGRESS", "FULFILLMENT_NOT_REQUIRED"]) {
      assert.equal(mapOrder(node({ displayFulfillmentStatus: s, fulfillments })).finished, false, s);
    }
  });

  test("cancelled counts as finished at the cancel time", () => {
    const o = mapOrder(node({ cancelledAt: "2026-12-10T00:00:00Z" }));
    assert.equal(o.finished, true);
    assert.equal(o.finishedAt, Date.parse("2026-12-10T00:00:00Z"));
  });

  test("fulfilled with no usable date is treated as unfinished", () => {
    assert.equal(mapOrder(node({ displayFulfillmentStatus: "FULFILLED" })).finished, false);
  });

  test("an order with more line items than were read stops the sweep", () => {
    assert.throws(
      () => mapOrder(node({ lineItems: { nodes: [], pageInfo: { hasNextPage: true } } })),
      /more line items/
    );
  });
});

describe("runSweep", () => {
  const variants = [variant("keep-new", 2), variant("old-1", 40), variant("old-2", 41), variant("def", 400, "Default Title")];
  const deps = (over = {}) => {
    const deleted = [];
    return {
      deleted,
      deps: {
        listVariants: async () => variants,
        listOrders: async () => [],
        remove: async (id) => { deleted.push(id); },
        ...over,
      },
    };
  };

  test("a dry run reports the plan and deletes nothing", async () => {
    const { deleted, deps: d } = deps();
    const r = await runSweep({ dryRun: true, now: NOW, config: CONFIG, deps: d });
    assert.deepEqual(deleted, []);
    assert.deepEqual(r.planned.map((v) => v.id), ["old-1", "old-2"]);
    assert.equal(r.checked, 4);
  });

  test("a real run deletes exactly the planned variants", async () => {
    const { deleted, deps: d } = deps();
    const r = await runSweep({ dryRun: false, now: NOW, config: CONFIG, deps: d });
    assert.deepEqual(deleted, ["old-1", "old-2"]);
    assert.deepEqual(r.deleted.map((v) => v.id), ["old-1", "old-2"]);
  });

  test("if orders cannot be read, nothing is deleted and the error surfaces", async () => {
    const { deleted, deps: d } = deps({
      listOrders: async () => { throw new Error("Access denied for orders field"); },
    });
    await assert.rejects(
      runSweep({ dryRun: false, now: NOW, config: CONFIG, deps: d }),
      /Access denied/
    );
    assert.deepEqual(deleted, []);
  });

  test("the per-run cap limits deletions and reports the rest", async () => {
    const { deleted, deps: d } = deps();
    const r = await runSweep({ dryRun: false, now: NOW, config: { ...CONFIG, maxDeletes: 1 }, deps: d });
    assert.deepEqual(deleted, ["old-1"]);
    assert.equal(r.skippedByCap, 1);
  });

  test("one failed delete is reported and the rest still run", async () => {
    const { deleted, deps: d } = deps({
      remove: async (id) => {
        if (id === "old-1") throw new Error("boom");
        deleted.push(id);
      },
    });
    const r = await runSweep({ dryRun: false, now: NOW, config: CONFIG, deps: d });
    assert.deepEqual(r.failed.map((v) => v.id), ["old-1"]);
    assert.deepEqual(r.deleted.map((v) => v.id), ["old-2"]);
  });

  test("orders protect their variants through a full run", async () => {
    const { deleted, deps: d } = deps({ listOrders: async () => [order("#9", ["old-1"])] });
    await runSweep({ dryRun: false, now: NOW, config: CONFIG, deps: d });
    assert.deepEqual(deleted, ["old-2"]);
  });
});

describe("reading from Shopify (fake API)", () => {
  test("variants are read across pages", async () => {
    process.env.CALCULATOR_PRODUCT_ID = "123";
    const pages = [
      { product: { variants: { nodes: [{ id: "a" }], pageInfo: { hasNextPage: true, endCursor: "c1" } } } },
      { product: { variants: { nodes: [{ id: "b" }], pageInfo: { hasNextPage: false, endCursor: null } } } },
    ];
    const seen = [];
    const gql = async (_q, vars) => { seen.push(vars.after); return pages.shift(); };
    const got = await fetchCalculatorVariants(gql);
    assert.deepEqual(got.map((v) => v.id), ["a", "b"]);
    assert.deepEqual(seen, [null, "c1"]);
  });

  test("orders are read across pages and mapped", async () => {
    const mk = (name, status) => ({
      id: name, name, displayFulfillmentStatus: status, cancelledAt: null, closedAt: null,
      fulfillments: status === "FULFILLED" ? [{ createdAt: ago(1) }] : [],
      lineItems: { nodes: [{ variant: { id: `v-${name}` } }], pageInfo: { hasNextPage: false } },
    });
    const pages = [
      { orders: { nodes: [mk("#1", "FULFILLED")], pageInfo: { hasNextPage: true, endCursor: "c" } } },
      { orders: { nodes: [mk("#2", "UNFULFILLED")], pageInfo: { hasNextPage: false } } },
    ];
    const queries = [];
    const gql = async (_q, vars) => { queries.push(vars.q); return pages.shift(); };
    const got = await fetchCalculatorOrders({ now: NOW, gql });
    assert.deepEqual(got.map((o) => [o.name, o.finished]), [["#1", true], ["#2", false]]);
    assert.match(queries[0], /^created_at:>=2026-10-21$/); // 60 days before NOW
  });
});

describe("config", () => {
  test("defaults, dry run on unless explicitly turned off", () => {
    for (const k of ["SWEEP_DRY_RUN", "SWEEP_MIN_AGE_DAYS", "SWEEP_GRACE_DAYS", "SWEEP_MAX_DELETES"]) delete process.env[k];
    assert.deepEqual(readConfig(), { dryRun: true, minAgeDays: 14, graceDays: 30, maxDeletes: 200 });
    process.env.SWEEP_DRY_RUN = "false";
    process.env.SWEEP_MIN_AGE_DAYS = "30";
    assert.equal(readConfig().dryRun, false);
    assert.equal(readConfig().minAgeDays, 30);
    process.env.SWEEP_MIN_AGE_DAYS = "junk";
    assert.equal(readConfig().minAgeDays, 14);
    delete process.env.SWEEP_DRY_RUN;
    delete process.env.SWEEP_MIN_AGE_DAYS;
  });
});
