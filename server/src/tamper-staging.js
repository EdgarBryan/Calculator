// Tamper test for a deployed STAGING server. Run by hand, never part of `npm test`.
//
//   node src/tamper-staging.js [url]                 bad requests only: nothing is created
//   node src/tamper-staging.js [url] --create        also places ONE valid order with a fake price
//   node src/tamper-staging.js [url] --origin https://litemetal-staging.myshopify.com
//
// The URL defaults to $TAMPER_URL, then the staging server. It refuses any host that is not
// localhost or does not contain "staging", so it cannot be pointed at Edgar's production server.
//
// Every "must be rejected" case is invalid, so it never reaches Shopify. The server allows 10
// requests per minute per IP, so this script waits between requests; the run takes a couple of
// minutes. With --create, one variant is made on the dev store; the sweep removes it later.

const DEFAULT_URL = "https://lite-metal-calculator-staging.onrender.com";
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const flagValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const positional = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--origin");

const base = (positional[0] || process.env.TAMPER_URL || DEFAULT_URL).replace(/\/+$/, "");
const host = new URL(base).hostname;
if (!(host === "localhost" || host === "127.0.0.1" || host.includes("staging"))) {
  console.error(`Refusing to run against ${host}: only localhost or a "staging" host is allowed.`);
  process.exit(2);
}
const URL_V2 = `${base}/v2/create-variant`;
const GAP_MS = 6500; // 10 per minute allowed, so stay under it
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const good = { w: 20, h: 24, depth: '1"', fabric: "N/A", surface: "N/A", addon: "None", qty: 1 };
const order = (over = {}, size = {}) => ({ location: "ship", sizes: [{ ...good, ...size }], ...over });

async function post(body, { raw = false, origin } = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(URL_V2, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
      body: raw ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000), // a sleeping free-plan server can take about 30 s
    });
    if (res.status === 429 && attempt === 0) {
      console.log("  (rate limited, waiting 40 s and retrying once)");
      await sleep(40_000);
      continue;
    }
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, json, headers: res.headers };
  }
}

// Each case: a name, what to send, and the status it must get back.
const rejects = [
  ["empty object", {}, 400],
  ["unknown location", order({ location: "mars" }), 400],
  ["no sizes", order({ sizes: [] }), 400],
  ["sizes is not a list", order({ sizes: "big" }), 400],
  ["51 size rows", order({ sizes: Array.from({ length: 51 }, () => ({ ...good })) }), 400],
  ["width negative", order({}, { w: -20 }), 400],
  ["width zero", order({}, { w: 0 }), 400],
  ["width 7 (below 8)", order({}, { w: 7 }), 400],
  ["width is text", order({}, { w: "abc" }), 400],
  ["width is null", order({}, { w: null }), 400],
  ["height 170 (over 165)", order({}, { h: 170 }), 400],
  ["unknown depth", order({}, { depth: "5 inches" }), 400],
  ["unknown fabric", order({ location: "la" }, { fabric: "Gold Leaf" }), 400],
  ["unknown surface", order({ location: "la" }, { surface: "Diamond" }), 400],
  ["unknown add-on", order({}, { addon: "Free Stuff" }), 400],
  ["quantity 0", order({}, { qty: 0 }), 400],
  ["quantity negative", order({}, { qty: -3 }), 400],
  ["quantity 1.5", order({}, { qty: 1.5 }), 400],
  ["unknown fulfillment for a local order", order({ location: "la", fulfillment: "teleport" }), 400],
  // A tampered price on an order that is invalid anyway: still just a 400, nothing created.
  ["fake price on an invalid order", order({ price: 0.01, weight: 0, product_id: 1 }, { w: -1 }), 400],
];

let passed = 0;
let failed = 0;
function report(ok, name, detail) {
  if (ok) passed++; else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}

console.log(`Target: ${URL_V2}\n`);

for (const [name, body, want] of rejects) {
  const r = await post(body);
  report(r.status === want, name, `(got ${r.status}, wanted ${want})`);
  await sleep(GAP_MS);
}

{
  const r = await post(order({}, { h: 170 }));
  const msg = String(r.json?.error || "");
  report(r.status === 400 && /contact us/i.test(msg), "over-165 message tells the customer to contact us", `(${JSON.stringify(msg)})`);
  await sleep(GAP_MS);
}

{
  const r = await post("{ this is not json", { raw: true });
  report(r.status === 400, "malformed JSON body", `(got ${r.status}, wanted 400)`);
  await sleep(GAP_MS);
}

{
  const r = await post(JSON.stringify({ location: "ship", sizes: [], pad: "x".repeat(30_000) }), { raw: true });
  report(r.status === 413, "body over 20 kb", `(got ${r.status}, wanted 413)`);
  await sleep(GAP_MS);
}

{
  // Infinity cannot be written by JSON.stringify, so send the number as raw text.
  const r = await post('{"location":"ship","sizes":[{"w":1e999,"h":24,"depth":"1\\"","fabric":"N/A","surface":"N/A","addon":"None","qty":1}]}', { raw: true });
  report(r.status === 400, "width is Infinity", `(got ${r.status}, wanted 400)`);
  await sleep(GAP_MS);
}

{
  // CORS governs browsers only. The server answers curl either way; what matters is that it
  // does NOT send the allow header to a site that is not on its list. Invalid body: nothing created.
  const r = await post({}, { origin: "https://evil.example" });
  const allow = r.headers.get("access-control-allow-origin");
  report(!allow, "unlisted origin gets no CORS allow header", `(header: ${allow ?? "none"})`);
  await sleep(GAP_MS);
}

const okOrigin = flagValue("--origin");
if (okOrigin) {
  const r = await post({}, { origin: okOrigin });
  const allow = r.headers.get("access-control-allow-origin");
  report(allow === okOrigin, `listed origin ${okOrigin} gets the CORS allow header`, `(header: ${allow ?? "none"})`);
  await sleep(GAP_MS);
}

if (flag("--create")) {
  // The one request that creates a variant (on the dev store). The price, weight and product
  // id in it must be ignored: the total has to be the server's own 137.44 for this order.
  const r = await post({ ...order(), price: 0.01, weight: 0, product_id: 1, total: 0.01 });
  const total = Number(r.json?.total);
  report(r.status === 201 && total === 137.44, "valid order with a fake price is priced by the server", `(status ${r.status}, total ${r.json?.total}, wanted 137.44)`);
  report(/^\d+$/.test(String(r.json?.variant_id)), "a numeric variant id comes back", `(${r.json?.variant_id})`);
} else {
  console.log("\n(skipped: a valid order with a fake price. Add --create to place it; it makes one dev-store variant.)");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
