// LEGACY ORACLE. DO NOT EDIT.
//
// Verbatim copy of the browser pricing math from
// theme/sections/custom-stretcher-quote.liquid, adapted only to take arguments instead of reading the DOM.
// It defines "old behavior". 
//

// ===== Shipping table (verbatim) =====
export const shippingTable = [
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
  { min: 151, max: 165, values: [300] }
];

// getShippingPrice(), with isInLA and selectedSizes passed in instead of globals.
export function getShippingPrice(isInLA, selectedSizes) {
  if (isInLA) return 0;

  if (selectedSizes.length === 0) return 0;

  // Find largest dimension among all sizes
  const largestDim = Math.max(...selectedSizes.map(s => Math.max(s.w, s.h)));

  // Total quantity
  const totalQty = selectedSizes.reduce((sum, s) => sum + s.qty, 0);

  // Find row
  const row = shippingTable.find(r => largestDim >= r.min && largestDim <= r.max);
  if (!row) return 0;

  // If qty exceeds defined values -> use last value
  const index = totalQty - 1;
  if (index >= row.values.length) return row.values[row.values.length - 1];

  return row.values[index];
}

// ===== Pricing helpers (verbatim) =====
export function getRate(v) {
  if (v <= 35) return 1.00;
  if (v >= 36 && v <= 46) return 1.15;
  if (v >= 47 && v <= 66) return 1.25;
  if (v >= 67 && v <= 84) return 1.3;
  if (v >= 85 && v <= 96) return 1.4;
  if (v >= 97 && v <= 102) return 1.5;
  if (v >= 103 && v <= 110) return 1.65;
  if (v >= 111 && v <= 131) return 1.75;
  if (v >= 132 && v <= 142) return 1.85;
  if (v >= 143 && v <= 148) return 1.95;
  if (v >= 149) return 2;
  return 1;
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

export const TENSIONER_UNIT_PRICE = 2;
export const MOBILE_TENSIONER_PRICE = 5;

export function calculateTensionerCount(crossbars) {
  return 8 + (crossbars * 2);
}

export function calculateWeight(w, h, crossbars, tensioners) {
  const frameWeight = (w + w + h + h) * 0.69;
  const crossbarWeight = crossbars * (w - 4) * 0.59;
  const bracketsWeight = 5 + (crossbars > 0 ? [0, 2, 6, 10, 14, 18, 22, 26][crossbars] || 0 : 0) + (tensioners > 0 ? 4 : 0);
  const tensionerWeight = tensioners * 0.5;
  const totalOz = frameWeight + crossbarWeight + bracketsWeight + tensionerWeight;
  return totalOz * 28.3495;
}

// ===== Crossbars: drawFrame() logic, extracted =====
// In the browser the crossbar field is set by drawFrame() as the user types, using
// parseInt (truncated) width and height. Add Size then reads that field.
// (Quirk: after Add Size the page calls drawFrame(w, h, d) with parseFloat values,
// which rewrites the field. Not reproduced here; the typed-input path is the spec.)
export function legacyCrossbars(wRaw, hRaw) {
  const w = parseInt(wRaw);
  const h = parseInt(hRaw);
  let horizontalBars = 0;
  let verticalBars = 0;
  if (w >= 40 || h >= 40) {
    if (h >= 40) horizontalBars = Math.floor(h / 40);
    if (w >= 40) verticalBars = Math.floor(w / 40);
  } else if (w > 24 || h > 24) {
    if (w > h) verticalBars = 1; else horizontalBars = 1;
  }
  return horizontalBars + verticalBars;
}

// ===== UI option rules (NOT pricing math; documented for test setup) =====
// Ship mode forces fabric and surface to "N/A". Surface is forced to "N/A" when
// fabric is N/A, "Pre-Primed Cotton Canvas" or "Acrylic Pre-Primed Lightweight Linen".
export function legacyEffectiveOptions(f, s, isInLA) {
  if (!isInLA) return { f: "N/A", s: "N/A" };
  if (f === "N/A" || f === "" || f === "Pre-Primed Cotton Canvas" || f === "Acrylic Pre-Primed Lightweight Linen") {
    return { f, s: "N/A" };
  }
  return { f, s };
}

// ===== Add Size button body, extracted (verbatim math) =====
// Returns the size object the browser pushes to selectedSizes.
// Inputs mirror the form: w, h as numbers (parseFloat), d/f/s/addon strings, qty int.
// crossbars defaults to what the browser would have in the crossbar field.
export function legacyAddSize({ w, h, d, f, s, addon, qty, isInLA, basePrice, crossbars = legacyCrossbars(w, h) }) {
  const tensionerCount = addon === "Tensioner System" ? calculateTensionerCount(crossbars) : 0;
  const baseFramePrice = ((w * 2 * getRate(w)) + (h * 2 * getRate(h))) * basePrice * getDepthMultiplier(d);

  let fabricPrice = 0, surfacePrice = 0, addonPrice = 0;

  if (isInLA) {
    fabricPrice = (w * h) * getFabricRate(f);
    surfacePrice = (w * h) * getSurfaceRate(s);
  }

  if (addon === "Tensioner System") addonPrice = tensionerCount * TENSIONER_UNIT_PRICE;
  if (addon === "Mobile Tensioner") addonPrice = MOBILE_TENSIONER_PRICE;

  let unitPrice = baseFramePrice + fabricPrice + surfacePrice + addonPrice;
  if (!isInLA) unitPrice *= 0.8;
  const totalSizePrice = unitPrice * qty;

  return { w, h, d, f, s, addon, qty, crossbars, tensionerCount, unitPrice, totalSizePrice };
}

// ===== updateTotalPrice(), extracted =====
export function legacyTotal(selectedSizes, isInLA) {
  const subtotal = selectedSizes.reduce((sum, s) => sum + s.totalSizePrice, 0);
  const shipping = getShippingPrice(isInLA, selectedSizes);
  const finalPrice = subtotal + shipping;

  const propAllSizes = selectedSizes.map((s, index) => {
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
  }).join("\n");

  return { subtotal, shipping, finalPrice, propAllSizes };
}

// ===== Order Now weight, extracted =====
// Sum of per-size weights, computed once per size row (not multiplied by qty).
export function legacyTotalWeight(selectedSizes) {
  return selectedSizes.reduce(
    (acc, s) => acc + calculateWeight(s.w, s.h, s.crossbars, s.tensionerCount),
    0
  );
}
