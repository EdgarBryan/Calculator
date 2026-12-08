// Daily cleanup of calculator variants.
//
// Every order creates one throwaway variant that only carries the price. This removes the
// ones that are no longer needed, so the product does not fill up:
//   - never the Default variant, or anything not named CustomOption-... (deleteCalculatorVariant
//     enforces this again at delete time)
//   - not a variant newer than minAgeDays: a customer may still have it in a cart
//   - not a variant on an order that is unfulfilled, or fulfilled less than graceDays ago
//     (Edgar's team wants the order details for a week after fulfillment)
//
// Needs the read_orders scope. If orders cannot be read, nothing is deleted.
//
// Config (env, all optional):
//   SWEEP_ENABLED      "true" starts the daily timer from index.js (default off)
//   SWEEP_DRY_RUN      anything but "false" only reports what it would delete (default on)
//   SWEEP_MIN_AGE_DAYS default 14     SWEEP_GRACE_DAYS default 30
//   SWEEP_MAX_DELETES  default 200 per run, a brake in case the logic is ever wrong

import { adminGraphql } from "./shopify.js";
import { productGid, deleteCalculatorVariant } from "./variants.js";

const DAY_MS = 86_400_000;
const PREFIX = "CustomOption-";

// Shopify only lets this scope see roughly the last 60 days of orders. A variant older than
// that with no visible order is treated as unused.
const ORDER_WINDOW_DAYS = 60;

// Page sizes are small on purpose: Shopify rejects queries whose nested lists are too big.
const VARIANT_PAGE = 250;
const ORDER_PAGE = 10;
const MAX_ORDER_PAGES = 100;

function numberFromEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 && process.env[name] !== "" ? n : fallback;
}

export function readConfig() {
  return {
    dryRun: process.env.SWEEP_DRY_RUN !== "false",
    minAgeDays: numberFromEnv("SWEEP_MIN_AGE_DAYS", 14),
    graceDays: numberFromEnv("SWEEP_GRACE_DAYS", 30),
    maxDeletes: numberFromEnv("SWEEP_MAX_DELETES", 200),
  };
}

// ===== Deciding what to delete (pure, no network) =====

// variants: [{ id, title, createdAt }]            createdAt is an ISO string
// orders:   [{ id, name, finished, finishedAt, variantIds }]   finishedAt in ms, or null
// Returns { remove: [{ id, title, reason }], keep: [{ id, title, reason }] }.
export function planSweep({ variants, orders, now, minAgeDays, graceDays }) {
  const byVariant = new Map();
  for (const order of orders) {
    for (const id of order.variantIds) {
      if (!byVariant.has(id)) byVariant.set(id, []);
      byVariant.get(id).push(order);
    }
  }

  const remove = [];
  const keep = [];
  for (const v of variants) {
    const item = { id: v.id, title: v.title };

    if (!v.title.startsWith(PREFIX)) {
      keep.push({ ...item, reason: "not a calculator variant" });
      continue;
    }
    const ageDays = (now - Date.parse(v.createdAt)) / DAY_MS;
    if (!(ageDays >= minAgeDays)) {
      keep.push({ ...item, reason: `newer than ${minAgeDays} days (may be in a cart)` });
      continue;
    }

    const used = byVariant.get(v.id) || [];
    const open = used.find((o) => !o.finished);
    if (open) {
      keep.push({ ...item, reason: `on unfinished order ${open.name || open.id}` });
      continue;
    }
    const recent = used.find((o) => now - o.finishedAt < graceDays * DAY_MS);
    if (recent) {
      keep.push({ ...item, reason: `order ${recent.name || recent.id} finished less than ${graceDays} days ago` });
      continue;
    }

    remove.push({ ...item, reason: used.length ? "order finished, grace period over" : "no order uses it" });
  }
  return { remove, keep };
}

// ===== Reading from Shopify =====

export async function fetchCalculatorVariants(gql = adminGraphql) {
  const variants = [];
  let after = null;
  for (;;) {
    const data = await gql(
      `query($id: ID!, $after: String) {
        product(id: $id) {
          variants(first: ${VARIANT_PAGE}, after: $after) {
            nodes { id title createdAt }
            pageInfo { hasNextPage endCursor }
          }
        }
      }`,
      { id: productGid(), after }
    );
    if (!data.product) throw new Error("Calculator product not found");
    const page = data.product.variants;
    variants.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return variants;
    after = page.pageInfo.endCursor;
  }
}

