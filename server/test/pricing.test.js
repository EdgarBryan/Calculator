import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  legacyAddSize,
  legacyTotal,
  legacyTotalWeight,
  legacyEffectiveOptions,
  legacyCrossbars,
  getRate as legacyGetRate,
  getShippingPrice as legacyGetShippingPrice,
} from "./legacy/legacy-pricing.js";
import {
  priceOrder,
  PricingError,
  DEPTHS,
  FABRICS,
  SURFACES,
  ADDONS,
  MAX_DIMENSION,
  CONTACT_US_MESSAGE,
  getRate,
  NY_MULTIPLIER,
  getShippingPrice,
  SHIPPING_TABLE,
} from "../src/pricing.js";

const BASE = 1;

// Build what the old browser would have produced for the same inputs.
function legacyOrder(order, basePrice = BASE) {
  const isInLA = order.location === "la";
  const sizes = order.sizes.map((s) => {
    const { f, s: surf } = legacyEffectiveOptions(s.fabric, s.surface, isInLA);
    return legacyAddSize({
      w: s.w,
      h: s.h,
      d: s.depth,
      f,
      s: surf,
      addon: s.addon,
      qty: s.qty,
      isInLA,
      basePrice,
    });
  });
  const t = legacyTotal(sizes, isInLA);
  return { sizes, ...t, weight: legacyTotalWeight(sizes) };
}

// Parity checks everything except the rate table (changed Oct 2026) and the lookup for sizes
// between shipping rows (changed Nov 2026), so the legacy versions are injected. The new
// behavior has its own tests below.
const LEGACY_RATES = {
  getRate: legacyGetRate,
  getShippingPrice: (sizes) => legacyGetShippingPrice(false, sizes),
};

function assertParity(order, basePrice = BASE) {
  const got = priceOrder(order, basePrice, LEGACY_RATES);
  const want = legacyOrder(order, basePrice);
  const label = JSON.stringify(order);
  assert.equal(got.total, want.finalPrice, `total ${label}`);
  assert.equal(got.shipping, want.shipping, `shipping ${label}`);
  assert.equal(got.subtotal, want.subtotal, `subtotal ${label}`);
  assert.equal(got.weightGrams, want.weight, `weight ${label}`);
  assert.equal(got.propertiesText, want.propAllSizes, `properties ${label}`);
  got.sizes.forEach((s, i) => {
    assert.equal(s.crossbars, want.sizes[i].crossbars, `crossbars ${label}`);
    assert.equal(s.tensionerCount, want.sizes[i].tensionerCount, `tensioners ${label}`);
    assert.equal(s.unitPrice, want.sizes[i].unitPrice, `unit ${label}`);
  });
}

const size = (over = {}) => ({
  w: 20,
  h: 24,
  depth: '1"',
  fabric: "N/A",
  surface: "N/A",
  addon: "None",
  qty: 1,
  ...over,
});

// Dimensions around every tier boundary, crossbar threshold (24, 40) and the limits.
const DIMS = [
  8, 8.5, 12, 20, 24, 24.5, 25, 30, 30.5, 31, 35, 35.5, 36, 39, 39.9, 40, 41, 45, 45.5, 46,
  46.5, 47, 55, 55.5, 56, 60, 65, 65.5, 66, 66.5, 67, 75, 75.5, 76, 84, 84.5, 85, 95, 95.5,
  96, 96.5, 97, 102, 102.5, 103, 108, 108.5, 109, 110, 110.5, 111, 120, 120.5, 121, 131,
  131.5, 132, 134, 134.5, 135, 142, 142.5, 143, 148, 148.5, 149, 150, 150.5, 151, 160, 165,
];

