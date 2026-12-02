// Server-side pricing for the custom stretcher calculator.
//
// Reproduces the browser math in theme/sections/custom-stretcher-quote.liquid so the
// server, not the browser, decides what a customer pays. Parity with the original is
// enforced by test/pricing.test.js against test/legacy/legacy-pricing.js.
//
// Arithmetic is deliberately written in the same order as the legacy code so floating
// point results are identical. Do not "simplify" the formulas.

// ===== Decisions =====

// DECIDED (Edgar, 2026-10-07): sizes over 165" are not sold online; customers email us.
// DECISION PENDING: whether this also applies to L.A. pickup/delivery orders. Currently
// applied to both, because the calculator has no price tier above 165" either way.
export const MAX_DIMENSION = 165;

// New York area orders cost 5% more than L.A. (Edgar, October 2026: "5% or so", total
// shifted up 5%). Applied to each unit price so the per-size lines still add up to the total.
// DECISION PENDING (Edgar): the exact percentage, and whether NY is local like L.A. (assumed:
// fabric, surface and add-ons available, no shipping row, no 20% discount) or shipped.
export const NY_MULTIPLIER = 1.05;

// Minimum width/height, same as the browser check.
export const MIN_DIMENSION = 8;

// DECISION PENDING (Edgar): maximum quantity per size. The old browser did not enforce
// the HTML max of 10. null = unlimited, i.e. legacy behavior.
export const MAX_QTY_PER_SIZE = null;

// Abuse guard, not a business rule: max number of size rows in one order.
export const MAX_SIZES_PER_ORDER = 50;

export const CONTACT_US_MESSAGE =
  'Orders over 165" are not available online. Please email us for a quote.';

// ===== Option allowlists =====

export const DEPTHS = ['1"', '1.25"', 'HD 1.25"', '1.5"'];
export const FABRICS = [
  "N/A",
  "Unprimed Cotton Canvas",
  "Pre-Primed Cotton Canvas",
  "Fine Linen",
  "Coarse Linen",
  "Acrylic Pre-Primed Lightweight Linen",
];
export const SURFACES = ["N/A", "Clear Gesso", "Gesso (2 coats)", "Oil Prime"];
export const ADDONS = ["None", "Tensioner System", "Mobile Tensioner"];
export const LOCATIONS = ["ship", "la", "ny"];
// Only for local orders (L.A. and New York). Missing means pickup, so older callers still work.
export const FULFILLMENTS = ["pickup", "delivery"];

// ===== Tables =====

// [min, max, values by total quantity 1..n]
export const SHIPPING_TABLE = [
  { min: 0, max: 30, values: [60, 60, 60, 80, 80, 80, 100, 115, 115, 115] },
  { min: 31, max: 45, values: [40, 40, 55, 70, 90, 115, 130, 140, 175] },
  { min: 46, max: 55, values: [45, 70, 80, 80, 115, 130, 150, 175] },
  { min: 56, max: 65, values: [80, 80, 90, 115, 130, 150, 175] },
  { min: 66, max: 75, values: [80, 85, 85, 115, 130, 150, 300] },
  { min: 76, max: 85, values: [80, 115, 115, 115, 288, 300] },
  { min: 86, max: 95, values: [265, 265, 280, 300, 300] },
  { min: 96, max: 108, values: [270, 270, 300, 300] },
  { min: 109, max: 120, values: [270] },
  { min: 121, max: 134, values: [300] },
  { min: 135, max: 150, values: [300] },
  { min: 151, max: 165, values: [300] },
];