// Turns one order from the API into what planSweep needs.
export function mapOrder(node) {
  if (node.lineItems.pageInfo.hasNextPage) {
    // Cannot be sure which variants this order uses, so stop and delete nothing.
    throw new Error(`Order ${node.name} has more line items than the sweep reads`);
  }
  const variantIds = node.lineItems.nodes.map((n) => n.variant && n.variant.id).filter(Boolean);

  let finished = false;
  let finishedAt = null;
  if (node.cancelledAt) {
    finished = true;
    finishedAt = Date.parse(node.cancelledAt);
  } else if (node.displayFulfillmentStatus === "FULFILLED") {
    const times = node.fulfillments.map((f) => Date.parse(f.createdAt)).filter(Number.isFinite);
    const last = times.length ? Math.max(...times) : Date.parse(node.closedAt);
    // Fulfilled but no usable date: treat as unfinished rather than guess.
    if (Number.isFinite(last)) {
      finished = true;
      finishedAt = last;
    }
  }
  return { id: node.id, name: node.name, finished, finishedAt, variantIds };
}

export async function fetchCalculatorOrders({ now = Date.now(), gql = adminGraphql } = {}) {
  const since = new Date(now - ORDER_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10);
  const orders = [];
  let after = null;
  for (let page = 0; page < MAX_ORDER_PAGES; page++) {
    const data = await gql(
      `query($after: String, $q: String) {
        orders(first: ${ORDER_PAGE}, after: $after, query: $q) {
          nodes {
            id name displayFulfillmentStatus cancelledAt closedAt
            fulfillments(first: 5) { createdAt }
            lineItems(first: 25) { nodes { variant { id } } pageInfo { hasNextPage } }
          }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { after, q: `created_at:>=${since}` }
    );
    orders.push(...data.orders.nodes.map(mapOrder));
    if (!data.orders.pageInfo.hasNextPage) return orders;
    after = data.orders.pageInfo.endCursor;
  }
  throw new Error("Too many orders to read in one sweep");
}

// ===== Running it =====

// deps lets tests replace the Shopify calls. If listing orders fails, this throws before
// anything is deleted.
export async function runSweep({ dryRun = true, now = Date.now(), config = readConfig(), deps = {} } = {}) {
  const {
    listVariants = fetchCalculatorVariants,
    listOrders = fetchCalculatorOrders,
    remove = deleteCalculatorVariant,
  } = deps;

  const variants = await listVariants();
  const orders = await listOrders({ now });
  const plan = planSweep({
    variants,
    orders,
    now,
    minAgeDays: config.minAgeDays,
    graceDays: config.graceDays,
  });

  const batch = plan.remove.slice(0, config.maxDeletes);
  const report = {
    dryRun,
    checked: variants.length,
    kept: plan.keep,
    planned: plan.remove,
    skippedByCap: plan.remove.length - batch.length,
    deleted: [],
    failed: [],
  };
  if (dryRun) return report;

  for (const v of batch) {
    try {
      await remove(v.id);
      report.deleted.push(v);
    } catch (err) {
      report.failed.push({ ...v, error: err.message });
    }
  }
  return report;
}

export function summarize(r) {
  const verb = r.dryRun ? "would delete" : "deleted";
  const n = r.dryRun ? r.planned.length : r.deleted.length;
  return (
    `sweep: checked ${r.checked}, kept ${r.kept.length}, ${verb} ${n}` +
    (r.skippedByCap ? `, ${r.skippedByCap} over the per-run cap` : "") +
    (r.failed.length ? `, ${r.failed.length} failed` : "") +
    (r.dryRun ? " (dry run)" : "")
  );
}

// Called from index.js when SWEEP_ENABLED=true. A run that fails is logged and the next one
// tries again; one failure never stops the timer.
export function startDailySweep({ intervalMs = DAY_MS, firstRunDelayMs = 60_000, log = console } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const report = await runSweep({ dryRun: readConfig().dryRun });
      log.log(summarize(report));
      for (const f of report.failed) log.error(`sweep: could not delete ${f.title}: ${f.error}`);
    } catch (err) {
      log.error(`sweep failed, nothing deleted: ${err.message}`);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, firstRunDelayMs).unref();
  setInterval(tick, intervalMs).unref();
}