describe("live fixtures", () => {
  const fx = JSON.parse(readFileSync(new URL("./fixtures/live-quotes.json", import.meta.url)));
  for (const q of fx.quotes) {
    test(`live quote ${q.recordedAt} ${JSON.stringify(q.sizes)}`, () => {
      // Quotes were recorded under the old rates, so they run with the legacy rate table.
      const r = priceOrder({ location: q.location, sizes: q.sizes }, fx.basePrice, LEGACY_RATES);
      assert.equal(r.sizes[0].unitPrice.toFixed(2), q.expected.unitPrice.toFixed(2));
      assert.equal(r.total.toFixed(2), q.expected.total.toFixed(2));
      // The legacy oracle must reproduce the live site too.
      const l = legacyOrder({ location: q.location, sizes: q.sizes }, fx.basePrice);
      assert.equal(l.finalPrice.toFixed(2), q.expected.total.toFixed(2));
    });
  }
});

describe("parity with legacy oracle", () => {
  test("single size: every dimension pair x depth x location x add-on", () => {
    for (const location of ["ship", "la"]) {
      for (const w of DIMS) {
        for (const h of DIMS) {
          for (const depth of DEPTHS) {
            for (const addon of ADDONS) {
              assertParity({ location, sizes: [size({ w, h, depth, addon })] });
            }
          }
        }
      }
    }
  });

  test("single size: every fabric x surface x add-on x depth, L.A. and ship", () => {
    const dims = [8, 24, 25, 40, 60, 100, 165];
    for (const location of ["ship", "la"]) {
      for (const w of dims) {
        for (const h of dims) {
          for (const fabric of FABRICS) {
            for (const surface of SURFACES) {
              for (const addon of ADDONS) {
                for (const depth of DEPTHS) {
                  assertParity({
                    location,
                    sizes: [size({ w, h, fabric, surface, addon, depth, qty: 2 })],
                  });
                }
              }
            }
          }
        }
      }
    }
  });

  test("quantities, including beyond the shipping table columns", () => {
    for (const location of ["ship", "la"]) {
      for (const w of [20, 40, 70, 100, 140, 165]) {
        for (const qty of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15, 50]) {
          assertParity({ location, sizes: [size({ w, h: 30, qty })] });
        }
      }
    }
  });

  test("multi-size orders (seeded pseudo-random)", () => {
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    for (let n = 0; n < 4000; n++) {
      const location = rnd() < 0.5 ? "ship" : "la";
      const count = 1 + Math.floor(rnd() * 5);
      const sizes = Array.from({ length: count }, () =>
        size({
          w: pick(DIMS),
          h: pick(DIMS),
          depth: pick(DEPTHS),
          fabric: pick(FABRICS),
          surface: pick(SURFACES),
          addon: pick(ADDONS),
          qty: 1 + Math.floor(rnd() * 10),
        })
      );
      assertParity({ location, sizes });
    }
  });

  test("a different base price still matches", () => {
    for (const bp of [0.5, 1, 1.37, 2.25]) {
      assertParity({ location: "ship", sizes: [size({ w: 71.25, h: 62, qty: 3 })] }, bp);
    }
  });

  test("crossbar helper agrees with the legacy drawFrame extraction", () => {
    for (const w of DIMS) for (const h of DIMS) {
      const got = priceOrder({ location: "ship", sizes: [size({ w, h })] }, BASE, LEGACY_RATES).sizes[0].crossbars;
      assert.equal(got, legacyCrossbars(w, h));
    }
  });
});