// Frame rate per side length, from Edgar's "New Rules update October 2026" (L.A. prices;
// ship-to-me is 20% off these). A length uses the first tier whose max covers it, so
// fractional sizes like 35.5 fall into the next tier up (35.01-46 -> 1.17).
// DECISION PENDING (Edgar): his sheet lists the 1.65 tier as starting at 101.01, which
// overlaps the 1.55 tier (96.01-102). Assumed a typo for 102.01, as in the old rules.
// DECISION PENDING (Edgar): his sheet leaves 148.01 uncovered (last tier starts 148.02).
// Assumed 148.01 and up is 2.2.
export const RATE_TIERS = [
  { max: 35, rate: 1.1 },
  { max: 46, rate: 1.17 },
  { max: 66, rate: 1.25 },
  { max: 84, rate: 1.37 },
  { max: 96, rate: 1.5 },
  { max: 102, rate: 1.55 },
  { max: 110, rate: 1.65 },
  { max: 131, rate: 1.76 },
  { max: 142, rate: 1.86 },
  { max: 148, rate: 1.96 },
];
export const TOP_RATE = 2.2;

export class PricingError extends Error {
  constructor(code, message, field) {
    super(message);
    this.name = "PricingError";
    this.code = code;
    this.field = field;
  }
}

// ===== Helpers =====

export function getRate(v) {
  const t = RATE_TIERS.find((r) => v <= r.max);
  return t ? t.rate : TOP_RATE;
}

export function getDepthMultiplier(d) {
  if (d == '1"') return 1;
  if (d == '1.25"') return 1.02;
  if (d == 'HD 1.25"') return 1.02;
  if (d == '1.5"') return 1.04;
  return 1;
}

export function getFabricRate(f) {
  if (f === "Unprimed Cotton Canvas") return 0.02;
  if (f === "Pre-Primed Cotton Canvas") return 0.03;
  if (f === "Fine Linen") return 0.065;
  if (f === "Coarse Linen") return 0.065;
  if (f === "Acrylic Pre-Primed Lightweight Linen") return 0.03;
  return 0;
}

export function getSurfaceRate(s) {
  if (s === "Clear Gesso") return 0.044;
  if (s === "Gesso (2 coats)") return 0.044;
  if (s === "Oil Prime") return 0.1;
  return 0;
}

const TENSIONER_UNIT_PRICE = 2;
const MOBILE_TENSIONER_PRICE = 5;

// Crossbars, from the browser's drawFrame(): uses truncated (parseInt) dimensions.
export function countCrossbars(wRaw, hRaw) {
  const w = parseInt(wRaw);
  const h = parseInt(hRaw);
  let horizontalBars = 0;
  let verticalBars = 0;
  if (w >= 40 || h >= 40) {
    if (h >= 40) horizontalBars = Math.floor(h / 40);
    if (w >= 40) verticalBars = Math.floor(w / 40);
  } else if (w > 24 || h > 24) {
    if (w > h) verticalBars = 1;
    else horizontalBars = 1;
  }
  return horizontalBars + verticalBars;
}

export function countTensioners(crossbars) {
  return 8 + crossbars * 2;
}

export function calculateWeightGrams(w, h, crossbars, tensioners) {
  const frameWeight = (w + w + h + h) * 0.69;
  const crossbarWeight = crossbars * (w - 4) * 0.59;
  const bracketsWeight =
    5 +
    (crossbars > 0 ? [0, 2, 6, 10, 14, 18, 22, 26][crossbars] || 0 : 0) +
    (tensioners > 0 ? 4 : 0);
  const tensionerWeight = tensioners * 0.5;
  const totalOz = frameWeight + crossbarWeight + bracketsWeight + tensionerWeight;
  return totalOz * 28.3495;
}

// Shipping for a ship-mode order. Over-165 never reaches here (validation rejects it).
export function getShippingPrice(sizes) {
  if (sizes.length === 0) return 0;
  const largestDim = Math.max(...sizes.map((s) => Math.max(s.w, s.h)));
  const totalQty = sizes.reduce((sum, s) => sum + s.qty, 0);

  // Edgar (November 2026): a size between two rows, like 30.5", uses the lower row, so no
  // order ships free. The legacy lookup returned $0 for these sizes.
  const row = SHIPPING_TABLE.filter((r) => largestDim >= r.min).pop();
  if (!row) return 0;

  const index = totalQty - 1;
  if (index >= row.values.length) return row.values[row.values.length - 1];
  return row.values[index];
}