describe("new rate table (Edgar, October 2026)", () => {
  test("every tier boundary, both sides", () => {
    const cases = [
      [8, 1.1], [35, 1.1], [35.01, 1.17], [35.5, 1.17], [46, 1.17], [46.01, 1.25], [66, 1.25],
      [66.01, 1.37], [84, 1.37], [84.01, 1.5], [96, 1.5], [96.01, 1.55], [102, 1.55],
      [102.01, 1.65], [110, 1.65], [110.01, 1.76], [131, 1.76], [131.01, 1.86], [142, 1.86],
      [142.01, 1.96], [148, 1.96], [148.01, 2.2], [149, 2.2], [165, 2.2],
    ];
    for (const [v, rate] of cases) assert.equal(getRate(v), rate, `rate for ${v}`);
  });

  test("Edgar's worked example, 47 x 68, L.A.: 94*1.25 + 136*1.37", () => {
    const r = priceOrder({ location: "la", sizes: [size({ w: 47, h: 68 })] }, BASE);
    assert.equal(r.total.toFixed(2), "303.82");
  });

  test("ship-to-me is still 20% off the L.A. frame price, plus shipping", () => {
    const la = priceOrder({ location: "la", sizes: [size({ w: 20, h: 24 })] }, BASE);
    const ship = priceOrder({ location: "ship", sizes: [size({ w: 20, h: 24 })] }, BASE);
    assert.equal(la.total.toFixed(2), "96.80");
    assert.equal(ship.sizes[0].unitPrice.toFixed(2), "77.44");
    assert.equal(ship.total.toFixed(2), "137.44");
  });

  test("browser getRate in the theme matches pricing.js", () => {
    const liquid = readFileSync(
      new URL("../../theme/sections/custom-stretcher-quote.liquid", import.meta.url),
      "utf8"
    );
    const m = liquid.match(/function getRate\(v\)\{[\s\S]*?\n    \}/);
    assert.ok(m, "getRate not found in theme");
    const browserGetRate = new Function(`${m[0]}; return getRate;`)();
    for (let v = 8; v <= 165; v += 0.25) assert.equal(browserGetRate(v), getRate(v), `v=${v}`);
    for (const v of [35.01, 46.01, 66.01, 84.01, 96.01, 102.01, 110.01, 131.01, 142.01, 148.01]) {
      assert.equal(browserGetRate(v), getRate(v), `v=${v}`);
    }
  });
});

describe("shipping for sizes between rows rounds down (Edgar, November 2026)", () => {
  const ship = (sizes) => getShippingPrice(sizes);

  test("each gap size uses the row below it", () => {
    // [largest side, quantity-1 price of the row below]
    const cases = [
      [30.5, 60], [45.5, 60], [55.5, 60], [65.5, 80], [75.5, 80], [85.5, 80],
      [95.5, 265], [108.5, 270], [120.5, 270], [134.5, 300], [150.5, 300],
    ];
    for (const [v, want] of cases) assert.equal(ship([size({ w: v, h: 20 })]), want, `size ${v}`);
  });

  test("whole-number edges are unchanged", () => {
    assert.equal(ship([size({ w: 30, h: 20 })]), 60);
    assert.equal(ship([size({ w: 31, h: 20 })]), 60);
    assert.equal(ship([size({ w: 165, h: 20 })]), 300);
  });

  test("the quantity column of the lower row is used", () => {
    assert.equal(ship([size({ w: 30.5, h: 20, qty: 4 })]), 80); // row 0-30, quantity 4
  });

  test("no size from 8 to 165 inches ships free", () => {
    for (let v = 8; v <= 165; v += 0.25) {
      assert.ok(ship([size({ w: v, h: 8 })]) > 0, `size ${v}`);
    }
  });

  test("a ship order in a gap pays the lower row", () => {
    const r = priceOrder({ location: "ship", sizes: [size({ w: 30.5, h: 20 })] }, BASE);
    assert.equal(r.shipping, 60);
  });
});

describe("single-frame shipping never dips below the 0-30\" price (Edgar, 2026-12-08)", () => {
  test("31-45\" and 46-55\" at quantity 1 cost 60, like 0-30\"", () => {
    for (const w of [31, 45, 46, 55]) {
      const r = priceOrder({ location: "ship", sizes: [size({ w, h: 20 })] }, BASE);
      assert.equal(r.shipping, 60, `width ${w}`);
    }
  });
});

describe("New York area (Edgar, October 2026)", () => {
  const ny = (sizes) => priceOrder({ location: "ny", sizes }, BASE);
  const la = (sizes) => priceOrder({ location: "la", sizes }, BASE);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

  test("total equals the L.A. total (NY_MULTIPLIER is 1)", () => {
    const orders = [
      [size()],
      [size({ w: 47, h: 68 })],
      [size({ w: 100, h: 60, fabric: "Fine Linen", surface: "Oil Prime", addon: "Tensioner System", qty: 3 })],
      [size({ w: 30, h: 30, qty: 2 }), size({ w: 80, h: 44, addon: "Mobile Tensioner" })],
    ];
    for (const sizes of orders) near(ny(sizes).total, la(sizes).total);
  });

  test("47 x 68 costs the same as L.A., 303.82", () => {
    assert.equal(ny([size({ w: 47, h: 68 })]).total.toFixed(2), "303.82");
  });

  test("local like L.A.: no shipping, fabric and surface are priced", () => {
    const sizes = [size({ w: 60, h: 40, fabric: "Fine Linen", surface: "Oil Prime" })];
    const r = ny(sizes);
    assert.equal(r.shipping, 0);
    assert.equal(r.sizes[0].f, "Fine Linen");
    assert.equal(r.sizes[0].s, "Oil Prime");
    near(r.sizes[0].unitPrice, la(sizes).sizes[0].unitPrice);
  });

  test("per-size lines add up to the total and the properties text shows the NY price", () => {
    const r = ny([size({ w: 47, h: 68, qty: 2 }), size({ w: 30, h: 30 })]);
    near(r.sizes.reduce((sum, s) => sum + s.totalSizePrice, 0), r.total);
    assert.ok(r.propertiesText.includes(`Unit Price: $${r.sizes[0].unitPrice.toFixed(2)}`));
  });

  test("weight does not change", () => {
    const sizes = [size({ w: 47, h: 68 })];
    assert.equal(ny(sizes).weightGrams, la(sizes).weightGrams);
  });

  test("browser NY_MULTIPLIER in the theme matches pricing.js", () => {
    const liquid = readFileSync(
      new URL("../../theme/sections/custom-stretcher-quote.liquid", import.meta.url),
      "utf8"
    );
    const m = liquid.match(/const NY_MULTIPLIER = ([\d.]+);/);
    assert.ok(m, "NY_MULTIPLIER not found in theme");
    assert.equal(Number(m[1]), NY_MULTIPLIER);
  });

  test("browser MAX_DIMENSION in the theme matches pricing.js", () => {
    const liquid = readFileSync(
      new URL("../../theme/sections/custom-stretcher-quote.liquid", import.meta.url),
      "utf8"
    );
    const m = liquid.match(/const MAX_DIMENSION = (\d+);/);
    assert.ok(m, "MAX_DIMENSION not found in theme");
    assert.equal(Number(m[1]), MAX_DIMENSION);
  });

  test("the 165 inch cap and other validation still apply", () => {
    assert.throws(() => ny([size({ w: 170 })]), (e) => e.code === "DIM_TOO_LARGE");
    assert.throws(() => ny([size({ w: 5 })]), (e) => e.code === "DIM_TOO_SMALL");
  });
});