// Local delivery (L.A. or New York) is charged on top of the quote, after the New York 5%,
// using the same shipping table (Edgar, November 2026). Swap the body to change it.
export function getDeliveryCharge(sizes) {
  return getShippingPrice(sizes);
}

// Surface and fabric are forced the same way the browser form does it.
export function effectiveOptions(fabric, surface, isInLA) {
  if (!isInLA) return { f: "N/A", s: "N/A" };
  if (
    fabric === "N/A" ||
    fabric === "Pre-Primed Cotton Canvas" ||
    fabric === "Acrylic Pre-Primed Lightweight Linen"
  ) {
    return { f: fabric, s: "N/A" };
  }
  return { f: fabric, s: surface };
}

// ===== Validation =====

function requireNumber(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new PricingError("INVALID_NUMBER", `${field} must be a number`, field);
  }
  return value;
}

function requireOneOf(value, allowed, field) {
  if (!allowed.includes(value)) {
    throw new PricingError("INVALID_OPTION", `${field} has an unsupported value`, field);
  }
  return value;
}

function validateSize(raw, i) {
  const at = (f) => `sizes[${i}].${f}`;
  if (raw === null || typeof raw !== "object") {
    throw new PricingError("INVALID_SIZES", `sizes[${i}] must be an object`, `sizes[${i}]`);
  }
  const w = requireNumber(raw.w, at("w"));
  const h = requireNumber(raw.h, at("h"));
  if (w < MIN_DIMENSION || h < MIN_DIMENSION) {
    throw new PricingError(
      "DIM_TOO_SMALL",
      `Width and height must be at least ${MIN_DIMENSION}"`,
      w < MIN_DIMENSION ? at("w") : at("h")
    );
  }
  if (w > MAX_DIMENSION || h > MAX_DIMENSION) {
    throw new PricingError(
      "DIM_TOO_LARGE",
      CONTACT_US_MESSAGE,
      w > MAX_DIMENSION ? at("w") : at("h")
    );
  }
  const qty = requireNumber(raw.qty, at("qty"));
  if (!Number.isInteger(qty) || qty < 1) {
    throw new PricingError("INVALID_QTY", "Quantity must be a whole number, 1 or more", at("qty"));
  }
  if (MAX_QTY_PER_SIZE !== null && qty > MAX_QTY_PER_SIZE) {
    throw new PricingError(
      "INVALID_QTY",
      `Quantity per size cannot exceed ${MAX_QTY_PER_SIZE}`,
      at("qty")
    );
  }
  return {
    w,
    h,
    qty,
    depth: requireOneOf(raw.depth, DEPTHS, at("depth")),
    fabric: requireOneOf(raw.fabric, FABRICS, at("fabric")),
    surface: requireOneOf(raw.surface, SURFACES, at("surface")),
    addon: requireOneOf(raw.addon, ADDONS, at("addon")),
  };
}

// ===== Main entry =====