describe("local delivery for L.A. and New York (Edgar, November 2026)", () => {
  const price = (location, fulfillment, sizes) =>
    priceOrder({ location, fulfillment, sizes }, BASE);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
  const one = [size()]; // 20 x 24, quantity 1: shipping row 0-30 = $60

  test("L.A. delivery adds the shipping table amount to the pickup quote", () => {
    const pickup = price("la", "pickup", one);
    const delivery = price("la", "delivery", one);
    assert.equal(delivery.delivery, 60);
    assert.equal(delivery.shipping, 0);
    near(delivery.total, pickup.total + 60);
    assert.equal(delivery.total.toFixed(2), "156.80");
  });

  test("New York delivery is added after the multiplier, so it is not multiplied", () => {
    const pickup = price("ny", "pickup", one);
    const delivery = price("ny", "delivery", one);
    near(pickup.total, 96.8 * NY_MULTIPLIER);
    near(delivery.total, pickup.total + 60);
    assert.equal(delivery.total.toFixed(2), "156.80");
  });

  test("delivery uses the largest side and total quantity across all sizes", () => {
    const sizes = [size({ w: 47, h: 68, qty: 2 }), size({ w: 30, h: 30, qty: 3 })];
    const r = price("ny", "delivery", sizes);
    assert.equal(r.delivery, getShippingPrice(r.sizes));
    near(r.total, r.subtotal + r.delivery);
  });

  test("missing fulfillment means pickup, with no delivery charge", () => {
    const r = priceOrder({ location: "la", sizes: one }, BASE);
    assert.equal(r.fulfillment, "pickup");
    assert.equal(r.delivery, 0);
  });

  test("ship orders ignore fulfillment and are charged shipping once", () => {
    const a = price("ship", undefined, one);
    const b = price("ship", "delivery", one);
    assert.equal(b.total, a.total);
    assert.equal(b.delivery, 0);
    assert.equal(b.fulfillment, null);
    assert.equal(b.shipping, 60);
  });

  test("browser shipping/delivery code in the theme matches the server", () => {
    const liquid = readFileSync(
      new URL("../../theme/sections/custom-stretcher-quote.liquid", import.meta.url),
      "utf8"
    );
    const table = liquid.match(/const shippingTable = \[[\s\S]*?\n  \];/);
    const fn = liquid.match(/function getShippingPrice\(\) \{[\s\S]*?\n    \}/);
    assert.ok(table && fn, "shipping code not found in theme");
    const browser = new Function(
      "isInLA", "isDelivery", "selectedSizes",
      `${table[0]}\n${fn[0]}\nreturn getShippingPrice();`
    );

    const orders = [
      [size()],
      [size({ w: 47, h: 68, qty: 2 }), size({ w: 30, h: 30, qty: 3 })],
      [size({ w: 100, h: 90, qty: 12 })],
      [size({ w: 165, h: 20 })],
      [size({ w: 31, h: 31 }), size({ w: 55, h: 8, qty: 5 }), size({ w: 12, h: 12, qty: 4 })],
      [size({ w: 30.5, h: 20 })],
      [size({ w: 45.5, h: 45.5, qty: 2 }), size({ w: 120.5, h: 10 })],
    ];
    const cases = [
      ["ship", undefined, false, false],
      ["la", "pickup", true, false],
      ["la", "delivery", true, true],
      ["ny", "pickup", true, false],
      ["ny", "delivery", true, true],
    ];
    for (const sizes of orders) {
      for (const [location, fulfillment, isInLA, isDelivery] of cases) {
        const r = priceOrder({ location, fulfillment, sizes }, BASE);
        const browserCharge = browser(isInLA, isDelivery, sizes.map((s) => ({ w: s.w, h: s.h, qty: s.qty })));
        assert.equal(browserCharge, r.shipping + r.delivery, `${location}/${fulfillment}`);
      }
    }
    assert.deepEqual(
      Function(`${table[0]}; return shippingTable;`)(),
      SHIPPING_TABLE
    );
  });

  test("an unknown fulfillment is rejected for local orders", () => {
    for (const bad of ["courier", "", null, 5]) {
      assert.throws(
        () => price("la", bad, one),
        (e) => e instanceof PricingError && e.field === "fulfillment"
      );
    }
  });
});

describe("client input is not trusted", () => {
  test("a price field on the order is ignored", () => {
    const base = priceOrder({ location: "ship", sizes: [size()] }, BASE);
    const tampered = priceOrder(
      { location: "ship", price: 1, total: 1, sizes: [{ ...size(), price: 1, unitPrice: 1 }] },
      BASE
    );
    assert.equal(tampered.total, base.total);
  });

  test("ship mode forces fabric and surface to N/A (no fabric charge)", () => {
    const r = priceOrder(
      { location: "ship", sizes: [size({ fabric: "Fine Linen", surface: "Oil Prime" })] },
      BASE
    );
    assert.equal(r.sizes[0].f, "N/A");
    assert.equal(r.sizes[0].s, "N/A");
    assert.equal(r.total, priceOrder({ location: "ship", sizes: [size()] }, BASE).total);
  });

  test("surface is forced to N/A for pre-primed fabrics in L.A. mode", () => {
    for (const fabric of ["N/A", "Pre-Primed Cotton Canvas", "Acrylic Pre-Primed Lightweight Linen"]) {
      const r = priceOrder(
        { location: "la", sizes: [size({ fabric, surface: "Oil Prime" })] },
        BASE
      );
      assert.equal(r.sizes[0].s, "N/A");
    }
  });
});