// order: { location: "ship" | "la", sizes: [{ w, h, depth, fabric, surface, addon, qty }] }
// basePrice: the store's "Base Price per Inch" (currently 1). Supplied by the caller.
// Never reads a price from the client. Throws PricingError on bad input.
// options.getRate and options.getShippingPrice exist so the parity tests can run the legacy
// rate table and shipping lookup; production
// callers never pass it.
export function priceOrder(
  order,
  basePrice,
  { getRate: rateOf = getRate, getShippingPrice: shippingOf = getShippingPrice } = {}
) {
  if (typeof basePrice !== "number" || !Number.isFinite(basePrice) || basePrice <= 0) {
    throw new PricingError("INVALID_BASE_PRICE", "basePrice must be a positive number", "basePrice");
  }
  if (order === null || typeof order !== "object") {
    throw new PricingError("INVALID_ORDER", "order must be an object", "order");
  }
  requireOneOf(order.location, LOCATIONS, "location");
  // L.A. and New York are both local: fabric and surface are priced and there is no shipping.
  const isLocal = order.location === "la" || order.location === "ny";
  const isNY = order.location === "ny";

  // Pickup or delivery only applies to local orders; "ship" has its own shipping charge.
  let fulfillment = null;
  if (isLocal) {
    fulfillment = order.fulfillment === undefined ? "pickup" : order.fulfillment;
    requireOneOf(fulfillment, FULFILLMENTS, "fulfillment");
  }

  if (!Array.isArray(order.sizes) || order.sizes.length === 0) {
    throw new PricingError("INVALID_SIZES", "Add at least one size", "sizes");
  }
  if (order.sizes.length > MAX_SIZES_PER_ORDER) {
    throw new PricingError(
      "INVALID_SIZES",
      `An order can have at most ${MAX_SIZES_PER_ORDER} sizes`,
      "sizes"
    );
  }

  const sizes = order.sizes.map((raw, i) => {
    const v = validateSize(raw, i);
    const { f, s } = effectiveOptions(v.fabric, v.surface, isLocal);
    const { w, h, qty } = v;
    const d = v.depth;
    const addon = v.addon;

    const crossbars = countCrossbars(w, h);
    const tensionerCount = addon === "Tensioner System" ? countTensioners(crossbars) : 0;
    const baseFramePrice =
      (w * 2 * rateOf(w) + h * 2 * rateOf(h)) * basePrice * getDepthMultiplier(d);

    let fabricPrice = 0,
      surfacePrice = 0,
      addonPrice = 0;

    if (isLocal) {
      fabricPrice = w * h * getFabricRate(f);
      surfacePrice = w * h * getSurfaceRate(s);
    }

    if (addon === "Tensioner System") addonPrice = tensionerCount * TENSIONER_UNIT_PRICE;
    if (addon === "Mobile Tensioner") addonPrice = MOBILE_TENSIONER_PRICE;

    let unitPrice = baseFramePrice + fabricPrice + surfacePrice + addonPrice;
    if (!isLocal) unitPrice *= 0.8;
    if (isNY) unitPrice *= NY_MULTIPLIER;
    const totalSizePrice = unitPrice * qty;

    return { w, h, d, f, s, addon, qty, crossbars, tensionerCount, unitPrice, totalSizePrice };
  });

  const subtotal = sizes.reduce((sum, s) => sum + s.totalSizePrice, 0);
  const shipping = isLocal ? 0 : shippingOf(sizes);
  const delivery = fulfillment === "delivery" ? getDeliveryCharge(sizes) : 0;
  const total = subtotal + shipping + delivery;

  // Weight: one per size row, not multiplied by qty (legacy behavior, flagged in CLAUDE.md).
  const weightGrams = sizes.reduce(
    (acc, s) => acc + calculateWeightGrams(s.w, s.h, s.crossbars, s.tensionerCount),
    0
  );

  // Fulfillment reads this text. Keep the format identical to the old browser output.
  const propertiesText = sizes
    .map((s, index) => {
      return (
        `Size ${index + 1}:\n` +
        `Dimensions: ${s.w}x${s.h}"\n` +
        `Qty: ${s.qty}\n` +
        `Depth: ${s.d}\n` +
        `Crossbars: ${s.crossbars}\n` +
        `Fabric: ${s.f}\n` +
        `Surface: ${s.s}\n` +
        `Addon: ${s.addon}\n` +
        `Unit Price: $${s.unitPrice.toFixed(2)}\n` +
        `Total: $${s.totalSizePrice.toFixed(2)}\n` +
        `-------------------------`
      );
    })
    .join("\n");

  return {
    location: order.location,
    sizes,
    subtotal,
    shipping,
    fulfillment,
    delivery,
    total,
    // Price to charge, in cents-exact decimal form (what the customer sees via toFixed(2)).
    totalDisplay: total.toFixed(2),
    weightGrams,
    propertiesText,
  };
}