describe("validation", () => {
  const bad = (order, code) =>
    assert.throws(
      () => priceOrder(order, BASE),
      (e) => e instanceof PricingError && e.code === code,
      `expected ${code} for ${JSON.stringify(order)}`
    );

  test("over 165 inches is blocked with the contact-us message (Edgar's decision)", () => {
    for (const location of ["ship", "la"]) {
      bad({ location, sizes: [size({ w: 165.5 })] }, "DIM_TOO_LARGE");
      bad({ location, sizes: [size({ h: 200 })] }, "DIM_TOO_LARGE");
    }
    try {
      priceOrder({ location: "ship", sizes: [size({ w: 166 })] }, BASE);
      assert.fail("should have thrown");
    } catch (e) {
      assert.equal(e.message, CONTACT_US_MESSAGE);
    }
  });

  test("exactly 165 is allowed", () => {
    priceOrder({ location: "ship", sizes: [size({ w: MAX_DIMENSION, h: MAX_DIMENSION })] }, BASE);
  });

  test("below 8 inches is rejected", () => {
    bad({ location: "ship", sizes: [size({ w: 7.99 })] }, "DIM_TOO_SMALL");
    bad({ location: "ship", sizes: [size({ h: 0 })] }, "DIM_TOO_SMALL");
    bad({ location: "ship", sizes: [size({ w: -5 })] }, "DIM_TOO_SMALL");
  });

  test("non-numbers and non-finite values are rejected", () => {
    bad({ location: "ship", sizes: [size({ w: "20" })] }, "INVALID_NUMBER");
    bad({ location: "ship", sizes: [size({ w: NaN })] }, "INVALID_NUMBER");
    bad({ location: "ship", sizes: [size({ h: Infinity })] }, "INVALID_NUMBER");
    bad({ location: "ship", sizes: [size({ w: null })] }, "INVALID_NUMBER");
  });

  test("bad quantity is rejected", () => {
    bad({ location: "ship", sizes: [size({ qty: 0 })] }, "INVALID_QTY");
    bad({ location: "ship", sizes: [size({ qty: -1 })] }, "INVALID_QTY");
    bad({ location: "ship", sizes: [size({ qty: 1.5 })] }, "INVALID_QTY");
    bad({ location: "ship", sizes: [size({ qty: "2" })] }, "INVALID_NUMBER");
  });

  test("unknown option strings are rejected", () => {
    bad({ location: "ship", sizes: [size({ depth: "2\"" })] }, "INVALID_OPTION");
    bad({ location: "ship", sizes: [size({ fabric: "Silk" })] }, "INVALID_OPTION");
    bad({ location: "ship", sizes: [size({ surface: "Lacquer" })] }, "INVALID_OPTION");
    bad({ location: "ship", sizes: [size({ addon: "Free Shipping" })] }, "INVALID_OPTION");
    bad({ location: "mars", sizes: [size()] }, "INVALID_OPTION");
  });

  test("empty, missing or oversized size lists are rejected", () => {
    bad({ location: "ship", sizes: [] }, "INVALID_SIZES");
    bad({ location: "ship" }, "INVALID_SIZES");
    bad({ location: "ship", sizes: [null] }, "INVALID_SIZES");
    bad({ location: "ship", sizes: Array.from({ length: 51 }, () => size()) }, "INVALID_SIZES");
  });

  test("bad base price is rejected", () => {
    for (const bp of [0, -1, NaN, "1", undefined]) {
      assert.throws(
        () => priceOrder({ location: "ship", sizes: [size()] }, bp),
        (e) => e instanceof PricingError && e.code === "INVALID_BASE_PRICE"
      );
    }
  });
});
